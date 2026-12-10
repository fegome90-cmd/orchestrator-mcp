import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

test("R1: four tools share identity over real stdio", {
	timeout: 20000,
}, async () => {
	const client = new Client({ name: "r1-smoke", version: "0.2.0" });
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [fileURLToPath(new URL("../src/server.js", import.meta.url))],
	});
	await client.connect(transport);
	try {
		assert.deepEqual(
			(await client.listTools()).tools.map((t) => t.name).sort(),
			["audit", "correct", "delegate", "plan"],
		);
		const call = async (name: string, args: Record<string, unknown>) => {
			const r = await client.callTool({ name, arguments: args });
			assert.notEqual(r.isError, true, JSON.stringify(r));
			const c = r.content.find((x) => x.type === "text");
			assert.ok(c && c.type === "text");
			return JSON.parse(c.text);
		};
		const task = {
			id: "t1",
			goal: "Fix bug",
			scope: {
				kind: "declared",
				namespace: "test",
				read: [],
				write: ["src/x.ts"],
			},
			constraints: ["No commit"],
			acceptance: [{ id: "c1", check: "Test passes" }],
		};
		const p = await call("plan", {
			workId: "test",
			objective: "Keep the workspace reproducible",
			tasks: [task],
		});
		assert.equal(p.valid, true);
		const contract = {
			workId: "test",
			objective: "Keep the workspace reproducible",
			contractRevision: p.contractRevision,
			task,
		};
		const expectedTaskAnchor = p.taskAnchors[0].anchor;
		const b = { contract, expectedTaskAnchor };
		const d = await call("delegate", { ...b, worker: "synthetic" });
		assert.equal(d.taskId, "t1");
		assert.equal(d.objective, "Keep the workspace reproducible");
		assert.equal(d.goal, "Fix bug");
		assert.equal(d.assignmentStatus, "assigned");
		assert.equal(d.doneMarker, "[done]");
		const a = await call("audit", { ...b, reports: [] });
		assert.equal(a.status, "evidence_missing");
		assert.equal(a.taskAnchor, expectedTaskAnchor);
		const c = await call("correct", { ...b, findings: a.findings, attempt: 1 });
		assert.equal(c.actions[0].check, "Test passes");
		assert.equal(c.actions[0].action, "collect_or_verify_evidence");
		const conflicting = await client.callTool({
			name: "plan",
			arguments: {
				workId: "test",
				objective: "Keep the workspace reproducible",
				tasks: [task, { ...task, id: "t2" }],
			},
		});
		assert.equal(conflicting.isError, true);
		const conflictDetail = conflicting.content[0];
		assert.ok(conflictDetail?.type === "text");
		assert.equal(JSON.parse(conflictDetail.text).parallelSafety, "conflict");
		const review = await call("plan", {
			workId: "test",
			objective: "Keep the workspace reproducible",
			tasks: [task, { ...task, id: "t2", scope: { kind: "unknown" } }],
		});
		assert.equal(review.parallelSafety, "needs_review");
		const invalid = await client.callTool({
			name: "delegate",
			arguments: { ...b, expectedTaskAnchor: "0".repeat(64) },
		});
		assert.equal(invalid.isError, true);
		const schemaInvalid = await client.callTool({
			name: "plan",
			arguments: { objective: "", tasks: [] },
		});
		assert.equal(schemaInvalid.isError, true);
	} finally {
		await client.close();
	}
});
