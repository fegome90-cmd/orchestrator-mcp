import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { createInterface } from "node:readline";

const entrypoint = process.argv[2];
if (!entrypoint || entrypoint.startsWith("-")) {
	console.error(
		"Usage: node scripts/smoke-v02-stdio.mjs <path/to/dist/src/server.js>",
	);
	process.exit(1);
}
let entrypointStat;
try {
	entrypointStat = statSync(entrypoint);
} catch (error) {
	console.error(
		`Entrypoint is not a readable file: ${entrypoint} (${error instanceof Error ? error.message : String(error)})`,
	);
	process.exit(1);
}
if (!entrypointStat.isFile()) {
	console.error(`Entrypoint is not a file: ${entrypoint}`);
	process.exit(1);
}

const protocolVersion = "2025-11-25";
const timeoutMs = 20000;
const shutdownTimeoutMs = 3000;
const maxStderrBytes = 16 * 1024;
const checks = [];

const childEnv = { ...process.env };
delete childEnv.ORCHESTRATOR_REVIEW_REPO;
delete childEnv.ORCHESTRATOR_SCOPE_REPO;
const child = spawn(process.execPath, [entrypoint], {
	stdio: ["pipe", "pipe", "pipe"],
	env: childEnv,
});
let stderr = "";
let stderrBytes = 0;
let stderrTruncated = false;
child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => {
	if (stderrTruncated) return;
	const chunkBytes = Buffer.byteLength(chunk);
	if (stderrBytes + chunkBytes > maxStderrBytes) {
		const remaining = maxStderrBytes - stderrBytes;
		if (remaining > 0) {
			stderr += Buffer.from(chunk).subarray(0, remaining).toString("utf8");
		}
		stderr += "\n[stderr truncated]";
		stderrTruncated = true;
		stderrBytes = maxStderrBytes;
		return;
	}
	stderr += chunk;
	stderrBytes += chunkBytes;
});

let intentionalShutdown = false;
let stdinError;
child.stdin.on("error", (err) => {
	if (!intentionalShutdown && !stdinError) stdinError = err;
});

let spawnError;
let exitStatus;
let resolveClosed;
const closed = new Promise((resolve) => {
	resolveClosed = resolve;
});
child.once("error", (err) => {
	if (!spawnError) spawnError = err;
	resolveClosed();
});
child.once("close", (code, signal) => {
	exitStatus = { code, signal };
	resolveClosed();
});

function assertHealthy() {
	if (stdinError) throw stdinError;
	if (spawnError) throw spawnError;
	if (!intentionalShutdown && exitStatus) {
		throw new Error(
			`Server exited unexpectedly before shutdown (code=${exitStatus.code}, signal=${exitStatus.signal})`,
		);
	}
}

const output = createInterface({
	input: child.stdout,
	crlfDelay: Number.POSITIVE_INFINITY,
});
const lines = output[Symbol.asyncIterator]();
let outputClosed = false;
function closeOutput() {
	if (!outputClosed) {
		outputClosed = true;
		output.close();
	}
}

let timedOut = false;
const guard = setTimeout(() => {
	timedOut = true;
	child.kill("SIGKILL");
}, timeoutMs);

let nextId = 1;

