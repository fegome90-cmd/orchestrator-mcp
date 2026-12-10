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
				"Validate a task graph, identify declared conflicts among unordered tasks and return task anchors. Conflict is a tool error; needs_review is not clearance. Declared scopes and namespaces do not prove isolation. No scheduling or execution.",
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
				"Package an assignment from a task contract and optional expected anchor retained by the host. No dispatch or model selection.",
			inputSchema: delegateInput,
			annotations,
		},
		async (input) => result(delegate(input)),
	);
	server.registerTool(
		"audit",
		{
			description:
				"Reconcile source reports by original task anchor, criterion and supplied artifact revision; preserve stale, conflicting and relevant inconclusive host claims. Reported pass is not independent verification.",
			inputSchema: auditInput,
			annotations,
		},
		async (input) => result(audit(input)),
	);
	server.registerTool(
		"correct",
		{
			description:
				"Reconcile the same original reports and propose targeted repair, evidence collection or replanning from host-supplied history with an explicit matching current failure reference. The host enforces the per-criterion repair budget. No execution.",
			inputSchema: correctInput,
			annotations,
		},
		async (input) => result(correct(input)),
	);
	return server;
}
void serveStdio(createServer);
