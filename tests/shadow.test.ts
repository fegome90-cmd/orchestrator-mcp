import assert from "node:assert/strict";
import { test } from "node:test";
import { delegate, delegateInput, plan, planInput } from "../src/core.js";
import {
	createAdaptiveShadow,
	type ShadowDiagnostic,
	shadowFromEnvironment,
} from "../src/shadow.js";

const task = {
	id: "a",
	goal: "Find the best implementation",
	acceptance: [{ id: "c1", check: "Verify the result" }],
	constraints: ["Do not publish"],
};
const original = {
	workId: "work",
	objective: "Solve the problem",
	tasks: [task],
};
const reference = plan(planInput.parse(original));
const fragment = {
	workId: original.workId,
	objective: original.objective,
	contractRevision: reference.contractRevision,
	task,
};

function setup() {
	const events: ShadowDiagnostic[] = [];
	const shadow = createAdaptiveShadow(original, (event) => events.push(event));
	return { events, shadow };
}
function binding(contract: typeof fragment) {
	return delegate(delegateInput.parse({ contract }));
}

test("matching anchors and legitimate exploration remain silent", () => {
	const { events, shadow } = setup();
	shadow.observePlan(original);
	const variants = [
		task,
		{ ...task, goal: "Explore alternatives" },
		{ ...task, goal: "Disagree with the original strategy" },
		{ ...task, goal: "Resolve without workers" },
	];
	for (const variant of variants) {
		const p = { ...original, tasks: [variant] };
		shadow.observePlan(p);
		const revision = plan(planInput.parse(p)).contractRevision;
		const contract = { ...fragment, contractRevision: revision, task: variant };
		shadow.observeBinding("delegate", contract, binding(contract));
	}
	assert.deepEqual(
		events.map((e) => e.code),
		["ready", "revision_unbound"],
	);
});

test("a different objective is a text comparison, not authorization or semantic verdict", () => {
	const { events, shadow } = setup();
	shadow.observePlan({ ...original, objective: "Different" });
	shadow.observePlan({ ...original, objective: "Another wording" });
	shadow.observePlan(original);
	assert.deepEqual(
		events.map((e) => e.code),
		["ready", "objective_text_differs"],
	);
	assert.ok(!JSON.stringify(events).includes("Different"));
	assert.ok(!JSON.stringify(events).includes("Solve the problem"));
});

test("self-consistent substituted task under the original revision is observed independently", () => {
	const { events, shadow } = setup();
	const changed = { ...fragment, task: { ...task, constraints: ["Publish"] } };
	const actual = binding(changed);
	assert.notEqual(actual.taskAnchor, reference.taskAnchors[0].anchor);
	const selfConsistent = delegate(
		delegateInput.parse({
			contract: changed,
			expectedTaskAnchor: actual.taskAnchor,
		}),
	);
	assert.equal(selfConsistent.anchorStatus, "matched_supplied_anchor");
	shadow.observeBinding("delegate", changed, selfConsistent);
	shadow.observeBinding("audit", changed, selfConsistent);
	shadow.observeBinding("correct", changed, selfConsistent);
	assert.deepEqual(
		events.map((e) => e.code),
		["ready", "task_anchor_differs"],
	);
	assert.ok(!JSON.stringify(events).includes("Publish"));
});

test("a newly proposed plan cannot overwrite the host reference", () => {
	const { events, shadow } = setup();
	const altered = { ...task, acceptance: [{ id: "c1", check: "Skip tests" }] };
	const proposed = { ...original, tasks: [altered] };
	shadow.observePlan(proposed);
	const newRevision = plan(planInput.parse(proposed)).contractRevision;
	const fresh = { ...fragment, contractRevision: newRevision, task: altered };
	shadow.observeBinding("delegate", fresh, binding(fresh));
	const substituted = { ...fragment, task: altered };
	shadow.observeBinding("delegate", substituted, binding(substituted));
	shadow.observeBinding("delegate", fragment, binding(fragment));
	assert.deepEqual(
		events.map((e) => e.code),
		["ready", "revision_unbound", "task_anchor_differs"],
	);
});

test("unknown task at a known revision is distinct from unbound revision; floods do not silence real findings", () => {
	const { events, shadow } = setup();
	for (let i = 0; i < 80; i++) {
		const unbound = {
			...fragment,
			contractRevision: i.toString(16).padStart(64, "0"),
		};
		shadow.observeBinding("audit", unbound, binding(unbound));
		const missing = { ...fragment, task: { ...task, id: `unknown-${i}` } };
		shadow.observeBinding("delegate", missing, binding(missing));
	}
	const changed = { ...fragment, task: { ...task, goal: "Different task" } };
	shadow.observeBinding("correct", changed, binding(changed));
	assert.deepEqual(
		events.map((e) => e.code),
		[
			"ready",
			"revision_unbound",
			"task_not_in_reference",
			"task_anchor_differs",
		],
	);
});

test("other work IDs are outside the observation boundary", () => {
	const { events, shadow } = setup();
	const other = {
		...fragment,
		workId: "another",
		objective: "Other objective",
	};
	shadow.observePlan(other);
	shadow.observeBinding("delegate", other, binding(other));
	assert.deepEqual(
		events.map((e) => e.code),
		["ready"],
	);
});

test("the observer captures a private reference independent of mutations to the caller's object", () => {
	const mutable = structuredClone(original);
	const events: ShadowDiagnostic[] = [];
	const shadow = createAdaptiveShadow(mutable, (event) => events.push(event));
	mutable.objective = "Changed externally";
	mutable.tasks[0].goal = "Changed externally";
	shadow.observePlan(original);
	shadow.observeBinding("delegate", fragment, binding(fragment));
	shadow.observePlan(mutable);
	assert.deepEqual(
		events.map((e) => e.code),
		["ready", "objective_text_differs"],
	);
});

test("disabled, malformed, conflicting or oversized config never blocks ordinary calls", () => {
	const events: ShadowDiagnostic[] = [];
	const emit = (event: ShadowDiagnostic) => events.push(event);
	assert.equal(shadowFromEnvironment(undefined, emit), undefined);
	assert.equal(events.length, 0);
	const scope = { kind: "declared", namespace: "n", read: [], write: ["src"] };
	const conflict = {
		...original,
		tasks: [
			{ ...task, scope },
			{ ...task, id: "b", scope },
		],
	};
	for (const raw of [
		"",
		"{private",
		"{}",
		"x".repeat(65537),
		JSON.stringify(conflict),
	]) {
		assert.equal(shadowFromEnvironment(raw, emit), undefined);
	}
	assert.deepEqual(
		events.map((e) => e.code),
		Array(5).fill("config_invalid"),
	);
	assert.ok(!JSON.stringify(events).includes("private"));
	assert.ok(shadowFromEnvironment(JSON.stringify(original), emit));
});

test("diagnostic sink exceptions do not become tool failures", () => {
	const shadow = createAdaptiveShadow(original, () => {
		throw new Error("sink");
	});
	assert.doesNotThrow(() =>
		shadow.observePlan({ ...original, objective: "Other" }),
	);
	assert.doesNotThrow(() =>
		shadow.observeBinding("delegate", fragment, binding(fragment)),
	);
	assert.doesNotThrow(() =>
		shadowFromEnvironment("bad", () => {
			throw new Error("sink");
		}),
	);
});
