import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as z from "zod/v4";

const cases = [
	{ label: "single", size: 1 },
	{ label: "disjoint", size: 32 },
	{ label: "shared", size: 32, path: "shared.md" },
	{
		label: "shared-long",
		size: 32,
		path: `${"revisión/".repeat(12)}shared.md`,
	},
];

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const reportSchema = z.object({
	valid: z.boolean(),
	parallelSafety: z.string(),
	contractRevision: digest,
	issueCount: z.number(),
	issues: z.array(
		z.object({
			kind: z.literal("shared_resource"),
			access: z.literal("write/write"),
			resources: z.array(z.string()),
		}),
	),
	taskAnchors: z.array(z.object({ taskId: z.string(), anchor: digest })),
});

const timeout = 20000;
test("plan response sizes over stdio preserve conflict counts and anchors", {
	timeout,
}, async (context) => {
	const child = spawn(
		process.execPath,
		[fileURLToPath(new URL("../src/server.js", import.meta.url))],
		{ timeout, stdio: ["pipe", "pipe", "inherit"] },
	);
	const closed = once(child, "close");
	const output = createInterface({
		input: child.stdout,
		crlfDelay: Number.POSITIVE_INFINITY,
	});
	const lines = output[Symbol.asyncIterator]();
	const send = (message: object) =>
		child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
	async function request(id: number, method: string, params: object) {
		send({ id, method, params });
		const line = await lines.next();
		assert.ok(!line.done, "stdio closed before response");
		const envelope = JSON.parse(line.value);
		assert.equal(envelope.jsonrpc, "2.0");
		assert.equal(envelope.id, id);
		assert.equal(envelope.error, undefined);
		// Measure the actual JSON-RPC line, excluding the transport newline.
		return {
			result: envelope.result,
			bytes: Buffer.byteLength(line.value, "utf8"),
		};
	}
	try {
		const protocolVersion = "2025-11-25";
		const init = await request(1, "initialize", {
			protocolVersion,
			capabilities: {},
			clientInfo: { name: "response-size-fixture", version: "1" },
		});
		assert.equal(init.result.protocolVersion, protocolVersion);
		send({ method: "notifications/initialized" });
		for (const [index, { label, size, path }] of cases.entries()) {
			const tasks = Array.from({ length: size }, (_, i) => ({
				id: `t${i + 1}`,
				goal: "Revisar ficha sintética",
				scope: {
					kind: "declared",
					namespace: "repo",
					read: [],
					write: [path ?? `task-${i + 1}.md`],
				},
				acceptance: [
					{ id: "c1", check: "La ficha contiene el resultado esperado" },
				],
			}));
			const { result, bytes } = await request(index + 3, "tools/call", {
				name: "plan",
				arguments: { workId: "fixture", objective: "Revisar fichas", tasks },
			});
			const conflict = path !== undefined;
			assert.equal(result.isError, conflict ? true : undefined);
			assert.equal(result.content.length, 1);
			assert.equal(result.content[0].type, "text");
			const text = result.content[0].text;
			const report = reportSchema.parse(JSON.parse(text));
			assert.equal(report.valid, !conflict);
			assert.equal(
				report.parallelSafety,
				conflict ? "conflict" : "declared_disjoint",
			);
			assert.equal(report.issueCount, conflict ? (size * (size - 1)) / 2 : 0);
			assert.equal(report.issues.length, conflict ? 32 : 0);
			for (const issue of report.issues)
				assert.deepEqual(issue.resources, [path, path]);
			assert.deepEqual(
				report.taskAnchors.map((a) => a.taskId).sort(),
				tasks.map((t) => t.id).sort(),
			);
			assert.equal(new Set(report.taskAnchors.map((a) => a.anchor)).size, size);
			context.diagnostic(
				JSON.stringify({
					label,
					envelopeBytes: bytes,
					textBytes: Buffer.byteLength(text, "utf8"),
					total: report.issueCount,
					emitted: report.issues.length,
					anchors: report.taskAnchors.length,
					isError: result.isError ?? "absent",
				}),
			);
		}
	} finally {
		output.close();
		child.stdin.end();
		child.kill();
		await closed;
	}
});
