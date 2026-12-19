import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const serverPath = fileURLToPath(new URL("../src/server.js", import.meta.url));
const helperFromDist = fileURLToPath(
	new URL("../../examples/tdd/tdd-evidence.mjs", import.meta.url),
);
const helperFromSrc = fileURLToPath(
	new URL("../examples/tdd/tdd-evidence.mjs", import.meta.url),
);
const helperPath = existsSync(helperFromDist) ? helperFromDist : helperFromSrc;

type Criterion = {
	id: string;
	check: string;
};

type RevisionOutput = {
	artifactRevision: string;
};

type PlanResponse = {
	contractRevision: string;
	parallelSafety: string;
	taskAnchors: Array<{ taskId: string; anchor: string }>;
};

type Assessment = {
	criterionId: string;
	state: string;
	evidence: Array<{
		applicability: string;
		status: string;
	}>;
};

type AuditResponse = {
	status: string;
	anchorStatus: string;
	assessments: Assessment[];
};

type CorrectResponse = {
	status: string;
	actions: Array<{
		criterionId: string;
		action: string;
		reason: string;
	}>;
};

type Repo = {
	cwd: string;
	env: NodeJS.ProcessEnv;
	write: (relPath: string, contents: string) => void;
	git: (args: string[]) => string;
	commitAll: (message: string) => void;
};

function runHelper<T>(args: string[], env: NodeJS.ProcessEnv = process.env): T {
	const stdout = execFileSync(process.execPath, [helperPath, ...args], {
		env,
		encoding: "utf8",
	});
	return JSON.parse(stdout) as T;
}

