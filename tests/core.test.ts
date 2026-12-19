import assert from "node:assert/strict";
import { test } from "node:test";
import {
	audit,
	auditInput,
	correct,
	correctInput,
	delegate,
	delegateInput,
	plan,
	planInput,
} from "../src/core.js";

const c = { id: "c1", check: "Regression test passes" };
const declared = (
	write: string[] = [],
	read: string[] = [],
	namespace = "shared",
) => ({ kind: "declared" as const, namespace, read, write });
const t = (id: string, dependsOn: string[] = [], scope = declared()) => ({
	id,
	goal: `Implement ${id}`,
	dependsOn,
	scope,
	constraints: ["No commit"],
	acceptance: [c],
});
const p = (tasks: unknown[]) =>
	plan(planInput.parse({ workId: "work", objective: "Ship", tasks }));
const bind = (task = t("a")) => {
	const x = p([task]);
	return {
		contract: {
			workId: "work",
			objective: "Ship",
			contractRevision: x.contractRevision,
			task,
		},
		expectedTaskAnchor: x.taskAnchors[0].anchor,
	};
};
test("parallel and sequential DAG", () =>
	assert.deepEqual(p([t("a"), t("b"), t("c", ["a", "b"])]).waves, [
		["a", "b"],
		["c"],
	]));
