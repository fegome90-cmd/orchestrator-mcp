import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

function isolatedGitEnv(homeDir: string): NodeJS.ProcessEnv {
	return {
		PATH: process.env.PATH,
		SystemRoot: process.env.SystemRoot,
		HOME: homeDir,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: join(homeDir, "empty-git-config"),
	};
}

function assertMinGitVersion() {
	const raw = execFileSync("git", ["--version"], {
		encoding: "utf8",
		env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
	}).trim();
	const match = /^git version (\d+)\.(\d+)/.exec(raw);
	const major = Number(match?.[1] ?? 0);
	const minor = Number(match?.[2] ?? 0);
	if (major < 2 || (major === 2 && minor < 45)) {
		throw new Error(
			`Git >= 2.45.0 is required for --no-lazy-fetch in scope stdio tests (found: ${raw})`,
		);
	}
}

before(() => assertMinGitVersion());

const BASE_TOOLS = ["audit", "correct", "delegate", "plan"];
const SCOPE_TOOLS = [...BASE_TOOLS, "scope_verify"];
const REVIEW_TOOLS = [...BASE_TOOLS, "review_finalize", "review_prepare"];
const BOTH_TOOLS = [
	...BASE_TOOLS,
	"review_finalize",
	"review_prepare",
	"scope_verify",
];

const DEFAULT_INSTRUCTIONS =
	"You are the sole director. Use these optional tools only when useful. Keep the original task contract and expected anchor in the host. An anchor matches supplied content, not authorization. Inspect actual evidence and stop when the objective is satisfied. No mandatory pipeline.";
const REVIEW_INSTRUCTIONS =
	"You are the sole director. The four general tools are optional with no mandatory pipeline. If you start a Simplifier review with review_prepare and receive LISTO, launch one read-only Simplifier in a host-enforced sandbox and close with review_finalize using host-supplied evidence. Keep the original task contract and expected anchor in the host. An anchor matches supplied content, not authorization.";
const SCOPE_INSTRUCTIONS =
	"You are the sole director. The four general tools are optional with no mandatory pipeline. When verifying committed Git scope with scope_verify, inspect status and outOfScopePaths from content[0].text; scope_verify checks committed baseSha..headSha metadata only and does not prove uncommitted cleanliness or physical isolation. Keep the original task contract and expected anchor in the host.";
const REVIEW_AND_SCOPE_INSTRUCTIONS =
	"You are the sole director. The four general tools are optional with no mandatory pipeline. If you start a Simplifier review with review_prepare and receive LISTO, launch one read-only Simplifier in a host-enforced sandbox and close with review_finalize using host-supplied evidence. When verifying committed Git scope with scope_verify, inspect status and outOfScopePaths from content[0].text; scope_verify checks committed baseSha..headSha metadata only and does not prove uncommitted cleanliness or physical isolation. Keep the original task contract and expected anchor in the host.";

async function connect(env: Record<string, string>) {
	const client = new Client({ name: "scope-stdio-test", version: "1" });
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [fileURLToPath(new URL("../src/server.js", import.meta.url))],
			env,
		}),
	);
	return client;
}

async function callJson(
	client: Client,
	name: string,
	args: Record<string, unknown>,
	expectError = false,
) {
	const r = await client.callTool({ name, arguments: args });
	assert.equal(r.isError === true, expectError, JSON.stringify(r));
	assert.ok(Array.isArray(r.content) && r.content.length === 1);
	const block = r.content[0];
	assert.ok(block?.type === "text");
	return { raw: r, body: JSON.parse(block.text) };
}

test("4-env matrix exposes exact tool catalogs and literal instructions", async () => {
	const cases: Array<{
		env: Record<string, string>;
		tools: string[];
		instructions: string;
	}> = [
		{ env: {}, tools: BASE_TOOLS, instructions: DEFAULT_INSTRUCTIONS },
		{
			env: { ORCHESTRATOR_SCOPE_REPO: "relative" },
			tools: SCOPE_TOOLS,
			instructions: SCOPE_INSTRUCTIONS,
		},
		{
			env: { ORCHESTRATOR_REVIEW_REPO: "relative" },
			tools: REVIEW_TOOLS,
			instructions: REVIEW_INSTRUCTIONS,
		},
		{
			env: {
				ORCHESTRATOR_REVIEW_REPO: "relative",
				ORCHESTRATOR_SCOPE_REPO: "relative",
			},
			tools: BOTH_TOOLS,
			instructions: REVIEW_AND_SCOPE_INSTRUCTIONS,
		},
	];
	for (const c of cases) {
		const client = await connect(c.env);
		try {
			const list = await client.listTools();
			assert.deepEqual(list.tools.map((t) => t.name).sort(), c.tools);
			assert.equal(client.getInstructions(), c.instructions);
		} finally {
			await client.close();
		}
	}
});

