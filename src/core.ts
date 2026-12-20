import { createHash } from "node:crypto";
import * as z from "zod/v4";

const id = z
	.string()
	.trim()
	.regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const text = z.string().trim().min(1).max(2000);
const list = z.array(text).max(16);
export const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const criterion = z.object({ id, check: text }).strict();
const scope = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("unknown") }).strict(),
	z
		.object({
			kind: z.literal("declared"),
			namespace: id.describe(
				"Logical namespace for comparing declared paths, not an isolation boundary.",
			),
			read: list.describe("Relative logical paths the task may read."),
			write: list.describe("Relative logical paths the task may write."),
		})
		.strict(),
]);
export const task = z
	.object({
		id,
		goal: text,
		dependsOn: z
			.array(id)
			.max(32)
			.default([])
			.describe("IDs of tasks in this plan that must finish before this task."),
		scope: scope
			.default({ kind: "unknown" })
			.describe(
				"Declared read/write scope, or unknown. A declaration does not prove isolation.",
			),
		constraints: list
			.default([])
			.describe(
				"Limits the host expects the worker to respect. Input order and duplicates are preserved after input trimming and affect contractRevision and task anchors.",
			),
		acceptance: z
			.array(criterion)
			.min(1)
			.max(16)
			.describe(
				"Checks used to judge this task; reuse their IDs when reporting evidence.",
			),
	})
	.strict();
export const planInput = z
	.object({
		workId: id.describe("Host-assigned ID for this unit of work."),
		objective: text.describe("Overall objective shared by all tasks."),
		tasks: z
			.array(task)
			.min(1)
			.max(32)
			.describe(
				"Task contracts with unique IDs; retain these inputs and the returned revision and anchors in the host.",
			),
	})
	.strict();
export const fragment = z
	.object({
		workId: id,
		objective: text,
		contractRevision: digest.describe(
			"64-character lowercase hex contract revision returned by plan, not an artifact revision.",
		),
		task,
	})
	.strict();
const fields = {
	contract: fragment.describe(
		"Original work ID, objective, plan revision and task contract retained by the host.",
	),
	expectedTaskAnchor: digest
		.optional()
		.describe(
			"Original task anchor returned by plan and retained by the host. Optional input; without it audit returns needs_review and correct returns no actions. A mismatch is an error.",
		),
};
export const delegateInput = z
	.object({
		...fields,
		worker: text
			.optional()
			.describe(
				"Label for a worker already chosen by the host; does not select a worker or model or dispatch anything.",
			),
	})
	.strict();
const revision = z.string().trim().min(1).max(256);
const report = z
	.object({
		criterionId: id.describe(
			"ID of the original acceptance criterion this report addresses.",
		),
		taskAnchor: digest.describe(
			"Task anchor recorded by the report source. Preserve it as reported, even when it differs from expectedTaskAnchor.",
		),
		sourceId: id.describe("Identifier of the source making this claim."),
		sourceKind: z
			.enum(["worker_report", "host_observation"])
			.describe(
				"Whether the claim came from a worker or the host. Only a host_observation can supply a failure eligible for repair.",
			),
		status: z.enum(["pass", "fail", "unknown"]),
		reference: text
			.optional()
			.describe(
				"Reference to the evidence. Needed for a current pass to support reported_pass and for a current host failure to be eligible for repair.",
			),
		artifactRevision: revision
			.optional()
			.describe(
				"Opaque identifier of the artifact revision tested. Match it to the expected artifact revision for this criterion, not to the plan digest.",
			),
	})
	.strict();
const expectedRevision = z
	.object({
		criterionId: id.describe(
			"ID of the original acceptance criterion being checked.",
		),
		artifactRevision: revision.describe(
			"Opaque identifier of the current artifact revision the host expects this criterion to be checked against.",
		),
	})
	.strict();
const auditFields = {
	...fields,
	reports: z
		.array(report)
		.max(32)
		.describe(
			"Evidence claims to reconcile, including any stale, conflicting or inconclusive claims.",
		),
	expectedRevisions: z
		.array(expectedRevision)
		.max(16)
		.default([])
		.describe(
			"Expected artifact revisions from the host, at most one per criterion. Without a matching revision the evidence does not count as current.",
		),
};
export const auditInput = z.object(auditFields).strict();
const strategy = z.object({ failureKey: id, strategyKey: id }).strict();
const recovery = z
	.object({
		criterionId: id.describe(
			"ID of the original acceptance criterion tracked by this history entry.",
		),
		taskAnchor: digest.describe(
			"Original task anchor this history belongs to.",
		),
		repairsExecuted: z
			.number()
			.int()
			.min(0)
			.max(10)
			.describe(
				"Number of repairs already executed for this criterion and task anchor, not the number proposed.",
			),
		current: strategy
			.extend({
				evidenceReference: text
					.optional()
					.describe(
						"Must match the reference on a current host_observation failure for this criterion to propose a repair.",
					),
			})
			.strict()
			.optional()
			.describe(
				"Current failure and proposed strategy, with the selected host evidence reference.",
			),
		previous: strategy
			.extend({ outcome: z.enum(["progress", "no_progress", "unknown"]) })
			.strict()
			.optional()
			.describe(
				"Failure, strategy and outcome of the last executed repair, if any.",
			),
	})
	.strict();