test("invalid task IDs and dependencies", () => {
	assert.throws(() => p([t("a"), t("a")]), /Duplicate/);
	assert.throws(() => p([t("a", ["b"])]), /Unknown/);
	assert.throws(() => p([t("a", ["b"]), t("b", ["a"])]), /cycle/);
	assert.throws(() => p([t("a", ["a"])]), /cycle/);
	assert.throws(() => p([t("a"), t("b", ["a", "a"])]), /Duplicate/);
});
test("criteria scoped by task; empty and duplicate invalid", () => {
	assert.equal(p([t("a"), t("b")]).taskAnchors.length, 2);
	assert.throws(() => p([{ ...t("a"), acceptance: [] }]));
	assert.throws(() => p([{ ...t("a"), acceptance: [c, c] }]), /Duplicate/);
});
test("canonical revision independent of task order, criterion order and lexical path aliases", () => {
	const cs = [c, { id: "c2", check: "Second" }];
	const a = { ...t("a", [], declared(["./src//x.ts"])), acceptance: cs };
	const b = t("b");
	const q = p([a, b]);
	const r = p([
		b,
		{ ...a, scope: declared(["src\\x.ts"]), acceptance: [...cs].reverse() },
	]);
	assert.equal(q.contractRevision, r.contractRevision);
	assert.equal(q.taskAnchors[0].anchor, r.taskAnchors[1].anchor);
	assert.notEqual(
		q.contractRevision,
		p([{ ...a, goal: "Different" }, b]).contractRevision,
	);
	assert.notEqual(
		q.contractRevision,
		p([{ ...a, constraints: ["Commit"] }, b]).contractRevision,
	);
});
test("H5: plan binds constraints order and duplicates into revision and anchors", () => {
	const ordered = p([{ ...t("a"), constraints: ["a", "b"] }]);
	const reordered = p([{ ...t("a"), constraints: ["b", "a"] }]);
	const duplicated = p([{ ...t("a"), constraints: ["a", "a"] }]);
	const single = p([{ ...t("a"), constraints: ["a"] }]);
	assert.notEqual(ordered.contractRevision, reordered.contractRevision);
	assert.notEqual(
		ordered.taskAnchors[0].anchor,
		reordered.taskAnchors[0].anchor,
	);
	assert.notEqual(duplicated.contractRevision, single.contractRevision);
	assert.notEqual(
		duplicated.taskAnchors[0].anchor,
		single.taskAnchors[0].anchor,
	);
	const delegated = delegate(
		delegateInput.parse({
			contract: {
				workId: "work",
				objective: "Ship",
				contractRevision: duplicated.contractRevision,
				task: { ...t("a"), constraints: ["a", "a"] },
			},
			expectedTaskAnchor: duplicated.taskAnchors[0].anchor,
		}),
	);
	assert.deepEqual(delegated.constraints, ["a", "a"]);
});
test("same-wave conflict and parent-child overlap", () => {
	const r = p([
		t("a", [], declared(["src"])),
		t("b", [], declared(["src/x.ts"])),
	]);
	assert.equal(r.valid, false);
	assert.equal(r.parallelSafety, "conflict");
	assert.deepEqual(r.issues[0], {
		taskIds: ["a", "b"],
		kind: "shared_resource",
		resources: ["src", "src/x.ts"],
		access: "write/write",
	});
});
test("unordered cross-wave writers detected", () => {
	const r = p([
		t("a", [], declared(["src/x.ts"])),
		t("b"),
		t("c", ["b"], declared(["src/x.ts"])),
	]);
	assert.deepEqual(r.waves, [["a", "b"], ["c"]]);
	assert.equal(r.parallelSafety, "conflict");
	assert.deepEqual(r.issues[0].taskIds, ["a", "c"]);
});
test("direct and transitive dependencies serialize overlap", () => {
	const w = declared(["src/x.ts"]);
	assert.equal(
		p([t("a", [], w), t("b", ["a"], w), t("c", ["b"], w)]).parallelSafety,
		"declared_disjoint",
	);
});
test("read-write conflicts; read-read and disjoint declared paths do not", () => {
	assert.equal(
		p([t("a", [], declared(["x"])), t("b", [], declared([], ["x"]))])
			.parallelSafety,
		"conflict",
	);
	assert.equal(
		p([t("a", [], declared([], ["x"])), t("b", [], declared([], ["x"]))])
			.parallelSafety,
		"declared_disjoint",
	);
	assert.equal(
		p([t("a", [], declared(["x"])), t("b", [], declared(["y"]))])
			.parallelSafety,
		"declared_disjoint",
	);
});
test("unknown scope and cross-namespace overlap require review", () => {
	assert.equal(
		p([{ ...t("a"), scope: { kind: "unknown" } }, t("b")]).parallelSafety,
		"needs_review",
	);
	const r = p([
		t("a", [], declared(["x"], [], "a")),
		t("b", [], declared(["x"], [], "b")),
	]);
	assert.equal(r.parallelSafety, "needs_review");
	assert.equal(r.issues[0].kind, "cross_namespace_overlap");
});
test("ambiguous paths rejected; repeated aliases in one task allowed", () => {
	assert.throws(() => p([t("a", [], declared(["../outside"]))]), /Ambiguous/);
	assert.throws(() => p([t("a", [], declared(["src/*"]))]), /relative logical/);
	assert.equal(p([t("a", [], declared(["src/x", "./src/x"]))]).valid, true);
});
test("issue output bounded without hiding conflict status", () => {
	const many = Array.from({ length: 12 }, (_, i) =>
		t(`t${i}`, [], declared(["x"])),
	);
	const r = p(many);
	assert.equal(r.issueCount, 66);
	assert.equal(r.issues.length, 32);
	assert.equal(r.valid, false);
});
test("delegate preserves criteria, scope, constraints and markers", () => {
	const task = t("a", [], declared(["src/x.ts"]));
	const r = delegate(delegateInput.parse({ ...bind(task), worker: "Codex" }));
	assert.equal(r.anchorStatus, "matched_supplied_anchor");
	assert.equal(r.assignmentStatus, "assigned");
	assert.equal(r.workId, "work");
	assert.equal(r.taskId, "a");
	assert.deepEqual(r.scope, task.scope);
	assert.deepEqual(r.constraints, task.constraints);
	assert.deepEqual(r.acceptance, [c]);
	assert.equal(r.doneMarker, "[done]");
	assert.deepEqual(r.reportFields, [
		"artifacts",
		"checks_run",
		"results",
		"blockers",
	]);
});
test("missing anchor and worker are explicit", () => {
	const { contract } = bind();
	const r = delegate(delegateInput.parse({ contract }));
	assert.equal(r.assignmentStatus, "unassigned");
	assert.equal(r.anchorStatus, "not_provided");
});
test("H1: supplied worker with omitted anchor is assigned but unanchored", () => {
	const { contract, expectedTaskAnchor } = bind();
	const r = delegate(delegateInput.parse({ contract, worker: "Codex" }));
	assert.equal(r.assignmentStatus, "assigned");
	assert.equal(r.anchorStatus, "not_provided");
	assert.equal(r.taskAnchor, expectedTaskAnchor);
	assert.throws(
		() =>
			delegate(
				delegateInput.parse({
					contract,
					worker: "Codex",
					expectedTaskAnchor: "0".repeat(64),
				}),
			),
		/Task contract does not match supplied anchor/,
	);
});
test("substituting original criterion, scope, goal, restrictions, revision or work ID rejected", () => {
	const b = bind();
	const changed = [
		{
			...b.contract,
			task: {
				...b.contract.task,
				acceptance: [{ id: "c1", check: "Unrelated" }],
			},
		},
		{
			...b.contract,
			task: { ...b.contract.task, scope: declared(["different"]) },
		},
		{ ...b.contract, task: { ...b.contract.task, constraints: [] } },
		{ ...b.contract, task: { ...b.contract.task, goal: "Unrelated" } },
		{ ...b.contract, objective: "Different objective" },
		{ ...b.contract, contractRevision: "0".repeat(64) },
		{ ...b.contract, workId: "other" },
	];
	for (const contract of changed)
		assert.throws(
			() => delegate(delegateInput.parse({ ...b, contract })),
			/anchor/,
		);
	assert.throws(
		() => audit(auditInput.parse({ ...b, contract: changed[0], reports: [] })),
		/anchor/,
	);
	assert.throws(
		() =>
			correct(
				correctInput.parse({
					...b,
					contract: changed[0],
					reports: [],
				}),
			),
		/anchor/,
	);
});
test("declared scope distinguishes an empty declaration from omitted lists", () => {
	const a = t("a");
	const b = t("b", [], declared(["x"]));
	assert.throws(
		() => p([{ ...a, scope: { kind: "declared", namespace: "shared" } }, b]),
		/read/,
	);
	assert.throws(
		() =>
			p([
				{ ...a, scope: { kind: "declared", namespace: "shared", read: [] } },
				b,
			]),
		/write/,
	);
	assert.equal(p([a, b]).parallelSafety, "declared_disjoint");
});

