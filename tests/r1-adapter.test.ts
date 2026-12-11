import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { z } from "zod";

// Same repository, MIT (see LICENSE): scripts/t3-prepare-r1.mjs @ 245994fa552f25478ed6fbc63353fd5e2e9ab305.
// Pin the Pi call body, not an approximation of its parser. No T3 dispatch tool.
const source = readFileSync(
	new URL("../../tests/fixtures/t3-prepare-r1.mjs.txt", import.meta.url),
	"utf8",
).replaceAll("\r\n", "\n");
assert.equal(
	createHash("sha256").update(source).digest("hex"),
	"caecb518ca9cb9a3f427ba94ee220cb67eeb28f935e888f0601dced2f39ae68e",
);
const adapter = new Script(`(async () => {\n${source}\n})()`, {
	filename: "t3-prepare-r1.mjs",
});
const record = z.record(z.string(), z.unknown());
const bindings = z
	.array(z.object({ taskId: z.string(), anchor: z.string() }))
	.length(2);
const task = (id: string, path?: string) => ({
	id,
	goal: `Review ${id}`,
	constraints: ["No writes"],
	acceptance: [{ id: "c1", check: "Report evidence" }],
	scope: path
		? { kind: "declared", namespace: "test", read: [], write: [path] }
		: { kind: "unknown" },
});
const request = {
	workId: "adapter",
	objective: "Check preparation",
	tasks: [task("a", "a.ts"), task("b", "b.ts")],
};
type Body = Record<string, unknown>;
type Reply = Awaited<ReturnType<Client["callTool"]>>;
type Mutation = (reply: Reply, body: Body) => unknown;
const replace =
	(fields: Body): Mutation =>
	(_, body) => ({
		content: [{ type: "text", text: JSON.stringify({ ...body, ...fields }) }],
	});
const extra: Mutation = (reply) => ({
	...reply,
	content: [...reply.content, ...reply.content],
});
const error: Mutation = (reply) => ({ ...reply, isError: true });

async function run(
	client: Client,
	tasks = request.tasks,
	change?: { step: number; mutate: Mutation },
) {
	const calls: { name: string; body: Body; isError: boolean | undefined }[] =
		[];
	const writes: unknown[] = [];
	const messages: unknown[] = [];
	const invoke = (name: string) => async (args: Body) => {
		const reply = await client.callTool({ name, arguments: args });
		assert.equal(reply.content.length, 1);
		const block = reply.content[0];
		assert.equal(block.type, "text");
		// SDK-generated tool errors are plain text rather than application JSON.
		if (name === "delegate" && reply.isError === true) {
			assert.match(block.text, /does not match supplied anchor/);
			calls.push({ name, body: {}, isError: true });
			return reply;
		}
		const body = record.parse(JSON.parse(block.text));
		const output =
			change?.step === calls.length ? change.mutate(reply, body) : reply;
		// Count only fully checked calls: the adapter catches tool exceptions.
		calls.push({ name, body, isError: reply.isError });
		return output;
	};
	const tools = {
		mcp__orchestrator_r1__plan: invoke("plan"),
		mcp__orchestrator_r1__delegate: invoke("delegate"),
	};
	await adapter.runInNewContext({
		ALL_TOOLS: Object.keys(tools),
		tools,
		load: (key: string) => {
			assert.equal(key, "orchestrator-r1:request");
			return structuredClone({ ...request, tasks });
		},
		store: (key: string, value: unknown) => {
			assert.equal(key, "orchestrator-r1:prepared");
			writes.push(structuredClone(value));
		},
		text: (value: unknown) => messages.push(structuredClone(value)),
	});
	assert.equal(messages.length, 1);
	assert.equal(writes[0], null);
	return { calls, writes, result: record.parse(messages[0]) };
}