export const correctInput = z
	.object({
		...auditFields,
		history: z
			.array(recovery)
			.max(16)
			.default([])
			.describe(
				"Host-supplied repair history: one entry per criterion, bound to the original task anchor.",
			),
		maxRepairs: z
			.number()
			.int()
			.min(0)
			.max(10)
			.default(2)
			.describe(
				"Per-criterion repair limit. Set 0 to propose escalation once a current host failure with a reference is eligible, before asking for history.",
			),
	})
	.strict();

type Task = z.infer<typeof task>;
type Fragment = z.infer<typeof fragment>;
type Binding = { contract: Fragment; expectedTaskAnchor?: string };
type ScopeIssue = {
	taskIds: [string, string];
	kind: "unknown_scope" | "shared_resource" | "cross_namespace_overlap";
	resources?: [string, string];
	access?: string;
};
const issueLimit = 32;
const byId = <T extends { id: string }>(a: T, b: T) =>
	a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const hash = (value: unknown) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");

function assertUnique(ids: string[], label: string) {
	if (new Set(ids).size !== ids.length) throw new Error(`Duplicate ${label}`);
}
function resourceId(raw: string) {
	const path = raw.replace(/\\/g, "/");
	const parts = path.split("/").filter((part) => part !== "" && part !== ".");
	const canonical = parts.join("/");
	if (
		path.startsWith("/") ||
		canonical.trim() !== canonical ||
		canonical.startsWith("~") ||
		/^[A-Za-z]:/.test(canonical) ||
		canonical.includes("\0") ||
		/[*?[\]]/.test(canonical)
	)
		throw new Error(`Resource must be a relative logical path: ${raw}`);
	if (!parts.length || parts.includes(".."))
		throw new Error(`Ambiguous resource: ${raw}`);
	return canonical;
}
const normalizeResources = (items: string[]) =>
	[...new Set(items.map(resourceId))].sort();
function normalizeTask(t: Task): Task {
	assertUnique(t.dependsOn, `dependency in ${t.id}`);
	assertUnique(
		t.acceptance.map((c) => c.id),
		`criterion in ${t.id}`,
	);
	if (t.dependsOn.includes(t.id)) throw new Error(`Dependency cycle: ${t.id}`);
	const normalizedScope =
		t.scope.kind === "unknown"
			? { kind: "unknown" as const }
			: {
					kind: "declared" as const,
					namespace: t.scope.namespace,
					read: normalizeResources(t.scope.read),
					write: normalizeResources(t.scope.write),
				};
	return {
		id: t.id,
		goal: t.goal,
		dependsOn: [...t.dependsOn].sort(),
		scope: normalizedScope,
		constraints: [...t.constraints],
		acceptance: [...t.acceptance]
			.sort(byId)
			.map((c) => ({ id: c.id, check: c.check })),
	};
}
function taskAnchor(f: Fragment) {
	return hash({
		kind: "orchestrator-task-v1",
		workId: f.workId,
		objective: f.objective,
		contractRevision: f.contractRevision,
		task: normalizeTask(f.task),
	});
}
export class TaskAnchorMismatchError extends Error {
	constructor() {
		super("Task contract does not match supplied anchor");
		this.name = "TaskAnchorMismatchError";
	}
}
function bind(input: Binding) {
	const f = input.contract;
	const anchor = taskAnchor(f);
	if (
		input.expectedTaskAnchor !== undefined &&
		anchor !== input.expectedTaskAnchor
	)
		throw new TaskAnchorMismatchError();
	return {
		workId: f.workId,
		taskId: f.task.id,
		contractRevision: f.contractRevision,
		taskAnchor: anchor,
		anchorStatus:
			input.expectedTaskAnchor === undefined
				? ("not_provided" as const)
				: ("matched_supplied_anchor" as const),
	};
}
function overlaps(a: string, b: string) {
	return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}