test("bounded diagnostics show a known conflict before review-only pairs", () => {
	const unknown = Array.from({ length: 9 }, (_, i) => ({
		...t(`unknown${i}`),
		scope: { kind: "unknown" },
	}));
	const r = p([
		...unknown,
		t("a", [], declared(["x"])),
		t("b", [], declared(["x"])),
	]);
	assert.equal(r.issueCount, 55);
	assert.equal(r.issues.length, 32);
	assert.deepEqual(r.issues[0], {
		taskIds: ["a", "b"],
		kind: "shared_resource",
		resources: ["x", "x"],
		access: "write/write",
	});
});

test("relative path checks apply before a plan can emit task anchors", () => {
	assert.throws(
		() => p([t("a", [], declared(["./~draft.md"]))]),
		/\.\/~draft\.md/,
	);
	assert.throws(() => p([t("a", [], declared(["./C:/src/x.ts"]))]), /\.\/C:\//);
	assert.throws(
		() => p([t("a", [], declared(["./ src/x.ts"]))]),
		/relative logical path/,
	);
	const task = t("a", [], declared(["./src//x.ts"]));
	const assignment = delegate(delegateInput.parse(bind(task)));
	assert.deepEqual(assignment.scope, declared(["src/x.ts"]));
	assert.equal(assignment.anchorStatus, "matched_supplied_anchor");
});

const b = bind();
const revisions = [{ criterionId: "c1", artifactRevision: "r2" }];
const reported = (overrides: Record<string, unknown> = {}) => ({
	criterionId: "c1",
	taskAnchor: b.expectedTaskAnchor,
	sourceId: "worker-a",
	sourceKind: "worker_report",
	status: "pass",
	reference: "test.log",
	artifactRevision: "r2",
	...overrides,
});
const observation = (overrides: Record<string, unknown> = {}) =>
	reported({
		sourceId: "host",
		sourceKind: "host_observation",
		status: "fail",
		...overrides,
	});
const a = (reports: unknown[], expectedRevisions: unknown[] = revisions) =>
	audit(auditInput.parse({ ...b, reports, expectedRevisions }));
const h = (overrides: Record<string, unknown> = {}) => ({
	criterionId: "c1",
	taskAnchor: b.expectedTaskAnchor,
	repairsExecuted: 0,
	current: {
		failureKey: "regression",
		strategyKey: "fix-1",
		evidenceReference: "test.log",
	},
	...overrides,
});
const r = (
	reports: unknown[],
	history: unknown[] = [],
	maxRepairs = 2,
	expectedRevisions: unknown[] = revisions,
) =>
	correct(
		correctInput.parse({
			...b,
			reports,
			history,
			maxRepairs,
			expectedRevisions,
		}),
	);
const previous = {
	failureKey: "regression",
	strategyKey: "fix-1",
	outcome: "no_progress",
};

test("missing evidence and missing revision never imply success", () => {
	assert.equal(a([]).assessments[0].state, "missing");
	assert.equal(
		a([reported({ reference: undefined })]).assessments[0].state,
		"unknown",
	);
	assert.equal(
		a([reported({ artifactRevision: undefined })]).assessments[0].state,
		"unknown",
	);
	assert.equal(a([reported()], []).assessments[0].state, "unknown");
	assert.equal(a([reported()], []).status, "needs_review");
});
test("a reference and matching declared revision remain a reported claim, never verified", () => {
	const x = a([reported({ reference: "synthetic/nonexistent.log" })]);
	assert.equal(x.status, "reported_pass");
	assert.equal(
		x.assessments[0].evidence[0].applicability,
		"matches_supplied_revision",
	);
	assert.match(x.note, /supplied claims/);
	assert.equal(r([reported()]).status, "no_repair_proposed");
	const unanchored = audit(
		auditInput.parse({
			contract: b.contract,
			reports: [reported()],
			expectedRevisions: revisions,
		}),
	);
	assert.equal(unanchored.anchorStatus, "not_provided");
	assert.equal(unanchored.status, "needs_review");
});
test("H3: unanchored audit with reported pass remains needs_review", () => {
	const x = audit(
		auditInput.parse({
			contract: b.contract,
			reports: [reported()],
			expectedRevisions: revisions,
		}),
	);
	assert.equal(x.anchorStatus, "not_provided");
	assert.equal(x.assessments[0].state, "reported_pass");
	assert.equal(
		x.assessments[0].evidence[0].applicability,
		"matches_supplied_revision",
	);
	assert.equal(x.status, "needs_review");
	const unanchored = correct(
		correctInput.parse({
			contract: b.contract,
			reports: [observation()],
			expectedRevisions: revisions,
			history: [h()],
		}),
	);
	assert.equal(unanchored.anchorStatus, "not_provided");
	assert.equal(unanchored.status, "needs_review");
	assert.deepEqual(unanchored.actions, []);
	assert.deepEqual(unanchored.recheckCriterionIds, []);
	assert.match(unanchored.note, /anchor/i);
});
test("stale task anchors and artifact revisions are retained", () => {
	const x = a([
		reported({ artifactRevision: "r1" }),
		reported({ taskAnchor: "0".repeat(64) }),
	]);
	assert.equal(x.assessments[0].state, "stale");
	assert.deepEqual(
		x.assessments[0].evidence.map((e) => e.applicability),
		["artifact_revision_mismatch", "task_anchor_mismatch"],
	);
	assert.equal(
		r([reported({ artifactRevision: "r1" })]).actions[0].reason,
		"stale",
	);
});
test("report for another task with same criterion ID cannot satisfy original task", () => {
	const aTask = t("a");
	const other = t("other");
	const p2 = p([aTask, other]);
	const first = p2.taskAnchors.find((x) => x.taskId === "a");
	const second = p2.taskAnchors.find((x) => x.taskId === "other");
	assert.ok(first && second);
	const x = audit(
		auditInput.parse({
			contract: {
				workId: "work",
				objective: "Ship",
				contractRevision: p2.contractRevision,
				task: aTask,
			},
			expectedTaskAnchor: first.anchor,
			expectedRevisions: revisions,
			reports: [reported({ taskAnchor: second.anchor })],
		}),
	);
	assert.equal(x.assessments[0].state, "stale");
});
test("same revision contradictory reports retained and routed to evidence review", () => {
	const reports = [reported(), observation()];
	const x = a(reports);
	assert.equal(x.assessments[0].state, "conflict");
	assert.equal(x.assessments[0].evidence.length, 2);
	assert.equal(x.status, "needs_review");
	assert.equal(r(reports, [h()]).actions[0].reason, "conflict");
	assert.equal(a(reports, []).assessments[0].state, "conflict");
});
test("stale contradictions do not invalidate current report; unresolved failure does", () => {
	const stale = a([reported(), observation({ artifactRevision: "r1" })]);
	assert.equal(stale.assessments[0].state, "reported_pass");
	assert.equal(stale.assessments[0].evidence.length, 2);
	const uncertain = a([
		reported(),
		observation({ artifactRevision: undefined }),
	]);
	assert.equal(uncertain.assessments[0].state, "unknown");
});
test("identical reports collapse without losing source provenance", () => {
	const x = a([
		reported(),
		reported(),
		reported({ sourceId: "worker-b" }),
		reported({ reference: "other.log" }),
	]);
	const e = x.assessments[0].evidence;
	assert.equal(e.length, 2);
	assert.deepEqual(e[0].sources, [
		{ sourceId: "worker-a", sourceKind: "worker_report" },
		{ sourceId: "worker-b", sourceKind: "worker_report" },
	]);
	assert.equal(e[1].reference, "other.log");
});
test("reported failure without backing is retained and needs verification", () => {
	const x = a([observation({ reference: undefined })]);
	assert.equal(x.assessments[0].state, "reported_fail");
	assert.equal(x.assessments[0].evidence[0].status, "fail");
	assert.equal(
		r([observation({ reference: undefined })], [h()]).actions[0].reason,
		"host_observation_required",
	);
	assert.equal(
		r([reported({ status: "fail" })], [h()]).actions[0].reason,
		"host_observation_required",
	);
});
test("repair requires original anchor and explicit host recovery context", () => {
	const reports = [observation()];
	assert.equal(r(reports).actions[0].reason, "reconcile_history");
	assert.equal(
		r(reports, [h({ taskAnchor: "0".repeat(64) })]).actions[0].reason,
		"reconcile_history",
	);
	assert.equal(
		r(reports, [h({ current: undefined })]).actions[0].reason,
		"missing_current_failure_or_strategy",
	);
	const x = correct(
		correctInput.parse({
			contract: b.contract,
			reports,
			expectedRevisions: revisions,
			history: [h()],
		}),
	);
	assert.equal(x.status, "needs_review");
	assert.deepEqual(x.actions, []);
});
test("first repair derives original check and does not spend budget on repeated calls", () => {
	const input = correctInput.parse({
		...b,
		reports: [observation()],
		expectedRevisions: revisions,
		history: [h()],
	});
	const x = correct(input);
	assert.equal(x.status, "proposed");
	assert.deepEqual(x.actions, [
		{
			criterionId: "c1",
			check: c.check,
			action: "repair_then_recheck",
			reason: "first_repair",
			reference: "test.log",
			repairNumber: 1,
			failureKey: "regression",
			strategyKey: "fix-1",
		},
	]);
	assert.deepEqual(x.recheckCriterionIds, ["c1"]);
	assert.deepEqual(correct(input), x);
});
test("repeated failure without progress escalates even if artifact revision changes", () => {
	const history = [h({ repairsExecuted: 1, previous })];
	assert.equal(
		r([observation()], history).actions[0].reason,
		"same_failure_no_progress",
	);
	const x = r([observation({ artifactRevision: "r3" })], history, 2, [
		{ criterionId: "c1", artifactRevision: "r3" },
	]);
	assert.equal(x.status, "replan_or_escalate");
	assert.equal(x.actions[0].reason, "same_failure_no_progress");
	assert.deepEqual(x.recheckCriterionIds, []);
});
test("a new reported strategy may use second repair, but budget is terminal", () => {
	const changed = {
		failureKey: "regression",
		strategyKey: "fix-2",
		evidenceReference: "test.log",
	};
	const history = [h({ repairsExecuted: 1, current: changed, previous })];
	assert.equal(r([observation()], history).actions[0].repairNumber, 2);
	assert.equal(
		r([observation()], history).actions[0].reason,
		"new_strategy_reported",
	);
	assert.equal(
		r([observation()], [h({ repairsExecuted: 2, current: changed, previous })])
			.actions[0].reason,
		"repair_budget_exhausted",
	);
	assert.equal(
		r([observation()], [], 0).actions[0].reason,
		"repair_budget_exhausted",
	);
});
test("H4: no progress with changed failure but same strategy escalates", () => {
	const x = r(
		[observation()],
		[
			h({
				repairsExecuted: 1,
				previous,
				current: {
					failureKey: "different-failure",
					strategyKey: "fix-1",
					evidenceReference: "test.log",
				},
			}),
		],
	);
	assert.equal(x.status, "replan_or_escalate");
	assert.equal(x.actions[0].action, "replan_or_escalate");
	assert.equal(x.actions[0].reason, "no_progress_same_strategy");
	assert.deepEqual(x.recheckCriterionIds, []);
});
test("H4: zero repair budget does not mask conflict or missing host evidence", () => {
	const conflict = r([reported(), observation()], [], 0);
	assert.equal(conflict.status, "needs_review");
	assert.equal(conflict.actions[0].action, "collect_or_verify_evidence");
	assert.equal(conflict.actions[0].reason, "conflict");
	const missingReference = r([observation({ reference: undefined })], [], 0);
	assert.equal(missingReference.status, "needs_review");
	assert.equal(
		missingReference.actions[0].action,
		"collect_or_verify_evidence",
	);
	assert.equal(missingReference.actions[0].reason, "host_observation_required");
	const workerOnly = r([reported({ status: "fail" })], [], 0);
	assert.equal(workerOnly.actions[0].action, "collect_or_verify_evidence");
	assert.equal(workerOnly.actions[0].reason, "host_observation_required");
	assert.equal(workerOnly.status, "needs_review");
	const noCurrentRef = r(
		[observation()],
		[h({ current: { failureKey: "regression", strategyKey: "fix-1" } })],
		0,
	);
	assert.equal(noCurrentRef.status, "replan_or_escalate");
	assert.equal(noCurrentRef.actions[0].reason, "repair_budget_exhausted");
});
test("prior outcome unknown does not allow another repair; reported progress may", () => {
	assert.equal(
		r([observation()], [h({ repairsExecuted: 1 })]).actions[0].reason,
		"prior_outcome_unknown",
	);
	assert.equal(
		r(
			[observation()],
			[
				h({
					repairsExecuted: 1,
					previous: { ...previous, outcome: "unknown" },
				}),
			],
		).actions[0].reason,
		"prior_outcome_unknown",
	);
	assert.equal(
		r(
			[observation()],
			[
				h({
					repairsExecuted: 1,
					previous: { ...previous, outcome: "progress" },
				}),
			],
		).actions[0].reason,
		"progress_reported",
	);
});
test("correction targets only affected criterion and independent evidence retains applicability", () => {
	const task = {
		...t("a"),
		acceptance: [c, { id: "c2", check: "Other test" }],
	};
	const bound = bind(task);
	const anchor = bound.expectedTaskAnchor;
	const reports = [
		observation({ taskAnchor: anchor }),
		reported({ criterionId: "c2", taskAnchor: anchor, artifactRevision: "q1" }),
	];
	const expectedRevisions = [
		...revisions,
		{ criterionId: "c2", artifactRevision: "q1" },
	];
	const x = correct(
		correctInput.parse({
			...bound,
			reports,
			expectedRevisions,
			history: [h({ taskAnchor: anchor })],
		}),
	);
	assert.deepEqual(x.recheckCriterionIds, ["c1"]);
	assert.equal(x.actions.length, 1);
	const next = audit(
		auditInput.parse({
			...bound,
			reports,
			expectedRevisions: [
				{ criterionId: "c1", artifactRevision: "r3" },
				expectedRevisions[1],
			],
		}),
	);
	assert.deepEqual(
		next.assessments.map((a) => a.state),
		["stale", "reported_pass"],
	);
});
test("unknown criterion, duplicate revision, duplicate history and impossible history rejected", () => {
	assert.throws(
		() => a([reported({ criterionId: "other" })]),
		/Unknown criterion/,
	);
	assert.throws(
		() => a([], [{ criterionId: "other", artifactRevision: "r2" }]),
		/Unknown criterion/,
	);
	assert.throws(() => a([], [...revisions, ...revisions]), /Duplicate/);
	assert.throws(() => r([observation()], [h(), h()]), /Duplicate/);
	assert.throws(
		() => r([observation()], [h({ criterionId: "other" })]),
		/Unknown criterion/,
	);
	assert.throws(() => r([observation()], [h({ previous })]), /zero executed/);
	assert.throws(() =>
		correctInput.parse({ ...b, reports: [], findings: [], attempt: 1 }),
	);
});

test("H01: repair requires an explicit failure evidence selection", () => {
	const reports = [
		observation({ reference: "test-a.log" }),
		observation({ reference: "test-b.log" }),
	];
	const history = [
		h({ current: { failureKey: "test-b", strategyKey: "fix-b" } }),
	];
	const result = r(reports, history);
	assert.equal(result.actions[0].action, "collect_or_verify_evidence");
});

test("H02: relevant inconclusive host observation prevents a worker-only pass", () => {
	const reports = [
		reported(),
		observation({ status: "unknown", reference: "host-check.log" }),
	];
	assert.equal(a(reports).assessments[0].state, "unknown");
	assert.equal(a(reports).status, "needs_review");
	assert.equal(r(reports).actions[0].action, "collect_or_verify_evidence");
});

test("H01: selected current host failure is independent of report order", () => {
	const reports = [
		observation({ reference: "test-a.log" }),
		observation({ reference: "test-b.log" }),
	];
	const history = [
		h({
			current: {
				failureKey: "test-b",
				strategyKey: "fix-b",
				evidenceReference: "test-b.log",
			},
		}),
	];
	for (const ordered of [reports, [...reports].reverse()]) {
		const result = r(ordered, history);
		assert.equal(result.status, "proposed");
		assert.equal(result.actions[0].action, "repair_then_recheck");
		assert.equal(result.actions[0].reference, "test-b.log");
		assert.equal(result.actions[0].failureKey, "test-b");
	}
});

test("H01: stale, worker-only and absent selected evidence cannot authorize repair", () => {
	const reports = [
		observation({ reference: "test-a.log" }),
		observation({ reference: "stale.log", artifactRevision: "r1" }),
		reported({ reference: "worker.log", status: "fail" }),
		observation({ reference: "foreign.log", taskAnchor: "0".repeat(64) }),
	];
	for (const evidenceReference of [
		"missing.log",
		"stale.log",
		"worker.log",
		"foreign.log",
	]) {
		const history = [
			h({
				current: {
					failureKey: "test-b",
					strategyKey: "fix-b",
					evidenceReference,
				},
			}),
		];
		const x = r(reports, history);
		assert.equal(x.status, "needs_review");
		assert.equal(x.actions[0].action, "collect_or_verify_evidence");
		assert.equal(x.actions[0].reason, "failure_reference_mismatch");
		assert.deepEqual(x.recheckCriterionIds, []);
	}
});

test("H01: even a single current failure needs a host-selected reference", () => {
	const x = r(
		[observation()],
		[h({ current: { failureKey: "regression", strategyKey: "fix-1" } })],
	);
	assert.equal(x.actions[0].reason, "failure_reference_required");
	assert.equal(x.actions[0].action, "collect_or_verify_evidence");
});

test("H02: host uncertainty of unknown revision remains pending, stale uncertainty does not", () => {
	const uncertain = observation({
		status: "unknown",
		artifactRevision: undefined,
	});
	assert.equal(a([reported(), uncertain]).assessments[0].state, "unknown");
	const stale = observation({ status: "unknown", artifactRevision: "r1" });
	assert.equal(a([reported(), stale]).status, "reported_pass");
	const other = observation({ status: "unknown", taskAnchor: "0".repeat(64) });
	assert.equal(a([reported(), other]).status, "reported_pass");
	assert.equal(r([reported(), stale]).status, "no_repair_proposed");
	assert.equal(
		a([reported(), reported({ status: "unknown", sourceId: "worker-b" })])
			.status,
		"reported_pass",
	);
});
