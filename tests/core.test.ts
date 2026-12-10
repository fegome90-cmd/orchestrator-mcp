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
const t = (id: string, dependsOn: string[] = []) => ({
	id,
	goal: `Implement ${id}`,
	dependsOn,
	acceptance: [c],
});
const p = (tasks: ReturnType<typeof t>[]) =>
	plan(planInput.parse({ objective: "Ship", tasks }));
test("parallel and sequential dependency waves", () =>
	assert.deepEqual(p([t("a"), t("b"), t("c", ["a", "b"])]).waves, [
		["a", "b"],
		["c"],
	]));
test("reject duplicate task IDs", () =>
	assert.throws(() => p([t("a"), t("a")]), /Duplicate/));
test("reject unknown dependency", () =>
	assert.throws(() => p([t("a", ["b"])]), /Unknown/));
test("reject cycles including self-dependency", () => {
	assert.throws(() => p([t("a", ["b"]), t("b", ["a"])]), /cycle/);
	assert.throws(() => p([t("a", ["a"])]), /cycle/);
});
test("reject empty acceptance criteria", () =>
	assert.throws(() =>
		planInput.parse({
			objective: "Ship",
			tasks: [{ ...t("a"), acceptance: [] }],
		}),
	));
test("delegate preserves assignment and constraints", () => {
	const r = delegate(
		delegateInput.parse({
			task: t("a", ["b"]),
			worker: "Codex",
			constraints: ["No commit"],
		}),
	);
	assert.equal(r.worker, "Codex");
	assert.deepEqual(r.dependsOn, ["b"]);
	assert.deepEqual(r.acceptance, [c]);
	assert.deepEqual(r.constraints, ["No commit"]);
});
const a = (reports: unknown[]) =>
	audit(auditInput.parse({ criteria: [c], reports }));
test("missing and unsupported success claims are unknown", () => {
	assert.equal(a([]).status, "evidence_missing");
	assert.equal(
		a([{ criterionId: "c1", status: "pass" }]).status,
		"evidence_missing",
	);
});
test("supported report is reported pass, not verification", () => {
	assert.equal(
		a([{ criterionId: "c1", status: "pass", reference: "test.log" }]).status,
		"reported_pass",
	);
});
test("reported failure produces a finding", () => {
	const r = a([{ criterionId: "c1", status: "fail", reference: "test.log" }]);
	assert.equal(r.status, "changes_required");
	assert.equal(r.findings[0].status, "fail");
});
test("reject unknown and duplicate report IDs", () => {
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
test("correction distinguishes repair and evidence; stops at retry limit", () => {
	const findings = [
		{
			criterionId: "c1",
			check: "Check",
			status: "fail",
			reference: "test.log",
		},
		{ criterionId: "c2", check: "Check 2", status: "unknown" },
	];
	const first = correct(correctInput.parse({ findings, attempt: 1 }));
	assert.deepEqual(
		first.actions.map((x) => x.action),
		["repair_then_recheck", "collect_or_verify_evidence"],
	);
	assert.equal(
		correct(correctInput.parse({ findings, attempt: 2 })).status,
		"replan_or_escalate",
	);
});
const scoped = (id: string, scope: string[], dependsOn: string[] = []) => ({
	...t(id, dependsOn),
	scope,
});
test("plan rejects scope overlap within a parallel wave", () => {
	assert.throws(
		() => p([scoped("a", ["src/x.ts"]), scoped("b", ["src/x.ts"])]),
		/Scope overlap.*a and b/,
	);
});
test("plan detects overlap after scope normalization", () => {
	assert.throws(
		() => p([scoped("a", ["  src//x.ts/  "]), scoped("b", ["src\\x.ts"])]),
		/Scope overlap.*a and b/,
	);
});
test("plan allows disjoint scope in parallel and shared scope when dependent", () => {
	assert.deepEqual(
		p([scoped("a", ["src/a.ts"]), scoped("b", ["src/b.ts"])]).waves,
		[["a", "b"]],
	);
	assert.deepEqual(
		p([scoped("a", ["src/x.ts"]), scoped("b", ["src/x.ts"], ["a"])]).waves,
		[["a"], ["b"]],
	);
});
test("plan does not flag repeated normalized scope within one task", () => {
	assert.deepEqual(p([scoped("a", ["src/x.ts", "src//x.ts"])]).waves, [["a"]]);
});
test("delegate declares done marker and report fields", () => {
	const r = delegate(delegateInput.parse({ task: t("a") }));
	assert.equal(r.doneMarker, "[done]");
	assert.deepEqual(r.reportFields, [
		"artifacts",
		"checks_run",
		"results",
		"blockers",
	]);
});