export function plan(input: z.infer<typeof planInput>) {
	const tasks = input.tasks.map(normalizeTask);
	assertUnique(
		tasks.map((t) => t.id),
		"task ID",
	);
	const ids = new Set(tasks.map((t) => t.id));
	for (const t of tasks)
		for (const d of t.dependsOn)
			if (!ids.has(d)) throw new Error(`Unknown dependency: ${d}`);
	const pending = [...tasks];
	const done = new Set<string>();
	const waves: string[][] = [];
	const ancestors = new Map<string, Set<string>>();
	while (pending.length) {
		const ready = pending.filter((t) => t.dependsOn.every((d) => done.has(d)));
		if (!ready.length)
			throw new Error(
				`Dependency cycle blocks tasks: ${pending.map((t) => t.id).join(", ")}`,
			);
		waves.push(ready.map((t) => t.id));
		for (const t of ready) {
			const a = new Set(t.dependsOn);
			for (const d of t.dependsOn)
				for (const parent of ancestors.get(d) ?? []) a.add(parent);
			ancestors.set(t.id, a);
			done.add(t.id);
			pending.splice(pending.indexOf(t), 1);
		}
	}
	const conflicts: ScopeIssue[] = [];
	const review: ScopeIssue[] = [];
	let issueCount = 0;
	function issue(value: ScopeIssue) {
		issueCount++;
		const bucket = value.kind === "shared_resource" ? conflicts : review;
		if (bucket.length < issueLimit) bucket.push(value);
	}
	for (const [i, a] of tasks.entries())
		for (const b of tasks.slice(i + 1)) {
			if (ancestors.get(a.id)?.has(b.id) || ancestors.get(b.id)?.has(a.id))
				continue;
			const taskIds: [string, string] = [a.id, b.id];
			if (a.scope.kind === "unknown" || b.scope.kind === "unknown") {
				issue({ taskIds, kind: "unknown_scope" });
				continue;
			}
			const left = a.scope;
			const right = b.scope;
			const pairs = [
				["write/write", left.write, right.write],
				["write/read", left.write, right.read],
				["read/write", left.read, right.write],
			] as const;
			pair: for (const [access, l, r] of pairs) {
				for (const x of l) {
					const y = r.find((v) => overlaps(x, v));
					if (y === undefined) continue;
					issue({
						taskIds,
						kind:
							left.namespace === right.namespace
								? "shared_resource"
								: "cross_namespace_overlap",
						resources: [x, y],
						access,
					});
					break pair;
				}
			}
		}
	const issues = [...conflicts, ...review].slice(0, issueLimit);
	const hasConflict = conflicts.length > 0;
	const parallelSafety = hasConflict
		? "conflict"
		: issueCount
			? "needs_review"
			: "declared_disjoint";
	const contractRevision = hash({
		kind: "orchestrator-plan-v1",
		workId: input.workId,
		objective: input.objective,
		tasks: [...tasks].sort(byId),
	});
	return {
		valid: !hasConflict,
		workId: input.workId,
		contractRevision,
		waves,
		parallelSafety,
		issues,
		issueCount,
		taskAnchors: tasks.map((task) => ({
			taskId: task.id,
			anchor: taskAnchor({
				workId: input.workId,
				objective: input.objective,
				contractRevision,
				task,
			}),
		})),
		note: "Waves express precedence, not runtime safety. Confirmed conflicts are listed first; issues may be truncated. Logical paths and namespaces are declarations; aliases, isolation and merge safety require host review. Anchors bind content, not authorization.",
	};
}
export function delegate(input: z.infer<typeof delegateInput>) {
	const binding = bind(input);
	const t = normalizeTask(input.contract.task);
	return {
		...binding,
		assignmentStatus: input.worker ? "assigned" : "unassigned",
		worker: input.worker,
		objective: input.contract.objective,
		goal: t.goal,
		dependsOn: t.dependsOn,
		scope: t.scope,
		constraints: t.constraints,
		acceptance: t.acceptance,
		doneMarker: "[done]",
		reportFields: ["artifacts", "checks_run", "results", "blockers"],
		report:
			"Return artifact references, checks actually run, results and blockers with original task anchor, criterion IDs and tested revisions. Do not expand authorized scope. No worker was dispatched.",
	};
}
type Report = z.infer<typeof report>;
type Source = Pick<Report, "sourceId" | "sourceKind">;
type Applicability =
	| "matches_supplied_revision"
	| "revision_unknown"
	| "task_anchor_mismatch"
	| "artifact_revision_mismatch";