test("scope_verify metadata, Zod descriptions, schema rejection, and invalid repo ERROR", async () => {
	const client = await connect({ ORCHESTRATOR_SCOPE_REPO: "relative" });
	try {
		const tool = (await client.listTools()).tools.find(
			(t) => t.name === "scope_verify",
		);
		assert.ok(tool);
		assert.deepEqual(tool.annotations, {
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false,
		});
		assert.match(tool.description ?? "", /unidirectional prefix matching/i);
		assert.match(tool.description ?? "", /scope:<baseSha>\.\.<headSha>/);
		for (const [key, schema] of Object.entries(
			tool.inputSchema.properties ?? {},
		)) {
			assert.ok(
				typeof schema === "object" &&
					schema !== null &&
					"description" in schema &&
					typeof schema.description === "string" &&
					schema.description.trim().length > 0,
				`scope_verify.${key} missing description`,
			);
		}

		const { body: planBody } = await callJson(client, "plan", {
			workId: "w",
			objective: "obj",
			tasks: [
				{
					id: "t",
					goal: "goal",
					scope: {
						kind: "declared",
						namespace: "repo",
						read: [],
						write: ["src"],
					},
					acceptance: [{ id: "c1", check: "ok" }],
				},
			],
		});
		const contract = {
			workId: "w",
			objective: "obj",
			contractRevision: planBody.contractRevision,
			task: {
				id: "t",
				goal: "goal",
				dependsOn: [],
				scope: {
					kind: "declared",
					namespace: "repo",
					read: [],
					write: ["src"],
				},
				constraints: [],
				acceptance: [{ id: "c1", check: "ok" }],
			},
		};
		const expectedTaskAnchor = planBody.taskAnchors[0].anchor;
		const { body: errBody } = await callJson(
			client,
			"scope_verify",
			{
				contract,
				expectedTaskAnchor,
				baseSha: "0".repeat(40),
				headSha: "1".repeat(40),
			},
			true,
		);
		assert.deepEqual(errBody, { status: "ERROR", reason: "REPO_INVALIDO" });

		// Extra repo field rejected by strict Zod schema as plain-text non-JSON error
		const invalid = await client.callTool({
			name: "scope_verify",
			arguments: {
				contract,
				expectedTaskAnchor,
				baseSha: "0".repeat(40),
				headSha: "1".repeat(40),
				repo: ".",
			},
		});
		assert.equal(invalid.isError, true);
		const block = invalid.content[0];
		assert.ok(block?.type === "text");
		assert.throws(() => JSON.parse(block.text));
	} finally {
		await client.close();
	}
});

