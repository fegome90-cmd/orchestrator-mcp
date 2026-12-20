import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

test("v0.2: four tools share identity and reconcile evidence over real stdio", {
	timeout: 20000,
}, async (context) => {
	const client = new Client({ name: "v02-smoke", version: "0.2.0" });
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [fileURLToPath(new URL("../src/server.js", import.meta.url))],
	});
	await client.connect(transport);
	try {
		await context.test(
			"tools/list exposes agent guidance on nested, optional and defaulted inputs",
			async () => {
				const { tools } = await client.listTools();
				const toolsByName = new Map(tools.map((tool) => [tool.name, tool]));
				assert.deepEqual(tools.map((tool) => tool.name).sort(), [
					"audit",
					"correct",
					"delegate",
					"plan",
				]);
				const checks = [
					["plan", ["tasks", "items", "properties", "scope"], /isolation/i],
					["delegate", ["worker"], /label/i],
					[
						"delegate",
						["contract", "properties", "contractRevision"],
						/64.*hex/i,
					],
					["audit", ["expectedTaskAnchor"], /needs_review/],
					[
						"audit",
						["reports", "items", "properties", "artifactRevision"],
						/opaque/i,
					],
					[
						"audit",
						["reports", "items", "properties", "reference"],
						/reported_pass/,
					],
					["audit", ["expectedRevisions"], /per criterion/i],
					["correct", ["expectedTaskAnchor"], /no actions/i],
					["correct", ["maxRepairs"], /0.*host.*before.*history/i],
					[
						"correct",
						[
							"history",
							"items",
							"properties",
							"current",
							"properties",
							"evidenceReference",
						],
						/match.*reference/i,
					],
				] as const;
				for (const [toolName, path, expected] of checks) {
					let value: unknown =
						toolsByName.get(toolName)?.inputSchema.properties;
					for (const key of [...path, "description"]) {
						value =
							value !== null && typeof value === "object"
								? Object.getOwnPropertyDescriptor(value, key)?.value
								: undefined;
					}
					const label = `${toolName}.${path.join(".")}`;
					assert.ok(typeof value === "string", `Missing description: ${label}`);
					assert.match(value, expected, label);
				}
			},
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
		const expectedRevisions = [{ criterionId: "c1", artifactRevision: "r2" }];
		const report = {
			criterionId: "c1",
			taskAnchor: expectedTaskAnchor,
			sourceId: "host",
			sourceKind: "host_observation",
			status: "fail",
			artifactRevision: "r2",
			reference: "synthetic-test.log",
		};
		const stale = {
			...report,
			sourceId: "worker",
			sourceKind: "worker_report",
			status: "pass",
			artifactRevision: "r1",
		};
		const auditArgs = { ...b, expectedRevisions, reports: [report, stale] };
		const a = await call("audit", auditArgs);
		assert.equal(a.status, "reported_fail");
		assert.equal(
			a.assessments[0].evidence[1].applicability,
			"artifact_revision_mismatch",
		);
		assert.equal(a.taskAnchor, expectedTaskAnchor);
		const history = [
			{
				criterionId: "c1",
				taskAnchor: expectedTaskAnchor,
				repairsExecuted: 0,
				current: {
					failureKey: "regression",
					strategyKey: "fix-1",
					evidenceReference: "synthetic-test.log",
				},
			},
		];
		const c = await call("correct", { ...auditArgs, history });
		assert.equal(c.actions[0].check, "Test passes");
		assert.equal(c.actions[0].action, "repair_then_recheck");
		assert.deepEqual(c.recheckCriterionIds, ["c1"]);

		const twoFailures = [report, { ...report, reference: "second.log" }];
		const unresolved = await call("correct", {
			...auditArgs,
			reports: twoFailures,
			history: [
				{
					...history[0],
					current: { failureKey: "second", strategyKey: "fix-second" },
				},
			],
		});
		assert.equal(unresolved.actions[0].action, "collect_or_verify_evidence");
		assert.equal(unresolved.actions[0].reason, "failure_reference_required");
		const selectedHistory = [
			{
				...history[0],
				current: {
					failureKey: "second",
					strategyKey: "fix-second",
					evidenceReference: "second.log",
				},
			},
		];
		for (const reports of [twoFailures, [...twoFailures].reverse()]) {
			const selected = await call("correct", {
				...auditArgs,
				reports,
				history: selectedHistory,
			});
			assert.equal(selected.actions[0].action, "repair_then_recheck");
			assert.equal(selected.actions[0].reference, "second.log");
			assert.equal(selected.actions[0].failureKey, "second");
		}
		const uncertainArgs = {
			...auditArgs,
			reports: [
				{ ...stale, artifactRevision: "r2" },
				{ ...report, status: "unknown" },
			],
		};
		const uncertain = await call("audit", uncertainArgs);
		assert.equal(uncertain.assessments[0].state, "unknown");
		assert.equal(uncertain.status, "needs_review");
		const pending = await call("correct", uncertainArgs);
		assert.equal(pending.actions[0].action, "collect_or_verify_evidence");
		assert.equal(pending.status, "needs_review");
		const exhausted = await call("correct", {
			...auditArgs,
			history: [{ ...history[0], repairsExecuted: 2 }],
		});
		assert.equal(exhausted.status, "replan_or_escalate");
		const conflict = await call("audit", {
			...auditArgs,
			reports: [report, { ...stale, artifactRevision: "r2" }],
		});
		assert.equal(conflict.assessments[0].state, "conflict");
		const missing = await call("correct", { ...b, reports: [] });
		assert.equal(missing.actions[0].action, "collect_or_verify_evidence");
		const conflicting = await client.callTool({
			name: "plan",
			arguments: {
				workId: "test",
				objective: "Keep the workspace reproducible",
				tasks: [task, { ...task, id: "t2" }],
			},
		});
		assert.equal(conflicting.isError, true);
		assert.equal(conflicting.content.length, 1);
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
		const invalidDetail = invalid.content[0];
		assert.ok(invalidDetail?.type === "text");
		assert.throws(() => JSON.parse(invalidDetail.text), SyntaxError);
		assert.match(
			invalidDetail.text,
			/Task contract does not match supplied anchor/,
		);
		const schemaInvalid = await client.callTool({
			name: "plan",
			arguments: { objective: "", tasks: [] },
		});
		assert.equal(schemaInvalid.isError, true);
		const schemaInvalidDetail = schemaInvalid.content[0];
		assert.ok(schemaInvalidDetail?.type === "text");
		assert.throws(() => JSON.parse(schemaInvalidDetail.text), SyntaxError);
		assert.match(schemaInvalidDetail.text, /invalid|validation/i);
	} finally {
		await client.close();
	}
});