type Evidence = Omit<Report, "criterionId" | "sourceId" | "sourceKind"> & {
	applicability: Applicability;
	sources: Source[];
};
type AssessmentState =
	| "missing"
	| "stale"
	| "conflict"
	| "reported_fail"
	| "reported_pass"
	| "unknown";

function isStale(e: Evidence) {
	return (
		e.applicability === "task_anchor_mismatch" ||
		e.applicability === "artifact_revision_mismatch"
	);
}
function collectEvidence(
	reports: Report[],
	taskAnchor: string,
	expected?: string,
): Evidence[] {
	const groups = new Map<string, Evidence>();
	for (const r of reports) {
		const key = JSON.stringify([
			r.taskAnchor,
			r.artifactRevision,
			r.status,
			r.reference,
		]);
		const source = { sourceId: r.sourceId, sourceKind: r.sourceKind };
		const group = groups.get(key);
		if (group) {
			if (
				!group.sources.some(
					(s) =>
						s.sourceId === source.sourceId &&
						s.sourceKind === source.sourceKind,
				)
			)
				group.sources.push(source);
			continue;
		}
		const applicability: Applicability =
			r.taskAnchor !== taskAnchor
				? "task_anchor_mismatch"
				: expected === undefined || r.artifactRevision === undefined
					? "revision_unknown"
					: r.artifactRevision === expected
						? "matches_supplied_revision"
						: "artifact_revision_mismatch";
		groups.set(key, {
			taskAnchor: r.taskAnchor,
			artifactRevision: r.artifactRevision,
			status: r.status,
			reference: r.reference,
			applicability,
			sources: [source],
		});
	}
	return [...groups.values()];
}
function assess(evidence: Evidence[]): AssessmentState {
	if (!evidence.length) return "missing";
	const relevant = evidence.filter((e) => !isStale(e));
	if (!relevant.length) return "stale";
	const current = relevant.filter(
		(e) => e.applicability === "matches_supplied_revision",
	);
	const conflict = relevant.some(
		(p) =>
			p.status === "pass" &&
			p.artifactRevision !== undefined &&
			relevant.some(
				(f) => f.status === "fail" && f.artifactRevision === p.artifactRevision,
			),
	);
	if (conflict) return "conflict";
	if (current.some((e) => e.status === "fail")) return "reported_fail";
	if (relevant.some((e) => e.status === "fail")) return "unknown";
	if (
		relevant.some(
			(e) =>
				e.status === "unknown" &&
				e.sources.some((source) => source.sourceKind === "host_observation"),
		)
	)
		return "unknown";
	if (current.some((e) => e.status === "pass" && e.reference !== undefined))
		return "reported_pass";
	return "unknown";
}
function ensureCriteria(
	criteria: { id: string }[],
	ids: string[],
	label: string,
	unique: boolean,
) {
	if (unique) assertUnique(ids, label);
	const known = new Set(criteria.map((c) => c.id));
	for (const key of ids)
		if (!known.has(key))
			throw new Error(`Unknown criterion in ${label}: ${key}`);
}
export function audit(input: z.infer<typeof auditInput>) {
	const binding = bind(input);
	const criteria = input.contract.task.acceptance;
	ensureCriteria(
		criteria,
		input.reports.map((r) => r.criterionId),
		"reports",
		false,
	);
	ensureCriteria(
		criteria,
		input.expectedRevisions.map((r) => r.criterionId),
		"expected revisions",
		true,
	);
	const expected = new Map(
		input.expectedRevisions.map((r) => [r.criterionId, r.artifactRevision]),
	);
	const assessments = criteria.map((c) => {
		const expectedArtifactRevision = expected.get(c.id);
		const evidence = collectEvidence(
			input.reports.filter((r) => r.criterionId === c.id),
			binding.taskAnchor,
			expectedArtifactRevision,
		);
		return {
			criterionId: c.id,
			state: assess(evidence),
			expectedArtifactRevision,
			evidence,
		};
	});
	const status =
		binding.anchorStatus !== "matched_supplied_anchor"
			? "needs_review"
			: assessments.some((a) => a.state === "reported_fail")
				? "reported_fail"
				: assessments.every((a) => a.state === "reported_pass")
					? "reported_pass"
					: "needs_review";
	return {
		...binding,
		status,
		assessments,
		note: "All results and provenance are supplied claims. A matching anchor or revision is not proof of authorization, execution or truth. Host must inspect evidence before accepting work.",
	};
}

