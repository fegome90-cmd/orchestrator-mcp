import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const keys = {
	request: "orchestrator-r1:request",
	ready: "orchestrator-r1:prepared",
};
const names = ["mcp__orchestrator_r1__plan", "mcp__orchestrator_r1__delegate"];
const task = (id: string, path: string) => ({
	id,
	goal: `Leave mark ${id}`,
	scope: { kind: "declared", namespace: "smoke", read: [], write: [path] },
	acceptance: [{ id: "mark", check: `File contains only ${id}` }],
});
const a = task("A", "scratch-t3/a.txt");
const b = task("B", "scratch-t3/b.txt");
const request = {
	workId: "handoff-smoke",
	objective: "Create two marks",
	tasks: [a, b],
};
type Call = (
	name: string,
	arguments_: Record<string, unknown>,
) => Promise<unknown>;

async function run(input: unknown, call: Call, inventory = names) {
	const script = await readFile(
		new URL("../../scripts/t3-prepare-r1.mjs", import.meta.url),
		"utf8",
	);
	const storage = new Map<string, unknown>([
		[keys.request, input],
		[keys.ready, { stale: true }],
	]);
	const calls: Array<{
		name: string;
		args: Record<string, unknown>;
		result: unknown;
	}> = [];
	const output: Array<unknown> = [];
	await runInNewContext(`(async () => {\n${script}\n})()`, {
		ALL_TOOLS: inventory.map((name) => ({ name })),
		load: (key: string) => storage.get(key),
		store: (key: string, value: unknown) => storage.set(key, value),
		text: (value: unknown) => output.push(JSON.parse(JSON.stringify(value))),
		tools: Object.fromEntries(
			["plan", "delegate"].map((name) => [
				`mcp__orchestrator_r1__${name}`,
				async (args: Record<string, unknown>) => {
					const result = await call(name, args);
					calls.push({ name, args: JSON.parse(JSON.stringify(args)), result });
					return result;
				},
			]),
		),
	});
	assert.equal(output.length, 1);
	return { result: output[0], ready: storage.get(keys.ready), calls };
}

const envelope = (value: unknown) => ({
	content: [{ type: "text", text: JSON.stringify(value) }],
});

test("T3 handoff over real MCP: prepares 0 / 0 / 2 and forwards exact bindings", {
	timeout: 20000,
}, async () => {
	const client = new Client({ name: "t3-handoff-test", version: "0.2.0" });
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [fileURLToPath(new URL("../src/server.js", import.meta.url))],
		}),
	);
	try {
		const call: Call = (name, arguments_) =>
			client.callTool({ name, arguments: arguments_ });
		const conflict = await run(
			{ ...request, tasks: [a, { ...b, scope: a.scope }] },
			call,
		);
		assert.deepEqual(conflict.result, {
			status: "blocked",
			phase: "plan",
			parallelSafety: "conflict",
			isError: true,
		});
		assert.deepEqual(
			conflict.calls.map((c) => c.name),
			["plan"],
		);
		assert.equal(conflict.ready, null);
		const unknown = await run(
			{ ...request, tasks: [{ ...a, scope: { kind: "unknown" } }, b] },
			call,
		);
		assert.deepEqual(unknown.result, {
			status: "blocked",
			phase: "plan",
			parallelSafety: "needs_review",
			isError: false,
		});
		assert.deepEqual(
			unknown.calls.map((c) => c.name),
			["plan"],
		);
		assert.equal(unknown.ready, null);

		const disjoint = await run(request, call);
		assert.deepEqual(
			disjoint.calls.map((c) => c.name),
			["plan", "delegate", "delegate"],
		);
		assert.deepEqual(disjoint.calls[0].args, request);
		const plan = disjoint.calls[0].result as ReturnType<typeof envelope>;
		const p = JSON.parse(plan.content[0].text);
		assert.deepEqual(disjoint.result, {
			status: "prepared",
			workId: request.workId,
			contractRevision: p.contractRevision,
			parallelSafety: "declared_disjoint",
			taskIds: ["A", "B"],
			dispatchAuthorized: false,
		});
		const ready = JSON.parse(JSON.stringify(disjoint.ready));
		for (const [index, original] of request.tasks.entries()) {
			const expectedTaskAnchor = p.taskAnchors.find(
				(x: { taskId: string }) => x.taskId === original.id,
			).anchor;
			assert.deepEqual(disjoint.calls[index + 1].args, {
				contract: {
					workId: request.workId,
					objective: request.objective,
					contractRevision: p.contractRevision,
					task: original,
				},
				expectedTaskAnchor,
			});
			const pack = ready.packages[index];
			assert.equal(pack.taskAnchor, expectedTaskAnchor);
			assert.equal(pack.anchorStatus, "matched_supplied_anchor");
			assert.equal(pack.assignmentStatus, "unassigned");
			assert.equal(pack.objective, request.objective);
			assert.equal(pack.goal, original.goal);
			assert.deepEqual(pack.scope, original.scope);
			assert.deepEqual(pack.acceptance, original.acceptance);
		}
	} finally {
		await client.close();
	}
});

test("preflight rejects a missing native tool and clears an older preparation", async () => {
	const r = await run(
		request,
		async () => assert.fail("No tool should run"),
		names.slice(0, 1),
	);
	assert.deepEqual(r.result, {
		status: "blocked",
		phase: "preflight",
		missing: [names[1]],
	});
	assert.deepEqual(r.calls, []);
	assert.equal(r.ready, null);
});

const planResult = (second: string) =>
	envelope({
		workId: request.workId,
		valid: true,
		parallelSafety: "declared_disjoint",
		issueCount: 0,
		contractRevision: "c".repeat(64),
		taskAnchors: [
			{ taskId: "A", anchor: "a".repeat(64) },
			{ taskId: "B", anchor: second },
		],
	});

test("one malformed anchor prevents every delegate call", async () => {
	const r = await run(request, async (name) => {
		assert.equal(name, "plan");
		return planResult("b".repeat(65));
	});
	assert.deepEqual(r.result, { status: "blocked", phase: "binding" });
	assert.deepEqual(
		r.calls.map((c) => c.name),
		["plan"],
	);
	assert.equal(r.ready, null);
});

test("a delegate error hides a partial batch and cannot authorize dispatch", async () => {
	let count = 0;
	const r = await run(request, async (name, args) => {
		if (name === "plan") return planResult("b".repeat(64));
		if (++count === 2) return { ...envelope({ failure: true }), isError: true };
		const { task: original, ...contract } = args.contract as {
			task: typeof a;
			workId: string;
			objective: string;
			contractRevision: string;
		};
		return envelope({
			...contract,
			taskId: original.id,
			taskAnchor: args.expectedTaskAnchor,
			anchorStatus: "matched_supplied_anchor",
			assignmentStatus: "unassigned",
		});
	});
	assert.deepEqual(r.result, {
		status: "blocked",
		phase: "delegate",
		taskId: "B",
	});
	assert.deepEqual(
		r.calls.map((c) => c.name),
		["plan", "delegate", "delegate"],
	);
	assert.equal(r.ready, null);
});
