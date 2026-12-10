import { createHash } from "node:crypto";
import * as z from "zod/v4";

const id = z
	.string()
	.trim()
	.regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const text = z.string().trim().min(1).max(2000);
const list = z.array(text).max(16);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const criterion = z.object({ id, check: text }).strict();
const scope = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("unknown") }).strict(),
	z
		.object({
			kind: z.literal("declared"),
			namespace: id,
			read: list,
			write: list,
		})
		.strict(),
]);
export const task = z
	.object({
		id,
		goal: text,
		dependsOn: z.array(id).max(32).default([]),
		scope: scope.default({ kind: "unknown" }),
		constraints: list.default([]),
		acceptance: z.array(criterion).min(1).max(16),
	})
	.strict();
export const planInput = z
	.object({ workId: id, objective: text, tasks: z.array(task).min(1).max(32) })
	.strict();
export const fragment = z
	.object({ workId: id, objective: text, contractRevision: digest, task })
	.strict();
const fields = { contract: fragment, expectedTaskAnchor: digest.optional() };
export const delegateInput = z
	.object({ ...fields, worker: text.optional() })
	.strict();
const report = z
	.object({
		criterionId: id,
		status: z.enum(["pass", "fail", "unknown"]),
		reference: text.optional(),
	})
	.strict();
export const auditInput = z
	.object({ ...fields, reports: z.array(report).max(32) })
	.strict();
const finding = z
	.object({
		criterionId: id,
		status: z.enum(["fail", "unknown"]),
		reference: text.optional(),
	})
	.strict();
export const correctInput = z
	.object({
		...fields,
		findings: z.array(finding).min(1).max(32),
		attempt: z.number().int().min(1).max(10),
		maxAttempts: z.number().int().min(1).max(10).default(2),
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
function bind(input: Binding) {
	const f = input.contract;
	const anchor = taskAnchor(f);
	if (
		input.expectedTaskAnchor !== undefined &&
		anchor !== input.expectedTaskAnchor
	)
		throw new Error("Task contract does not match supplied anchor");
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
			"Return artifact references, checks actually run, results and blockers. Do not expand authorized scope. No worker was dispatched.",
	};
}
export function audit(input: z.infer<typeof auditInput>) {
	const binding = bind(input);
	const criteria = input.contract.task.acceptance;
	assertUnique(
		input.reports.map((r) => r.criterionId),
		"report criterion ID",
	);
	const ids = new Set(criteria.map((c) => c.id));
	for (const r of input.reports)
		if (!ids.has(r.criterionId))
			throw new Error(`Unknown criterion: ${r.criterionId}`);
	const reports = new Map(input.reports.map((r) => [r.criterionId, r]));
	const findings: z.infer<typeof finding>[] = [];
	for (const c of criteria) {
		const r = reports.get(c.id);
		if (r?.status === "pass" && r.reference) continue;
		findings.push({
			criterionId: c.id,
			status: r?.status === "fail" && r.reference ? "fail" : "unknown",
			...(r?.reference ? { reference: r.reference } : {}),
		});
	}
	const status = findings.some((f) => f.status === "fail")
		? "changes_required"
		: findings.length
			? "evidence_missing"
			: "reported_pass";
	return {
		...binding,
		status,
		findings,
		note: "Report completeness only. Host must inspect evidence and confirm the original anchor. No independent verification or approval.",
	};
}
export function correct(input: z.infer<typeof correctInput>) {
	const binding = bind(input);
	const criteria = new Map(
		input.contract.task.acceptance.map((c) => [c.id, c.check]),
	);
	assertUnique(
		input.findings.map((f) => f.criterionId),
		"finding criterion ID",
	);
	for (const f of input.findings)
		if (!criteria.has(f.criterionId))
			throw new Error(`Unknown criterion: ${f.criterionId}`);
	if (input.attempt >= input.maxAttempts)
		return {
			...binding,
			status: "replan_or_escalate",
			actions: [],
			note: "Retry limit reached; change strategy or report blocker.",
		};
	return {
		...binding,
		status: "proposed",
		nextAttempt: input.attempt + 1,
		actions: input.findings.map((f) => ({
			criterionId: f.criterionId,
			action:
				f.status === "fail" && f.reference
					? "repair_then_recheck"
					: "collect_or_verify_evidence",
			check: criteria.get(f.criterionId),
			reference: f.reference,
		})),
	};
}