function createRepo(t: TestContext): Repo {
	const cwd = mkdtempSync(join(tmpdir(), "orchestrator-tdd-profile-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const env: NodeJS.ProcessEnv = {
		PATH: process.env.PATH,
		SystemRoot: process.env.SystemRoot,
		HOME: cwd,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: join(cwd, "empty-git-config"),
		GIT_AUTHOR_NAME: "Test Author",
		GIT_AUTHOR_EMAIL: "test@example.com",
		GIT_COMMITTER_NAME: "Test Author",
		GIT_COMMITTER_EMAIL: "test@example.com",
	};
	const git = (args: string[]): string => {
		const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
		assert.ifError(result.error);
		assert.equal(result.status, 0, result.stderr);
		return result.stdout;
	};
	git(["init", "--quiet", "--template="]);
	const write = (relPath: string, contents: string) => {
		const fullPath = join(cwd, relPath);
		mkdirSync(dirname(fullPath), { recursive: true });
		writeFileSync(fullPath, contents);
	};
	const commitAll = (message: string) => {
		git(["add", "-A"]);
		git(["commit", "--quiet", "-m", message]);
	};
	return { cwd, env, write, git, commitAll };
}

function assessmentState(
	auditResult: AuditResponse,
	criterionId: string,
): string {
	const found = auditResult.assessments.find(
		(assessment) => assessment.criterionId === criterionId,
	);
	assert.ok(found, `Missing assessment for ${criterionId}`);
	return found.state;
}

test("Minimal and Strict TDD profiles work over unchanged v0.2 stdio MCP", {
	timeout: 20000,
}, async (t) => {
	const client = new Client({ name: "tdd-profile-e2e", version: "0.2.0" });
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [serverPath],
	});
	const call = async <T>(
		name: string,
		args: Record<string, unknown>,
	): Promise<T> => {
		const res = await client.callTool({ name, arguments: args });
		assert.notEqual(res.isError, true, JSON.stringify(res));
		const textBlock = res.content.find((item) => item.type === "text");
		assert.ok(textBlock && textBlock.type === "text");
		return JSON.parse(textBlock.text) as T;
	};

	try {
		await client.connect(transport);
		await t.test(
			"minimal profile passes with check and green criteria",
			async (t) => {
				const repo = createRepo(t);
				const criteria = runHelper<Criterion[]>(
					["criteria", "--profile", "minimal"],
					repo.env,
				);
				assert.deepEqual(
					criteria.map((criterion) => criterion.id),
					["check", "green"],
				);
				repo.write("src/config.ts", "export const label = 'v1';\n");
				repo.commitAll("initial config");

				const task = {
					id: "t-min",
					goal: "Update config label",
					scope: {
						kind: "declared",
						namespace: "repo",
						read: [],
						write: ["src/config.ts"],
					},
					acceptance: criteria,
				};
				const original = {
					workId: "tdd-minimal-example",
					objective: "Mechanical single-file update",
				};
				const planned = await call<PlanResponse>("plan", {
					...original,
					tasks: [task],
				});
				assert.equal(planned.parallelSafety, "declared_disjoint");
				const anchor = planned.taskAnchors[0]?.anchor;
				assert.ok(anchor);
				const binding = {
					contract: {
						...original,
						contractRevision: planned.contractRevision,
						task,
					},
					expectedTaskAnchor: anchor,
				};
				const delegated = await call<{ assignmentStatus: string }>("delegate", {
					...binding,
					worker: "writer-1",
				});
				assert.equal(delegated.assignmentStatus, "assigned");

				const candidate = runHelper<RevisionOutput>(
					["candidate-revision", "--mode", "head", "--cwd", repo.cwd],
					repo.env,
				);
				assert.match(candidate.artifactRevision, /^candidate:head:/);

				const auditArgs = {
					...binding,
					expectedRevisions: criteria.map((criterion) => ({
						criterionId: criterion.id,
						artifactRevision: candidate.artifactRevision,
					})),
					reports: criteria.map((criterion) => ({
						criterionId: criterion.id,
						taskAnchor: anchor,
						sourceId: "host",
						sourceKind: "host_observation",
						status: "pass",
						reference: `${criterion.id}.log`,
						artifactRevision: candidate.artifactRevision,
					})),
				};
				const audited = await call<AuditResponse>("audit", auditArgs);
				assert.equal(audited.status, "reported_pass");

				const corrected = await call<CorrectResponse>("correct", auditArgs);
				assert.equal(corrected.status, "no_repair_proposed");
				assert.equal(corrected.actions.length, 0);
			},
		);

		await t.test(
			"strict_tdd profile enforces RED binding, staleness, independent conflict/unknown, and repair gating",
			async (t) => {
				const repo = createRepo(t);
				const criteria = runHelper<Criterion[]>(
					["criteria", "--profile", "strict_tdd"],
					repo.env,
				);
				assert.deepEqual(
					criteria.map((criterion) => criterion.id),
					["tdd_red", "tdd_green", "tdd_triangulate", "tdd_verify"],
				);
				repo.write(
					"src/rules.ts",
					"export const classify = (_value: string): string => {\n\tthrow new Error('not implemented');\n};\n",
				);
				repo.commitAll("base stub");

				const task = {
					id: "t-strict",
					goal: "Implement rule engine",
					scope: {
						kind: "declared",
						namespace: "repo",
						read: [],
						write: ["src/rules.ts", "tests/rules.test.ts"],
					},
					acceptance: criteria,
				};
				const original = {
					workId: "tdd-strict-example",
					objective: "Strict TDD over stdio MCP",
				};
				const planned = await call<PlanResponse>("plan", {
					...original,
					tasks: [task],
				});
				const anchor = planned.taskAnchors[0]?.anchor;
				assert.ok(anchor);
				const binding = {
					contract: {
						...original,
						contractRevision: planned.contractRevision,
						task,
					},
					expectedTaskAnchor: anchor,
				};
				const delegated = await call<{ assignmentStatus: string }>("delegate", {
					...binding,
					worker: "writer-1",
				});
				assert.equal(delegated.assignmentStatus, "assigned");

				// 1. RED revision binds base tree and untracked failing test bytes.
				repo.write(
					"tests/rules.test.ts",
					"test('rules', () => { assert.equal(classify('x'), 'x'); });\n",
				);
				const red = runHelper<RevisionOutput>(
					[
						"red-revision",
						"--base",
						"HEAD",
						"--tests",
						"tests/rules.test.ts",
						"--cwd",
						repo.cwd,
					],
					repo.env,
				);
				assert.match(red.artifactRevision, /^red:/);
				const redRev = red.artifactRevision;

				const report = (
					criterionId: string,
					artifactRevision: string,
					status: "pass" | "fail" | "unknown",
					reference: string,
					sourceId = "host",
					sourceKind: "host_observation" | "worker_report" = "host_observation",
				) => ({
					criterionId,
					taskAnchor: anchor,
					sourceId,
					sourceKind,
					status,
					reference,
					artifactRevision,
				});
				const expectedFor = (criterionRevision: string) => [
					{ criterionId: "tdd_red", artifactRevision: redRev },
					{
						criterionId: "tdd_green",
						artifactRevision: criterionRevision,
					},
					{
						criterionId: "tdd_triangulate",
						artifactRevision: criterionRevision,
					},
					{
						criterionId: "tdd_verify",
						artifactRevision: criterionRevision,
					},
				];

				// 2. Audit without tdd_red stays needs_review with tdd_red missing.
				const pendingRev = "candidate:pending";
				const missingRed = await call<AuditResponse>("audit", {
					...binding,
					expectedRevisions: expectedFor(pendingRev),
					reports: [
						report("tdd_green", pendingRev, "pass", "green-pending.log"),
						report("tdd_triangulate", pendingRev, "pass", "tri-pending.log"),
						report("tdd_verify", pendingRev, "pass", "verify-pending.log"),
					],
				});
				assert.equal(missingRed.status, "needs_review");
				assert.equal(assessmentState(missingRed, "tdd_red"), "missing");

				// 3. Commit implementation + test; candidate v1 passes with RED binding.
				repo.write(
					"src/rules.ts",
					"export const classify = (value: string): string => value.trim().toLowerCase();\n",
				);
				repo.commitAll("implement rules with red test");
				const candV1Output = runHelper<RevisionOutput>(
					["candidate-revision", "--mode", "head", "--cwd", repo.cwd],
					repo.env,
				);
				const candV1 = candV1Output.artifactRevision;
				assert.match(candV1, /^candidate:head:/);
				const redReport = report("tdd_red", redRev, "pass", "red-fail.log");
				const passV1Reports = [
					redReport,
					report("tdd_green", candV1, "pass", "green-v1.log"),
					report("tdd_triangulate", candV1, "pass", "tri-v1.log"),
					report("tdd_verify", candV1, "pass", "verify-v1.log"),
				];
				const passV1 = await call<AuditResponse>("audit", {
					...binding,
					expectedRevisions: expectedFor(candV1),
					reports: passV1Reports,
				});
				assert.equal(passV1.status, "reported_pass");

				// 4. Narrative notes under odd/tasks do not stale code evidence.
				repo.write("odd/tasks/note.md", "# narrative note\n");
				repo.commitAll("add narrative note");
				const candAfterNote = runHelper<RevisionOutput>(
					["candidate-revision", "--mode", "head", "--cwd", repo.cwd],
					repo.env,
				).artifactRevision;
				assert.equal(candAfterNote, candV1);

				// 5. Staged candidate v2 keeps RED valid and stales v1 checks.
				repo.write(
					"src/rules.ts",
					"export const classify = (value: string): string => value.trim().toUpperCase();\n",
				);
				repo.git(["add", "src/rules.ts"]);
				const candV2Staged = runHelper<RevisionOutput>(
					["candidate-revision", "--mode", "staged", "--cwd", repo.cwd],
					repo.env,
				).artifactRevision;
				assert.match(candV2Staged, /^candidate:staged:/);
				assert.notEqual(candV2Staged, candV1);
				const staleAudit = await call<AuditResponse>("audit", {
					...binding,
					expectedRevisions: expectedFor(candV2Staged),
					reports: passV1Reports,
				});
				assert.equal(assessmentState(staleAudit, "tdd_red"), "reported_pass");
				assert.equal(assessmentState(staleAudit, "tdd_green"), "stale");
				assert.equal(assessmentState(staleAudit, "tdd_triangulate"), "stale");
				assert.equal(assessmentState(staleAudit, "tdd_verify"), "stale");

				// 6. Commit staged change and compute candidate v2 at HEAD.
				repo.git(["commit", "--quiet", "-m", "v2 rule change"]);
				const candV2 = runHelper<RevisionOutput>(
					["candidate-revision", "--mode", "head", "--cwd", repo.cwd],
					repo.env,
				).artifactRevision;
				assert.match(candV2, /^candidate:head:/);
				assert.notEqual(candV2, candV1);

				// 7. Independent verifier fail/unknown over worker pass yields conflict/unknown.
				const passAtV2Reports = [
					redReport,
					report("tdd_green", candV2, "pass", "green-v2.log"),
					report("tdd_triangulate", candV2, "pass", "tri-v2.log"),
				];
				const workerPass = report(
					"tdd_verify",
					candV2,
					"pass",
					"worker-verify.log",
					"worker-1",
					"worker_report",
				);
				const conflictAudit = await call<AuditResponse>("audit", {
					...binding,
					expectedRevisions: expectedFor(candV2),
					reports: [
						...passAtV2Reports,
						workerPass,
						report(
							"tdd_verify",
							candV2,
							"fail",
							"verifier-probe.log",
							"verifier-1",
							"host_observation",
						),
					],
				});
				assert.equal(conflictAudit.status, "needs_review");
				assert.equal(assessmentState(conflictAudit, "tdd_verify"), "conflict");

				const unknownAudit = await call<AuditResponse>("audit", {
					...binding,
					expectedRevisions: expectedFor(candV2),
					reports: [
						...passAtV2Reports,
						workerPass,
						report(
							"tdd_verify",
							candV2,
							"unknown",
							"verifier-blocked.log",
							"verifier-1",
							"host_observation",
						),
					],
				});
				assert.equal(unknownAudit.status, "needs_review");
				assert.equal(assessmentState(unknownAudit, "tdd_verify"), "unknown");

				// 8. Host failure with maxRepairs 0 escalates.
				const hostFailReports = [
					...passAtV2Reports,
					report(
						"tdd_verify",
						candV2,
						"fail",
						"verifier-fail.log",
						"verifier-1",
						"host_observation",
					),
				];
				const exhausted = await call<CorrectResponse>("correct", {
					...binding,
					expectedRevisions: expectedFor(candV2),
					reports: hostFailReports,
					maxRepairs: 0,
				});
				assert.equal(exhausted.status, "replan_or_escalate");
				assert.equal(exhausted.actions[0]?.reason, "repair_budget_exhausted");

				// 9. Host failure plus matching history reference proposes a repair.
				const repairProposal = await call<CorrectResponse>("correct", {
					...binding,
					expectedRevisions: expectedFor(candV2),
					reports: hostFailReports,
					maxRepairs: 2,
					history: [
						{
							criterionId: "tdd_verify",
							taskAnchor: anchor,
							repairsExecuted: 0,
							current: {
								failureKey: "probe_fail",
								strategyKey: "fix-edge",
								evidenceReference: "verifier-fail.log",
							},
						},
					],
				});
				assert.equal(repairProposal.status, "proposed");
				assert.equal(repairProposal.actions[0]?.action, "repair_then_recheck");

				// 10. Clean independent host pass on candidate v2 yields reported_pass.
				const cleanV2 = await call<AuditResponse>("audit", {
					...binding,
					expectedRevisions: expectedFor(candV2),
					reports: [
						...passAtV2Reports,
						report(
							"tdd_verify",
							candV2,
							"pass",
							"verifier-pass.log",
							"verifier-1",
							"host_observation",
						),
					],
				});
				assert.equal(cleanV2.status, "reported_pass");
			},
		);
	} finally {
		await client.close().catch(() => {});
		await transport.close().catch(() => {});
	}
});
