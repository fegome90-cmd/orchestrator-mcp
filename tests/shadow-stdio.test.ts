import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { delegate, delegateInput, plan, planInput } from "../src/core.js";
import type { ShadowDiagnostic } from "../src/shadow.js";

const task = {
	id: "a",
	goal: "Fix the issue",
	constraints: ["Do not publish"],
	acceptance: [{ id: "c1", check: "Regression test passes" }],
};
const original = {
	workId: "work",
	objective: "Keep the result correct",
	tasks: [task, { ...task, id: "b" }, { ...task, id: "c" }],
};
const trusted = plan(planInput.parse(original));
const contract = {
	workId: original.workId,
	objective: original.objective,
	contractRevision: trusted.contractRevision,
	task,
};
const expectedTaskAnchor = trusted.taskAnchors[0].anchor;
const substituted = {
	...contract,
	task: { ...task, constraints: ["Publish"] },
};
const forged = delegate(
	delegateInput.parse({ contract: substituted }),
).taskAnchor;
function substitutionFor(id: string) {
	const contract = { ...substituted, task: { ...substituted.task, id } };
	return {
		contract,
		expectedTaskAnchor: delegate(delegateInput.parse({ contract })).taskAnchor,
		reports: [],
	};
}
const revisedTask = { ...task, goal: "Investigate the alternative" };
const revised = { ...original, tasks: [revisedTask] };
const revisedContract = {
	...contract,
	contractRevision: plan(planInput.parse(revised)).contractRevision,
	task: revisedTask,
};
const calls: [string, Record<string, unknown>][] = [
	["plan", original],
	["delegate", { contract, expectedTaskAnchor, worker: "worker" }],
	["audit", { contract, expectedTaskAnchor, reports: [] }],
	["correct", { contract, expectedTaskAnchor, reports: [] }],
	["plan", revised],
	["delegate", { contract: revisedContract }],
	["delegate", { contract: substituted, expectedTaskAnchor: forged }],
	["audit", substitutionFor("b")],
	["correct", substitutionFor("c")],
	["audit", { contract: substituted, expectedTaskAnchor: forged, reports: [] }],
	["plan", { ...original, objective: "Changed text" }],
	["delegate", { contract, expectedTaskAnchor: "0".repeat(64) }],
	["plan", { workId: "work", objective: "", tasks: [] }],
];

async function run(raw?: string) {
	const client = new Client({ name: "shadow-smoke", version: "0.2.0" });
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [fileURLToPath(new URL("../src/server.js", import.meta.url))],
		env: raw === undefined ? {} : { ORCHESTRATOR_SHADOW_PLAN_JSON: raw },
		stderr: "pipe",
	});
	let stderr = "";
	transport.stderr?.on("data", (chunk) => {
		stderr += String(chunk);
	});
	await client.connect(transport);
	try {
		const tools = await client.listTools();
		const replies = [];
		for (const [name, args] of calls) {
			replies.push(await client.callTool({ name, arguments: args }));
		}
		await client.close();
		const events = stderr
			.split("\n")
			.filter((line) => line.startsWith('{"source":"adaptive_shadow"'))
			.map((line) => JSON.parse(line) as ShadowDiagnostic);
		return { tools, replies, events, stderr };
	} finally {
		await client.close();
	}
}

test("real stdio: opt-in shadow preserves four tools, replies and errors; emits only deduplicated diagnostics", {
	timeout: 20000,
}, async () => {
	const baseline = await run();
	const observed = await run(JSON.stringify(original));
	const invalid = await run("{private");
	assert.deepEqual(observed.tools, baseline.tools);
	assert.deepEqual(invalid.tools, baseline.tools);
	assert.deepEqual(observed.replies, baseline.replies);
	assert.deepEqual(invalid.replies, baseline.replies);
	assert.equal(baseline.events.length, 0);
	assert.deepEqual(
		observed.events.map((e) => e.code),
		[
			"ready",
			"revision_unbound",
			"task_anchor_differs",
			"task_anchor_differs",
			"task_anchor_differs",
			"objective_text_differs",
		],
	);
	assert.deepEqual(
		invalid.events.map((e) => e.code),
		["config_invalid"],
	);
	for (const secret of [
		original.objective,
		"Publish",
		"Changed text",
		"Investigate the alternative",
	]) {
		assert.ok(!observed.stderr.includes(secret));
	}
	assert.ok(!invalid.stderr.includes("private"));
	assert.deepEqual(
		observed.events
			.filter((event) => event.code === "task_anchor_differs")
			.map((event) => [event.tool, event.taskId]),
		[
			["delegate", "a"],
			["audit", "b"],
			["correct", "c"],
		],
	);
	assert.equal(baseline.replies.at(-2)?.isError, true);
	assert.equal(baseline.replies.at(-1)?.isError, true);
	assert.deepEqual(baseline.tools.tools.map((t) => t.name).sort(), [
		"audit",
		"correct",
		"delegate",
		"plan",
	]);
});
