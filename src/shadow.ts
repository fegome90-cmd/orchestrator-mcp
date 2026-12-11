import { plan, planInput } from "./core.js";

type Tool = "plan" | "delegate" | "audit" | "correct";
type Identity = { workId: string; objective: string };
type Binding = {
	workId: string;
	taskId: string;
	contractRevision: string;
	taskAnchor: string;
};
export type ShadowDiagnostic = {
	source: "adaptive_shadow";
	mode: "observe";
	code:
		| "ready"
		| "config_invalid"
		| "objective_text_differs"
		| "task_anchor_differs"
		| "revision_unbound"
		| "task_not_in_reference";
	tool?: Tool;
	workId?: string;
	taskId?: string;
	revision?: string;
};
type Sink = (diagnostic: ShadowDiagnostic) => void;
const MAX_CONFIG_BYTES = 64 * 1024;

function notify(
	emit: Sink,
	diagnostic: Omit<ShadowDiagnostic, "source" | "mode">,
) {
	// Observation must not change a tool result when the diagnostic sink fails.
	try {
		emit({ source: "adaptive_shadow", mode: "observe", ...diagnostic });
	} catch {
		// Best-effort observation only; not a reliable audit ledger.
	}
}

/**
 * Host-provided reference, never updated from model tool calls.
 * Compare exact text and existing canonical task anchors, not semantic intent.
 * New plan revisions are unbound, not violations. No authority or enforcement.
 */
export function createAdaptiveShadow(reference: unknown, emit: Sink) {
	const original = planInput.parse(reference);
	const trusted = plan(original);
	if (!trusted.valid) throw new Error("Conflicting reference plan");
	const expected = new Map(
		trusted.taskAnchors.map((item) => [item.taskId, item.anchor]),
	);
	const workId = original.workId;
	const objective = original.objective;
	const revision = trusted.contractRevision;
	const seen = new Set<string>();

	function once(
		key: string,
		diagnostic: Omit<ShadowDiagnostic, "source" | "mode">,
	) {
		// At most one objective notice, one coverage notice, one unknown-task
		// notice and one mismatch per reference task (at most 32).
		if (seen.has(key)) return;
		seen.add(key);
		notify(emit, diagnostic);
	}

	function matchesObjective(tool: Tool, identity: Identity) {
		if (identity.workId !== workId) return false;
		if (identity.objective !== objective) {
			once("objective", { code: "objective_text_differs", tool, workId });
			return false;
		}
		return true;
	}

	notify(emit, { code: "ready", workId, revision });

	return {
		observePlan(input: Identity) {
			matchesObjective("plan", input);
		},
		observeBinding(
			tool: Exclude<Tool, "plan">,
			input: Identity,
			binding: Binding,
		) {
			if (input.workId !== binding.workId || !matchesObjective(tool, input))
				return;
			if (binding.contractRevision !== revision) {
				// Coverage notice, not a drift finding: replanning is legitimate.
				once("revision_unbound", {
					code: "revision_unbound",
					tool,
					workId,
					revision: binding.contractRevision,
				});
				return;
			}
			const anchor = expected.get(binding.taskId);
			if (anchor === undefined) {
				once("unknown_task", {
					code: "task_not_in_reference",
					tool,
					workId,
					taskId: binding.taskId,
					revision,
				});
			} else if (anchor !== binding.taskAnchor) {
				once(`task:${binding.taskId}`, {
					code: "task_anchor_differs",
					tool,
					workId,
					taskId: binding.taskId,
					revision,
				});
			}
		},
	};
}

/** Opt-in only. Malformed reference disables observation, not the MCP. */
export function shadowFromEnvironment(raw: string | undefined, emit: Sink) {
	if (raw === undefined) return undefined;
	try {
		if (Buffer.byteLength(raw, "utf8") > MAX_CONFIG_BYTES) {
			throw new Error("Reference too large");
		}
		return createAdaptiveShadow(JSON.parse(raw), emit);
	} catch {
		// Do not expose the raw environment value or validation errors.
		notify(emit, { code: "config_invalid" });
		return undefined;
	}
}
