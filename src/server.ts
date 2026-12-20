import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import {
	audit,
	auditInput,
	correct,
	correctInput,
	delegate,
	delegateInput,
	plan,
	planInput,
} from "./core.js";

import {
	createReviewService,
	reviewFinalizeInput,
	reviewPrepareInput,
} from "./review.js";
import { createScopeService, scopeVerifyInput } from "./scope.js";

const defaultInstructions =
	"You are the sole director. Use these optional tools only when useful. Keep the original task contract and expected anchor in the host. An anchor matches supplied content, not authorization. Inspect actual evidence and stop when the objective is satisfied. No mandatory pipeline.";
const reviewInstructions =
	"You are the sole director. The four general tools are optional with no mandatory pipeline. If you start a Simplifier review with review_prepare and receive LISTO, launch one read-only Simplifier in a host-enforced sandbox and close with review_finalize using host-supplied evidence. Keep the original task contract and expected anchor in the host. An anchor matches supplied content, not authorization.";
const scopeInstructions =
	"You are the sole director. The four general tools are optional with no mandatory pipeline. When verifying committed Git scope with scope_verify, inspect status and outOfScopePaths from content[0].text; scope_verify checks committed baseSha..headSha metadata only and does not prove uncommitted cleanliness or physical isolation. Keep the original task contract and expected anchor in the host.";
const reviewAndScopeInstructions =
	"You are the sole director. The four general tools are optional with no mandatory pipeline. If you start a Simplifier review with review_prepare and receive LISTO, launch one read-only Simplifier in a host-enforced sandbox and close with review_finalize using host-supplied evidence. When verifying committed Git scope with scope_verify, inspect status and outOfScopePaths from content[0].text; scope_verify checks committed baseSha..headSha metadata only and does not prove uncommitted cleanliness or physical isolation. Keep the original task contract and expected anchor in the host.";
const result = (value: unknown, isError = false) => ({
	...(isError ? { isError: true } : {}),
	content: [{ type: "text" as const, text: JSON.stringify(value) }],
});
const annotations = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
};
export function createServer() {
	const root = process.env.ORCHESTRATOR_REVIEW_REPO;
	const scopeRoot = process.env.ORCHESTRATOR_SCOPE_REPO;
	const instructions =
		root && scopeRoot
			? reviewAndScopeInstructions
			: root
				? reviewInstructions
				: scopeRoot
					? scopeInstructions
					: defaultInstructions;
	const server = new McpServer(
		{ name: "orchestrator", version: "0.2.0" },
		{ instructions },
	);
	server.registerTool(
		"plan",
		{
			description:
				"Validate a task graph and return precedence waves, a contractRevision and task anchors for the host to retain. Compare declared scopes of unordered tasks: conflict is a tool error and needs_review is not clearance. Waves, paths and namespaces do not prove isolation. No scheduling or execution.",
			inputSchema: planInput,
			annotations,
		},
		async (input) => {
			const report = plan(input);
			return result(report, report.parallelSafety === "conflict");
		},
	);
	server.registerTool(
		"delegate",
		{
			description:
				"Package an assignment from the original task contract retained by the host. expectedTaskAnchor is optional for packaging (without it anchorStatus is not_provided, and supplying worker still allows assignmentStatus assigned which is not anchor-verified) and required to verify against the original anchor. The optional worker is a label for a choice already made by the host. reportFields are worker-facing prose sections that the host maps to structured audit reports; the host supplies sourceId, sourceKind, taskAnchor, criterionId and artifactRevision, and validates reference. Workers never self-declare host_observation. No dispatch or model selection.",
			inputSchema: delegateInput,
			annotations,
		},
		async (input) => result(delegate(input)),
	);
	server.registerTool(
		"audit",
		{
			description:
				"Assess evidence by original task anchor, criterion and expected artifact revision. Preserve stale and conflicting claims and relevant inconclusive host reports. Without the original anchor, top-level status needs_review and anchorStatus not_provided govern acceptance even if per-criterion assessments show reported_pass against the supplied contract. A current worker_report with a reference can support reported_pass, not independent verification.",
			inputSchema: auditInput,
			annotations,
		},
		async (input) => result(audit(input)),
	);
	server.registerTool(
		"correct",
		{
			description:
				"Propose evidence collection, repair and recheck, or escalation without executing anything. Pass the same complete reports and expectedRevisions as for audit, including contradictory claims. No actions without the original task anchor. A repair requires a current host_observation failure with a reference and history for the same criterion and anchor with a matching evidenceReference. The tool computes replan_or_escalate with repair_budget_exhausted from host-supplied maxRepairs and repairsExecuted; the host validates those inputs and enforces the actual per-criterion repair budget.",
			inputSchema: correctInput,
			annotations,
		},
		async (input) => result(correct(input)),
	);
	if (root) {
		const review = createReviewService(root);
		server.registerTool(
			"review_prepare",
			{
				description:
					"Prepare a read-only Simplifier review for two exact local SHA-1 commits in the configured repository (baseSha must be an ancestor of headSha). Read status from the JSON in content[0].text: LISTO gives a manifest, diff and binding to retain unchanged; SIN_DIFF needs no reviewer; FUERA_DE_ALCANCE stops this review; ERROR is a failure (only ERROR and MCP schema validation failures set isError). Only for LISTO does the host launch one Simplifier in a host-enforced read-only environment. This tool does not dispatch, sandbox or edit.",
				inputSchema: reviewPrepareInput,
				annotations,
			},
			async (input) => {
				const report = review.prepare(input);
				return result(report, report.status === "ERROR");
			},
		);
		server.registerTool(
			"review_finalize",
			{
				description:
					"Close a prepared review using its retained manifest and binding, a Simplifier receipt and host-supplied observation (not authenticated by the MCP). review_finalize checks manifest/binding consistency, path coverage and exact blob line text at (path, side, line); the host attests actual run completion and changed diff line membership via scopeStatus. Read status from the JSON in content[0].text: INCOMPLETO lacks required evidence, OBSOLETO does not match the prepared review, FUERA_DE_ALCANCE rejects invalid-UTF-8 or oversized blobs, CON_PROPUESTAS and SIN_PROPUESTAS are closed, and ERROR is a failure such as REPO_INVALIDO or OBJETO_NO_DISPONIBLE (only ERROR and MCP schema validation failures set isError). reported_pass is not independent quality approval or authority to edit or merge.",
				inputSchema: reviewFinalizeInput,
				annotations,
			},
			async (input) => {
				const report = review.finalize(input);
				return result(report, report.status === "ERROR");
			},
		);
	}
	if (scopeRoot) {
		const scope = createScopeService(scopeRoot);
		server.registerTool(
			"scope_verify",
			{
				description:
					"Verify committed Git diff metadata between two exact local SHA-1 commits (baseSha must be an ancestor of headSha; an empty diff such as baseSha === headSha yields PASS only for declared scope with valid revisions, while unknown scope always yields UNKNOWN_SCOPE with allowedWrite []) against task.scope.write using unidirectional prefix matching (--no-renames) in the configured repository. Read status from the JSON in content[0].text: PASS, DRIFT, UNKNOWN_SCOPE, FUERA_DE_ALCANCE, or ERROR (only ERROR and MCP schema validation failures set isError). Does not inspect uncommitted edits, read access, or physical sandbox isolation. Optionally emits a host_observation with default artifactRevision scope:<baseSha>..<headSha> ready for audit/correct.",
				inputSchema: scopeVerifyInput,
				annotations,
			},
			async (input) => {
				const report = scope.verify(input);
				return result(report, report.status === "ERROR");
			},
		);
	}
	return server;
}
void serveStdio(createServer);