test("E2E stdio: plan -> scope_verify DRIFT -> audit -> correct -> fix -> PASS -> audit, plus oversized fallback", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "scope-stdio-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const env = isolatedGitEnv(dir);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, env, encoding: "utf8" }).trim();
	const identity = [
		"-c",
		"user.name=Fixture",
		"-c",
		"user.email=fixture@example.invalid",
	];
	git("init", "-q", "--template=", "--object-format=sha1");
	mkdirSync(join(dir, ".git", "info"), { recursive: true });
	writeFileSync(join(dir, "init.txt"), "0\n");
	git("add", "init.txt");
	git(...identity, "commit", "-qm", "init");
	const baseSha = git("rev-parse", "HEAD");

	mkdirSync(join(dir, "src"), { recursive: true });
	writeFileSync(join(dir, "src/ok.ts"), "1\n");
	writeFileSync(join(dir, "outside.txt"), "drift\n");
	git("add", "-A");
	git(...identity, "commit", "-qm", "drift");
	const driftSha = git("rev-parse", "HEAD");

	// Clean up drift commit for passSha
	git("rm", "-q", "outside.txt");
	git(...identity, "commit", "-qm", "fix");
	const passSha = git("rev-parse", "HEAD");

	// 100 quoted paths keep inner JSON < 1 MiB while double-escaped CallToolResult exceeds 1 MiB
	const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
		cwd: dir,
		env,
		input: "ok\n",
		encoding: "utf8",
	}).trim();
	const seg = '"'.repeat(180);
	const prefix = Array.from({ length: 9 }, () => seg).join("/");
	const hugePaths = Array.from(
		{ length: 100 },
		(_, i) => `q/${prefix}/f${String(i).padStart(3, "0")}.txt`,
	);
	const innerBytes = Buffer.byteLength(
		JSON.stringify({ changedPaths: hugePaths, outOfScopePaths: hugePaths }),
		"utf8",
	);
	const outerBytes = Buffer.byteLength(
		JSON.stringify({
			content: [
				{
					type: "text",
					text: JSON.stringify({
						changedPaths: hugePaths,
						outOfScopePaths: hugePaths,
					}),
				},
			],
		}),
		"utf8",
	);
	assert.ok(innerBytes < 1024 * 1024, `expected inner < 1 MiB: ${innerBytes}`);
	assert.ok(outerBytes > 1024 * 1024, `expected outer > 1 MiB: ${outerBytes}`);
	const indexFile = join(dir, ".git", "tmp-stdio-index");
	const idxEnv = { ...env, GIT_INDEX_FILE: indexFile };
	execFileSync("git", ["read-tree", baseSha], { cwd: dir, env: idxEnv });
	const indexInfo = hugePaths.map((p) => `100644 ${blob}\t${p}\0`).join("");
	execFileSync("git", ["update-index", "-z", "--index-info"], {
		cwd: dir,
		env: idxEnv,
		input: indexInfo,
	});
	const tree = execFileSync("git", ["write-tree"], {
		cwd: dir,
		env: idxEnv,
		encoding: "utf8",
	}).trim();
	rmSync(indexFile, { force: true });
	const hugeSha = git(
		...identity,
		"commit-tree",
		tree,
		"-p",
		baseSha,
		"-m",
		"huge",
	);

	const client = await connect({ ORCHESTRATOR_SCOPE_REPO: dir });
	try {
		const task = {
			id: "t1",
			goal: "Change only src",
			dependsOn: [],
			scope: { kind: "declared", namespace: "repo", read: [], write: ["src"] },
			constraints: [],
			acceptance: [{ id: "scope_ok", check: "All changes stay inside src" }],
		};
		const { body: planBody } = await callJson(client, "plan", {
			workId: "w-e2e",
			objective: "Verify scope lifecycle",
			tasks: [task],
		});
		const binding = {
			contract: {
				workId: "w-e2e",
				objective: "Verify scope lifecycle",
				contractRevision: planBody.contractRevision,
				task,
			},
			expectedTaskAnchor: planBody.taskAnchors[0].anchor,
		};

		// DRIFT -> audit reported_fail -> correct repair_then_recheck
		const { body: driftBody } = await callJson(client, "scope_verify", {
			...binding,
			baseSha,
			headSha: driftSha,
			criterionId: "scope_ok",
		});
		assert.equal(driftBody.status, "DRIFT");
		assert.equal(driftBody.observation.status, "fail");
		const driftRev = driftBody.observation.artifactRevision;

		const { body: auditFail } = await callJson(client, "audit", {
			...binding,
			expectedRevisions: [
				{ criterionId: "scope_ok", artifactRevision: driftRev },
			],
			reports: [driftBody.observation],
		});
		assert.equal(auditFail.status, "reported_fail");

		const { body: correctBody } = await callJson(client, "correct", {
			...binding,
			expectedRevisions: [
				{ criterionId: "scope_ok", artifactRevision: driftRev },
			],
			reports: [driftBody.observation],
			history: [
				{
					criterionId: "scope_ok",
					taskAnchor: binding.expectedTaskAnchor,
					repairsExecuted: 0,
					current: {
						failureKey: "scope-drift",
						strategyKey: "remove-outside-file",
						evidenceReference: driftBody.observation.reference,
					},
				},
			],
		});
		assert.equal(correctBody.status, "proposed");
		assert.equal(correctBody.actions[0].action, "repair_then_recheck");

		// Fix -> PASS -> audit reported_pass
		const { body: passBody } = await callJson(client, "scope_verify", {
			...binding,
			baseSha,
			headSha: passSha,
			criterionId: "scope_ok",
		});
		assert.equal(passBody.status, "PASS");
		const passRev = passBody.observation.artifactRevision;
		const { body: auditPass } = await callJson(client, "audit", {
			...binding,
			expectedRevisions: [
				{ criterionId: "scope_ok", artifactRevision: passRev },
			],
			reports: [driftBody.observation, passBody.observation],
		});
		assert.equal(auditPass.status, "reported_pass");

		// Oversized CallToolResult over real stdio
		const { raw: hugeRaw, body: hugeBody } = await callJson(
			client,
			"scope_verify",
			{
				...binding,
				baseSha,
				headSha: hugeSha,
				criterionId: "scope_ok",
			},
			false,
		);
		assert.equal(hugeBody.status, "FUERA_DE_ALCANCE");
		assert.equal(hugeBody.reason, "LIMITE_EXCEDIDO");
		assert.equal(hugeBody.observation.status, "unknown");
		assert.ok(
			Buffer.byteLength(JSON.stringify(hugeRaw), "utf8") <= 1024 * 1024,
		);
	} finally {
		await client.close();
	}
});
