import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

test("official SDK: initialize, list and call all four tools over stdio", {
	timeout: 20000,
}, async () => {
	const client = new Client({ name: "orchestrator-smoke", version: "0.1.0" });
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [fileURLToPath(new URL("../src/server.js", import.meta.url))],
	});
	await client.connect(transport);
	try {
		const { tools } = await client.listTools();
		assert.deepEqual(tools.map((t) => t.name).sort(), [
			"audit",
			"correct",
			"delegate",
			"plan",
		]);
		const criterion = { id: "c1", check: "Test passes" };
		const task = { id: "t1", goal: "Fix bug", acceptance: [criterion] };
		const cases = [
			["plan", { objective: "Fix", tasks: [task] }, "valid", true],
			["delegate", { task }, "taskId", "t1"],
			[
				"audit",
				{ criteria: [criterion], reports: [] },
				"status",
				"evidence_missing",
			],
			[
				"correct",
				{
					findings: [
						{ criterionId: "c1", check: "Test passes", status: "unknown" },
					],
					attempt: 1,
				},
				"status",
				"proposed",
			],
		] as const;
		for (const [name, args, key, expected] of cases) {
			const r = await client.callTool({
				name,
				arguments: args as Record<string, unknown>,
			});
			assert.notEqual(r.isError, true, JSON.stringify(r));
			const content = r.content.find((c) => c.type === "text");
			assert.ok(content && content.type === "text");
			assert.equal(JSON.parse(content.text)[key], expected);
		}
		const overlap = await client.callTool({
			name: "plan",
			arguments: {
				objective: "Fix",
				tasks: [
					{ ...task, id: "t1", scope: ["src/x.ts"] },
					{ ...task, id: "t2", scope: ["src/x.ts"] },
				],
			},
		});
		assert.equal(overlap.isError, true);
		const delegated = await client.callTool({
			name: "delegate",
			arguments: { task },
		});
		const dtext = (
			delegated.content.find((c) => c.type === "text") as { text: string }
		).text;
		const d = JSON.parse(dtext);
		assert.equal(d.doneMarker, "[done]");
		assert.deepEqual(d.reportFields, [
			"artifacts",
			"checks_run",
			"results",
			"blockers",
		]);
		assert.ok(d.report);
		const invalid = await client.callTool({
			name: "plan",
			arguments: { objective: "", tasks: [] },
		});
		assert.equal(invalid.isError, true);
	} finally {
		await client.close();
	}
});
