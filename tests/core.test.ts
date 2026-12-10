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
					findings: [{ criterionId: "c1", status: "unknown" }],
					attempt: 1,
				}),
			),
		/anchor/,
	);
});
const a = (reports: unknown[]) =>
	audit(auditInput.parse({ ...bind(), reports }));
test("R1 preserves report completeness semantics, not verified approval", () => {
	assert.equal(a([]).status, "evidence_missing");
	assert.equal(
		a([{ criterionId: "c1", status: "pass" }]).status,
		"evidence_missing",
	);
	assert.equal(
		a([
			{
				criterionId: "c1",
				status: "pass",
				reference: "synthetic/nonexistent.log",
			},
		]).status,
		"reported_pass",
	);
	assert.equal(
		a([{ criterionId: "c1", status: "fail", reference: "log" }]).findings[0]
			.status,
		"fail",
	);
	assert.equal(
		a([{ criterionId: "c1", status: "fail" }]).findings[0].status,
		"unknown",
	);
});
test("R1 rejects unknown or duplicate report IDs", () => {
	assert.throws(() => a([{ criterionId: "other", status: "pass" }]), /Unknown/);
	assert.throws(
		() =>
			a([
				{ criterionId: "c1", status: "pass" },
				{ criterionId: "c1", status: "fail" },
			]),
		/Duplicate/,
	);
});
test("correct derives check, rejects unknown criteria and retains bounded retry semantics", () => {
	const b = bind();
	const findings = [
		{ criterionId: "c1", status: "fail", reference: "test.log" },
	];
	const input = correctInput.parse({ ...b, findings, attempt: 1 });
	const first = correct(input);
	assert.equal(first.actions[0].check, c.check);
	assert.equal(first.actions[0].action, "repair_then_recheck");
	assert.deepEqual(first, correct(input));
	assert.equal(
		correct(correctInput.parse({ ...b, findings, attempt: 2 })).status,
		"replan_or_escalate",
	);
	assert.throws(
		() =>
			correct(
				correctInput.parse({
					...b,
					findings: [{ criterionId: "other", status: "unknown" }],
					attempt: 1,
				}),
			),
		/Unknown/,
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
