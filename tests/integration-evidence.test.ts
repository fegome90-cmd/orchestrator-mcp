import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

test("integration evidence is bound to the candidate, not to passing lanes", {
	timeout: 20000,
}, async () => {
	const client = new Client({ name: "integration-evidence", version: "0.2.0" });
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [fileURLToPath(new URL("../src/server.js", import.meta.url))],
	});
	const call = async (name: string, args: Record<string, unknown>) => {
		const result = await client.callTool({ name, arguments: args });
		assert.notEqual(result.isError, true, JSON.stringify(result));
		const first = result.content[0];
		assert.ok(first?.type === "text");
		return JSON.parse(first.text);
	};

	try {
		await client.connect(transport);
		const lane = (id: string, path: string) => ({
			id,
			goal: `Implement ${id}`,
			scope: { kind: "declared", namespace: "repo", read: [], write: [path] },
			acceptance: [{ id: "contract", check: "Consumer accepts the response" }],
		});
		const producer = lane("producer", "src/server.ts");
		const consumer = lane("consumer", "host/consumer.ts");
		const integration = {
			id: "integration",
			goal: "Run the consumer on the combined candidate",
			dependsOn: [producer.id, consumer.id],
			acceptance: [{ id: "contract", check: "Combined consumer test passes" }],
		};
		const original = {
			workId: "combined-candidate",
			objective: "Keep the producer and consumer compatible",
		};
		const planned = await call("plan", {
			...original,
			tasks: [producer, consumer, integration],
		});
		assert.equal(planned.parallelSafety, "declared_disjoint");

		const anchor = (id: string) => {
			const entry = planned.taskAnchors.find(
				(x: { taskId: string }) => x.taskId === id,
			);
			assert.ok(entry);
			return entry.anchor;
		};
		const candidate = "candidate";
		const repaired = "repaired-candidate";
		const workerReports = [producer, consumer].map((task) => ({
			criterionId: "contract",
			taskAnchor: anchor(task.id),
			sourceKind: "worker_report",
			sourceId: task.id,
			status: "pass",
			artifactRevision: `lane-${task.id}`,
		}));
		const hostReport = (
			artifactRevision: string,
			status: "pass" | "fail" | "unknown",
		) => ({
			criterionId: "contract",
			taskAnchor: anchor(integration.id),
			sourceKind: "host_observation",
			sourceId: "host",
			status,
			artifactRevision,
			reference: `consumer-${artifactRevision}.log`,
		});
		const audit = (revision: string, reports: unknown[]) =>
			call("audit", {
				contract: {
					...original,
					contractRevision: planned.contractRevision,
					task: integration,
				},
				expectedTaskAnchor: anchor(integration.id),
				expectedRevisions: [
					{ criterionId: "contract", artifactRevision: revision },
				],
				reports,
			});

		const laneOnly = await audit(candidate, workerReports);
		assert.equal(laneOnly.status, "needs_review");
		assert.deepEqual(
			laneOnly.assessments[0].evidence.map(
				(x: { applicability: string }) => x.applicability,
			),
			["task_anchor_mismatch", "task_anchor_mismatch"],
		);
		const failed = hostReport(candidate, "fail");
		assert.equal(
			(await audit(candidate, [...workerReports, failed])).status,
			"reported_fail",
		);
		assert.equal((await audit(repaired, [failed])).status, "needs_review");
		const passed = hostReport(candidate, "pass");
		assert.equal((await audit(candidate, [passed])).status, "reported_pass");
		const stalePass = await audit(repaired, [passed]);
		assert.equal(stalePass.status, "needs_review");
		assert.equal(stalePass.assessments[0].evidence.length, 1);
		assert.equal(
			stalePass.assessments[0].evidence[0].applicability,
			"artifact_revision_mismatch",
		);
		assert.equal(
			(await audit(repaired, [failed, hostReport(repaired, "unknown")])).status,
			"needs_review",
		);
		assert.equal(
			(await audit(repaired, [failed, hostReport(repaired, "pass")])).status,
			"reported_pass",
		);
		const correct = (args: Record<string, unknown>) =>
			call("correct", {
				contract: {
					...original,
					contractRevision: planned.contractRevision,
					task: integration,
				},
				expectedTaskAnchor: anchor(integration.id),
				expectedRevisions: [
					{ criterionId: "contract", artifactRevision: candidate },
				],
				reports: [...workerReports, failed],
				...args,
			});
		const repair = await correct({
			history: [
				{
					criterionId: "contract",
					taskAnchor: anchor(integration.id),
					repairsExecuted: 0,
					current: {
						failureKey: "integration-regression",
						strategyKey: "fix-1",
						evidenceReference: "consumer-candidate.log",
					},
				},
			],
		});
		assert.equal(repair.status, "proposed");
		assert.equal(repair.actions[0].action, "repair_then_recheck");
		assert.equal(repair.actions[0].reason, "first_repair");
		assert.deepEqual(repair.recheckCriterionIds, ["contract"]);
		const escalated = await correct({ history: [], maxRepairs: 0 });
		assert.equal(escalated.status, "replan_or_escalate");
		assert.equal(escalated.actions[0].action, "replan_or_escalate");
		assert.equal(escalated.actions[0].reason, "repair_budget_exhausted");
		assert.deepEqual(escalated.recheckCriterionIds, []);
	} finally {
		await client.close();
	}
});