function send(message) {
	assertHealthy();
	child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

function parseEnvelope(rawLine) {
	let envelope;
	try {
		envelope = JSON.parse(rawLine);
	} catch (error) {
		throw new Error(
			`Invalid JSON-RPC line from server: ${JSON.stringify(rawLine)}`,
			{ cause: error },
		);
	}
	assert.ok(
		envelope !== null &&
			typeof envelope === "object" &&
			!Array.isArray(envelope) &&
			envelope.jsonrpc === "2.0",
		`Malformed JSON-RPC envelope from server: ${JSON.stringify(rawLine)}`,
	);
	return envelope;
}

function isNotification(envelope) {
	if (envelope.id === undefined && typeof envelope.method === "string") {
		assert.ok(
			!("result" in envelope) && !("error" in envelope),
			`Notification carries response fields: ${JSON.stringify(envelope)}`,
		);
		return true;
	}
	return false;
}

async function readEnvelope() {
	const line = await lines.next();
	if (timedOut) {
		assert.fail(`Timed out after ${timeoutMs}ms waiting for stdio response`);
	}
	assertHealthy();
	assert.ok(!line.done, "Stdio closed before response");
	return parseEnvelope(line.value);
}

async function request(method, params) {
	const id = nextId++;
	send({ id, method, params });
	for (;;) {
		const envelope = await readEnvelope();
		assertHealthy();
		if (isNotification(envelope)) {
			continue;
		}
		assert.equal(
			envelope.id,
			id,
			`Unexpected JSON-RPC envelope id=${JSON.stringify(envelope.id)} awaiting id=${id}: ${JSON.stringify(envelope)}`,
		);
		assert.equal(envelope.jsonrpc, "2.0");
		assert.equal(
			envelope.error,
			undefined,
			`${method}: ${JSON.stringify(envelope.error)}`,
		);
		return envelope.result;
	}
}

function textContent(result) {
	assert.equal(result.content.length, 1);
	const block = result.content[0];
	assert.equal(block.type, "text");
	return block.text;
}

async function callTool(name, args) {
	const result = await request("tools/call", { name, arguments: args });
	return {
		isError: result.isError === true,
		text: textContent(result),
	};
}

async function callJson(name, args) {
	const { isError, text } = await callTool(name, args);
	assert.notEqual(isError, true, `${name} returned isError: ${text}`);
	return JSON.parse(text);
}

let summary;
try {
	const init = await request("initialize", {
		protocolVersion,
		capabilities: {},
		clientInfo: { name: "v02-stdio-smoke", version: "0.2.0" },
	});
	assert.equal(init.protocolVersion, protocolVersion);
	assert.equal(init.serverInfo.name, "orchestrator");
	assert.equal(init.serverInfo.version, "0.2.0");
	checks.push("initialize");

	send({ method: "notifications/initialized" });
	checks.push("notifications/initialized");

	const list = await request("tools/list", {});
	const tools = list.tools.map((tool) => tool.name).sort();
	assert.deepEqual(tools, ["audit", "correct", "delegate", "plan"]);
	checks.push("tools/list");

	const task = {
		id: "t1",
		goal: "Validar el contrato v0.2 por stdio",
		scope: {
			kind: "declared",
			namespace: "repo",
			read: [],
			write: ["src/smoke.txt"],
		},
		constraints: ["No commit"],
		acceptance: [{ id: "c1", check: "El smoke de stdio pasa" }],
	};
	const workId = "smoke-v02";
	const objective = "Confirmar el protocolo stdio de Orchestrator MCP v0.2";

	const plan = await callJson("plan", {
		workId,
		objective,
		tasks: [task],
	});
	assert.equal(plan.valid, true);
	assert.equal(plan.parallelSafety, "declared_disjoint");
	const contractRevision = plan.contractRevision;
	const expectedTaskAnchor = plan.taskAnchors[0].anchor;
	assert.match(contractRevision, /^[a-f0-9]{64}$/);
	assert.match(expectedTaskAnchor, /^[a-f0-9]{64}$/);
	checks.push("plan/declared_disjoint");

	const conflict = await callTool("plan", {
		workId,
		objective,
		tasks: [task, { ...task, id: "t2" }],
	});
	assert.equal(conflict.isError, true);
	const conflictBody = JSON.parse(conflict.text);
	assert.equal(conflictBody.parallelSafety, "conflict");
	checks.push("plan/conflict");

	const contract = { workId, objective, contractRevision, task };
	const delegated = await callJson("delegate", {
		contract,
		expectedTaskAnchor,
		worker: "smoke-worker",
	});
	assert.equal(delegated.assignmentStatus, "assigned");
	assert.equal(delegated.anchorStatus, "matched_supplied_anchor");
	checks.push("delegate/assigned");

	const mismatch = await callTool("delegate", {
		contract,
		expectedTaskAnchor: "0".repeat(64),
	});
	assert.equal(mismatch.isError, true);
	assert.throws(() => JSON.parse(mismatch.text), SyntaxError);
	assert.match(mismatch.text, /anchor/i);
	checks.push("delegate/anchor_mismatch");

	const expectedRevisions = [{ criterionId: "c1", artifactRevision: "rev-1" }];
	const passed = await callJson("audit", {
		contract,
		expectedTaskAnchor,
		expectedRevisions,
		reports: [
			{
				criterionId: "c1",
				taskAnchor: expectedTaskAnchor,
				sourceId: "host",
				sourceKind: "host_observation",
				status: "pass",
				reference: "smoke-pass.log",
				artifactRevision: "rev-1",
			},
		],
	});
	assert.equal(passed.status, "reported_pass");
	assert.ok(Array.isArray(passed.assessments));
	checks.push("audit/reported_pass");

	const corrected = await callJson("correct", {
		contract,
		expectedTaskAnchor,
		expectedRevisions,
		reports: [
			{
				criterionId: "c1",
				taskAnchor: expectedTaskAnchor,
				sourceId: "host",
				sourceKind: "host_observation",
				status: "fail",
				reference: "smoke-fail.log",
				artifactRevision: "rev-1",
			},
		],
		history: [
			{
				criterionId: "c1",
				taskAnchor: expectedTaskAnchor,
				repairsExecuted: 0,
				current: {
					failureKey: "smoke-regression",
					strategyKey: "smoke-fix-1",
					evidenceReference: "smoke-fail.log",
				},
			},
		],
	});
	assert.equal(corrected.status, "proposed");
	assert.equal(corrected.actions[0].action, "repair_then_recheck");
	assert.ok(Array.isArray(corrected.recheckCriterionIds));
	assert.deepEqual(corrected.recheckCriterionIds, ["c1"]);
	checks.push("correct/proposed");

	assertHealthy();
	if (!child.stdin.destroyed) child.stdin.end();

	let shutdownTimedOut = false;
	let shutdownTimer;
	let shutdownStdoutError;
	let abortShutdownWait;
	const shutdownAborted = new Promise((resolve) => {
		abortShutdownWait = resolve;
	});
	const drainStdout = (async () => {
		try {
			for (;;) {
				const next = await lines.next();
				if (next.done || shutdownTimedOut) break;
				const envelope = parseEnvelope(next.value);
				assert.ok(
					isNotification(envelope),
					`Unexpected JSON-RPC envelope during shutdown: ${JSON.stringify(envelope)}`,
				);
			}
		} catch (error) {
			shutdownStdoutError = error;
			abortShutdownWait();
		}
	})();

	await Promise.race([
		Promise.all([drainStdout, closed]),
		shutdownAborted,
		new Promise((resolve) => {
			shutdownTimer = setTimeout(() => {
				shutdownTimedOut = true;
				closeOutput();
				resolve();
			}, shutdownTimeoutMs);
			shutdownTimer.unref?.();
		}),
	]);
	clearTimeout(shutdownTimer);

	if (shutdownStdoutError) throw shutdownStdoutError;
	if (shutdownTimedOut) {
		throw new Error(
			`Timed out after ${shutdownTimeoutMs}ms waiting for clean server exit after stdin EOF`,
		);
	}
	if (stdinError) throw stdinError;
	if (spawnError) throw spawnError;
	if (!exitStatus || exitStatus.code !== 0 || exitStatus.signal !== null) {
		throw new Error(
			`Server exited unexpectedly after checks (code=${exitStatus?.code}, signal=${exitStatus?.signal})`,
		);
	}

	summary = {
		version: init.serverInfo.version,
		tools,
		protocolVersion,
		checks,
	};
} catch (error) {
	if (stderr.trim()) console.error(stderr.trim());
	console.error(error);
	process.exitCode = 1;
} finally {
	intentionalShutdown = true;
	clearTimeout(guard);
	closeOutput();
	if (!child.stdin.destroyed) child.stdin.end();
	if (exitStatus === undefined && child.exitCode === null) {
		child.kill();
		await Promise.race([
			closed.catch(() => {}),
			new Promise((resolve) => {
				const killTimer = setTimeout(() => {
					if (exitStatus === undefined && child.exitCode === null) {
						child.kill("SIGKILL");
					}
					resolve();
				}, 1500);
				killTimer.unref?.();
			}),
		]);
	}
}

if (summary) console.log(JSON.stringify(summary));
