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

const instructions =
	"You are the sole director. Use these optional tools only when useful. Keep the original task contract and expected anchor in the host. An anchor matches supplied content, not authorization. Inspect actual evidence and stop when the objective is satisfied. No mandatory pipeline.";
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
				"Package an assignment from the original task contract retained by the host. Provide expectedTaskAnchor to check it against the original anchor. The optional worker is a label for a choice already made by the host. No dispatch or model selection.",
			inputSchema: delegateInput,
			annotations,
		},
		async (input) => result(delegate(input)),
	);
	server.registerTool(
		"audit",
		{
			description:
				"Assess evidence by original task anchor, criterion and expected artifact revision. Preserve stale and conflicting claims and relevant inconclusive host reports. Without the original anchor, return needs_review. A current worker_report with a reference can support reported_pass, not independent verification.",
			inputSchema: auditInput,
			annotations,
		},
		async (input) => result(audit(input)),
	);
	server.registerTool(
		"correct",
		{
			description:
				"Propose evidence collection, repair and recheck, or escalation without executing anything. Pass the same complete reports and expectedRevisions as for audit, including contradictory claims. No actions without the original task anchor. A repair requires a current host_observation failure with a reference and history for the same criterion and anchor with a matching evidenceReference. The host enforces the per-criterion repair budget.",
			inputSchema: correctInput,
			annotations,
		},
		async (input) => result(correct(input)),
	);
	const root = process.env.ORCHESTRATOR_REVIEW_REPO;
	if (root) {
		const review = createReviewService(root);
		server.registerTool(
			"review_prepare",
			{
				description:
					"Prepare a read-only Simplifier review for two exact commits in the configured repository. Read status from the JSON in content[0].text: LISTO gives a manifest, diff and binding to retain unchanged; SIN_DIFF needs no reviewer; FUERA_DE_ALCANCE stops this review; ERROR is a failure. Only for LISTO does the host launch one Simplifier. This tool does not dispatch or edit.",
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
					"Close a prepared review using its retained manifest and binding, a Simplifier receipt and independent host observation. The host checks actual run completion and exact changed diff lines. Read status from the JSON in content[0].text: INCOMPLETO lacks required evidence, OBSOLETO does not match the prepared review, CON_PROPUESTAS and SIN_PROPUESTAS are closed, and ERROR is a failure. reported_pass is not independent quality approval or authority to edit or merge.",
				inputSchema: reviewFinalizeInput,
				annotations,
			},
			async (input) => {
				const report = review.finalize(input);
				return result(report, report.status === "ERROR");
			},
		);
	}
	return server;
}
void serveStdio(createServer);
