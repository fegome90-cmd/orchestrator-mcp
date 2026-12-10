import * as z from "zod/v4";

const id = z
	.string()
	.trim()
	.regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const text = z.string().trim().min(1).max(2000);
const list = z.array(text).max(16);
export const criterion = z.object({ id, check: text }).strict();
export const task = z
	.object({
		id,
		goal: text,
		dependsOn: z.array(id).max(32).default([]),
		scope: list.default([]),
		acceptance: z.array(criterion).min(1).max(16),
	})
	.strict();
export const planInput = z
	.object({
		objective: text,
		tasks: z.array(task).min(1).max(32),
	})
	.strict();
export const delegateInput = z
	.object({
		task,
		worker: text.optional(),
		constraints: list.default([]),
	})
	.strict();
const report = z
	.object({
		criterionId: id,
		status: z.enum(["pass", "fail", "unknown"]),
		reference: text.optional(),
	})
	.strict();
export const auditInput = z
	.object({
		criteria: z.array(criterion).min(1).max(32),
		reports: z.array(report).max(32),
	})
	.strict();
const finding = z
	.object({
		criterionId: id,
		check: text,
		status: z.enum(["fail", "unknown"]),
		reference: text.optional(),
	})
	.strict();
export const correctInput = z
	.object({
		findings: z.array(finding).min(1).max(32),
		attempt: z.number().int().min(1).max(10),
		maxAttempts: z.number().int().min(1).max(10).default(2),
	})
	.strict();

function assertUnique(ids: string[], label: string) {
	if (new Set(ids).size !== ids.length) throw new Error(`Duplicate ${label}`);
}

function normScope(s: string) {
	return s
		.trim()
		.replace(/\\/g, "/")
		.replace(/\/{2,}/g, "/")
		.replace(/\/+$/, "");
}

export function plan(input: z.infer<typeof planInput>) {
	assertUnique(
		input.tasks.map((t) => t.id),
		"task ID",
	);
	const ids = new Set(input.tasks.map((t) => t.id));
	for (const t of input.tasks) {
		assertUnique(t.dependsOn, `dependency in ${t.id}`);
		assertUnique(
			t.acceptance.map((c) => c.id),
			`criterion in ${t.id}`,
		);
		for (const d of t.dependsOn) {
			if (!ids.has(d)) throw new Error(`Unknown dependency: ${d}`);
		}
	}
	const pending = [...input.tasks];
	const done = new Set<string>();
	const waves: string[][] = [];
	while (pending.length) {
		const ready = pending.filter((t) => t.dependsOn.every((d) => done.has(d)));
		if (!ready.length)
			throw new Error(
				`Dependency cycle: ${pending.map((t) => t.id).join(", ")}`,
			);
		waves.push(ready.map((t) => t.id));
		for (const t of ready) {
			done.add(t.id);
			pending.splice(pending.indexOf(t), 1);
		}
	}
	for (const wave of waves) {
		const seen = new Map<string, string>();
		for (const id of wave) {
			// biome-ignore lint/style/noNonNullAssertion: wave IDs come from input.tasks.
			const t = input.tasks.find((x) => x.id === id)!;
			for (const s of t.scope) {
				const key = normScope(s);
				const other = seen.get(key);
				if (other && other !== id)
					throw new Error(
						`Scope overlap in parallel wave: ${other} and ${id} share "${key}"`,
					);
				seen.set(key, id);
			}
		}
	}
	return {
		valid: true,
		waves,
		note: "Dependency order and within-wave scope disjointness checked (exact normalized match; path aliases are not resolved). Verify feasibility and any remaining write conflicts before parallel execution.",
	};
}

export function delegate(input: z.infer<typeof delegateInput>) {
	assertUnique(
		input.task.acceptance.map((c) => c.id),
		"criterion ID",
	);
	assertUnique(input.task.dependsOn, "dependency ID");
	return {
		taskId: input.task.id,
		worker: input.worker,
		goal: input.task.goal,
		dependsOn: input.task.dependsOn,
		scope: input.task.scope,
		constraints: input.constraints,
		acceptance: input.task.acceptance,
		doneMarker: "[done]",
		reportFields: ["artifacts", "checks_run", "results", "blockers"],
		report:
			"Return artifact references, checks actually run, results and blockers. Do not expand authorized scope.",
	};
}

export function audit(input: z.infer<typeof auditInput>) {
	assertUnique(
		input.criteria.map((c) => c.id),
		"criterion ID",
	);
	assertUnique(
		input.reports.map((r) => r.criterionId),
		"report criterion ID",
	);
	const ids = new Set(input.criteria.map((c) => c.id));
	for (const r of input.reports) {
		if (!ids.has(r.criterionId))
			throw new Error(`Unknown criterion: ${r.criterionId}`);
	}
	const reports = new Map(input.reports.map((r) => [r.criterionId, r]));
	const findings: z.infer<typeof finding>[] = [];
	for (const c of input.criteria) {
		const r = reports.get(c.id);
		if (r?.status === "pass" && r.reference) continue;
		findings.push({
			criterionId: c.id,
			check: c.check,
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
		status,
		findings,
		note: "Checks report completeness only. References and claims are not independently verified; the host must inspect them.",
	};
}

export function correct(input: z.infer<typeof correctInput>) {
	assertUnique(
		input.findings.map((f) => f.criterionId),
		"finding criterion ID",
	);
	if (input.attempt >= input.maxAttempts) {
		return {
			status: "replan_or_escalate",
			actions: [],
			note: "Retry limit reached; change strategy or report blocker.",
		};
	}
	return {
		status: "proposed",
		nextAttempt: input.attempt + 1,
		actions: input.findings.map((f) => ({
			criterionId: f.criterionId,
			action:
				f.status === "fail" && f.reference
					? "repair_then_recheck"
					: "collect_or_verify_evidence",
			check: f.check,
			reference: f.reference,
		})),
	};
}
