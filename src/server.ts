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
	"You are the sole director. Use these optional tools only when useful. Plan proportionally, delegate through your existing host, inspect actual evidence, correct verified defects, and stop when the objective is satisfied. No mandatory pipeline.";
const result = (value: unknown) => ({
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
		{ name: "orchestrator", version: "0.1.0" },
		{ instructions },
	);
	server.registerTool(
		"plan",
		{
			description:
				"Validate a proposed task graph and return dependency waves. Use only for work with meaningful dependencies; does not generate or verify feasibility of the plan.",
			inputSchema: planInput,
			annotations,
		},
		async (input) => result(plan(input)),
	);
	server.registerTool(
		"delegate",
		{
			description:
				"Package a scoped assignment with acceptance criteria for an existing worker. Does not launch workers or choose models.",
			inputSchema: delegateInput,
			annotations,
		},
		async (input) => result(delegate(input)),
	);
	server.registerTool(
		"audit",
		{
			description:
				"Reconcile criteria with supplied reports and references, identifying failures and missing evidence. A reported pass is not independently verified approval.",
			inputSchema: auditInput,
			annotations,
		},
		async (input) => result(audit(input)),
	);
	server.registerTool(
		"correct",
		{
			description:
				"Propose focused repair or evidence collection for audit findings, with a retry bound. Does not modify files or execute workers.",
			inputSchema: correctInput,
			annotations,
		},
		async (input) => result(correct(input)),
	);
	return server;
}
void serveStdio(createServer);