test("R1 adapter consumes the real SDK stdio contract without dispatch", {
	timeout: 20000,
}, async (t) => {
	const client = new Client({ name: "adapter-contract", version: "1" });
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [fileURLToPath(new URL("../src/server.js", import.meta.url))],
	});
	try {
		await client.connect(transport);
		await t.test("two bound packages, no worker or dispatch", async () => {
			const { calls, writes, result } = await run(client);
			assert.deepEqual(
				calls.map((c) => c.name),
				["plan", "delegate", "delegate"],
			);
			for (const call of calls)
				assert.ok(call.isError === undefined || call.isError === false);
			const {
				valid,
				parallelSafety,
				issueCount,
				contractRevision,
				taskAnchors,
			} = calls[0].body;
			assert.equal(valid, true);
			assert.equal(parallelSafety, "declared_disjoint");
			assert.equal(issueCount, 0);
			const packages = calls.slice(1).map((c) => c.body);
			const anchors = bindings.parse(taskAnchors);
			assert.notEqual(anchors[0].anchor, anchors[1].anchor);
			for (const [index, pack] of packages.entries()) {
				assert.equal(pack.taskId, request.tasks[index].id);
				assert.equal(
					pack.taskAnchor,
					anchors.find((a) => a.taskId === pack.taskId)?.anchor,
				);
				assert.equal(pack.contractRevision, contractRevision);
				assert.equal(pack.assignmentStatus, "unassigned");
				assert.equal(Object.hasOwn(pack, "worker"), false);
			}
			assert.deepEqual(writes, [
				null,
				{
					workId: request.workId,
					contractRevision,
					packages,
					dispatchAuthorized: false,
				},
			]);
			assert.deepEqual(result, {
				status: "prepared",
				workId: request.workId,
				contractRevision,
				parallelSafety,
				taskIds: ["a", "b"],
				dispatchAuthorized: false,
			});
		});
		for (const [safety, second] of [
			["needs_review", task("b")],
			["conflict", task("b", "a.ts")],
		] as const) {
			await t.test(`${safety} stops before delegation`, async () => {
				const { calls, writes, result } = await run(client, [
					request.tasks[0],
					second,
				]);
				assert.deepEqual(
					calls.map((c) => c.name),
					["plan"],
				);
				const { body, isError } = calls[0];
				assert.equal(body.parallelSafety, safety);
				assert.equal(body.valid, safety !== "conflict");
				assert.equal(body.issueCount, 1);
				assert.equal(isError ?? false, safety === "conflict");
				assert.deepEqual(result, {
					status: "blocked",
					phase: "plan",
					parallelSafety: safety,
					isError: safety === "conflict",
				});
				assert.deepEqual(writes, [null]);
			});
		}
		await t.test(
			"same digest under different IDs: server rejects the second binding",
			async () => {
				const { calls, result, writes } = await run(client, request.tasks, {
					step: 0,
					mutate: (reply, body) => {
						const [first, second] = bindings.parse(body.taskAnchors);
						return replace({
							taskAnchors: [first, { ...second, anchor: first.anchor }],
						})(reply, body);
					},
				});
				assert.deepEqual(
					calls.map((c) => c.name),
					["plan", "delegate", "delegate"],
				);
				assert.equal(calls[2].isError, true);
				assert.deepEqual(result, {
					status: "blocked",
					phase: "delegate",
					taskId: "b",
				});
				assert.deepEqual(writes, [null]);
			},
		);
		const wrong = "0".repeat(64);
		const cases: [string, number, string, Mutation][] = [
			["two plan blocks", 0, "plan", extra],
			[
				"non-object",
				0,
				"plan",
				() => ({ content: [{ type: "text", text: "[]" }] }),
			],
			["plan error flag", 0, "plan", error],
			["invalid plan", 0, "plan", replace({ valid: false })],
			[
				"review despite no issues",
				0,
				"plan",
				replace({ parallelSafety: "needs_review" }),
			],
			["unresolved issue", 0, "plan", replace({ issueCount: 1 })],
			[
				"duplicate task anchor entry",
				0,
				"binding",
				(reply, body) => {
					const [first] = bindings.parse(body.taskAnchors);
					return replace({ taskAnchors: [first, first] })(reply, body);
				},
			],
			["two delegate blocks", 1, "delegate", extra],
			["delegate error flag", 1, "delegate", error],
			[
				"revision mismatch",
				1,
				"delegate",
				replace({ contractRevision: wrong }),
			],
			["anchor mismatch", 1, "delegate", replace({ taskAnchor: wrong })],
			["worker null", 1, "delegate", replace({ worker: null })],
			[
				"worker on final package",
				2,
				"delegate",
				replace({ worker: "synthetic" }),
			],
		];
		for (const [label, step, phase, mutate] of cases) {
			await t.test(`mutated response: ${label}`, async () => {
				const { calls, writes, result } = await run(client, request.tasks, {
					step,
					mutate,
				});
				assert.deepEqual(
					calls.map((c) => c.name),
					["plan", "delegate", "delegate"].slice(0, step + 1),
				);
				assert.equal(result.status, "blocked");
				assert.equal(result.phase, phase);
				assert.deepEqual(writes, [null]);
			});
		}
	} finally {
		await client.close();
	}
});