type Assessment = ReturnType<typeof audit>["assessments"][number];
type Recovery = z.infer<typeof recovery>;
type Action = {
	criterionId: string;
	check: string;
	action:
		| "collect_or_verify_evidence"
		| "repair_then_recheck"
		| "replan_or_escalate";
	reason: string;
	reference?: string;
	repairNumber?: number;
	failureKey?: string;
	strategyKey?: string;
};
function nextAction(
	a: Assessment,
	check: string,
	h: Recovery | undefined,
	anchor: string,
	maxRepairs: number,
): Action {
	const common = { criterionId: a.criterionId, check };
	const collect = (reason: string): Action => ({
		...common,
		action: "collect_or_verify_evidence",
		reason,
	});
	const escalate = (reason: string): Action => ({
		...common,
		action: "replan_or_escalate",
		reason,
	});
	if (a.state !== "reported_fail") return collect(a.state);
	const observed = a.evidence.filter(
		(e) =>
			e.applicability === "matches_supplied_revision" &&
			e.status === "fail" &&
			e.reference !== undefined &&
			e.sources.some((s) => s.sourceKind === "host_observation"),
	);
	if (!observed.length) return collect("host_observation_required");
	if (maxRepairs === 0) return escalate("repair_budget_exhausted");
	if (!h || h.taskAnchor !== anchor) return collect("reconcile_history");
	if (h.repairsExecuted >= maxRepairs)
		return escalate("repair_budget_exhausted");
	if (!h.current) return collect("missing_current_failure_or_strategy");
	const reference = h.current.evidenceReference;
	if (reference === undefined) return collect("failure_reference_required");
	if (!observed.some((e) => e.reference === reference))
		return collect("failure_reference_mismatch");
	if (h.repairsExecuted > 0) {
		if (!h.previous || h.previous.outcome === "unknown")
			return collect("prior_outcome_unknown");
		if (
			h.previous.outcome === "no_progress" &&
			h.previous.strategyKey === h.current.strategyKey
		)
			return escalate(
				h.previous.failureKey === h.current.failureKey
					? "same_failure_no_progress"
					: "no_progress_same_strategy",
			);
	}
	return {
		...common,
		action: "repair_then_recheck",
		reason:
			h.repairsExecuted === 0
				? "first_repair"
				: h.previous?.outcome === "no_progress"
					? "new_strategy_reported"
					: "progress_reported",
		reference,
		repairNumber: h.repairsExecuted + 1,
		failureKey: h.current.failureKey,
		strategyKey: h.current.strategyKey,
	};
}
export function correct(input: z.infer<typeof correctInput>) {
	const {
		assessments,
		status: auditStatus,
		workId,
		taskId,
		contractRevision,
		taskAnchor,
		anchorStatus,
	} = audit(input);
	const binding = {
		workId,
		taskId,
		contractRevision,
		taskAnchor,
		anchorStatus,
	};
	const criteria = input.contract.task.acceptance;
	ensureCriteria(
		criteria,
		input.history.map((h) => h.criterionId),
		"recovery history",
		true,
	);
	for (const h of input.history)
		if (h.repairsExecuted === 0 && h.previous !== undefined)
			throw new Error("Prior repair supplied with zero executed repairs");
	const history = new Map(input.history.map((h) => [h.criterionId, h]));
	const checks = new Map(criteria.map((c) => [c.id, c.check]));
	const actions: Action[] = [];
	if (binding.anchorStatus === "matched_supplied_anchor") {
		for (const a of assessments) {
			if (a.state === "reported_pass") continue;
			const check = checks.get(a.criterionId);
			if (check === undefined)
				throw new Error("Assessment criterion not in contract");
			actions.push(
				nextAction(
					a,
					check,
					history.get(a.criterionId),
					binding.taskAnchor,
					input.maxRepairs,
				),
			);
		}
	}
	const status =
		binding.anchorStatus !== "matched_supplied_anchor"
			? "needs_review"
			: actions.some((a) => a.action === "replan_or_escalate")
				? "replan_or_escalate"
				: actions.some((a) => a.action === "repair_then_recheck")
					? "proposed"
					: actions.length
						? "needs_review"
						: "no_repair_proposed";
	return {
		...binding,
		auditStatus,
		status,
		actions,
		recheckCriterionIds: actions
			.filter((a) => a.action === "repair_then_recheck")
			.map((a) => a.criterionId),
		note:
			binding.anchorStatus !== "matched_supplied_anchor"
				? "Confirm the original host-retained task anchor before proposing a repair."
				: "Recommendations only. Host validates supplied observations, strategy changes and history, enforces per-criterion repair budget, and rechecks affected dependencies. A changed artifact revision alone is not progress. Unchanged evidence is reusable only while applicable.",
	};
}
