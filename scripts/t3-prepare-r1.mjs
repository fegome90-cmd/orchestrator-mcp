// Run as the body of a Pi codemode call, not as a Node CLI.
const preparedKey = "orchestrator-r1:prepared";
store(preparedKey, null);

const blocked = (phase, details = {}) => ({ status: "blocked", phase, ...details });
const digest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function decode(reply) {
	if (reply?.content?.length !== 1 || reply.content[0]?.type !== "text") return null;
	try {
		const value = JSON.parse(reply.content[0].text);
		return value && typeof value === "object" && !Array.isArray(value) ? value : null;
	} catch {
		return null;
	}
}

async function prepare() {
	const names = new Set(ALL_TOOLS.map((tool) => typeof tool === "string" ? tool : tool.name));
	const missing = ["mcp__orchestrator_r1__plan", "mcp__orchestrator_r1__delegate"].filter((name) => !names.has(name));
	if (missing.length) return blocked("preflight", { missing });

	const request = load("orchestrator-r1:request");
	if (typeof request?.workId !== "string" || typeof request.objective !== "string" || !Array.isArray(request.tasks) || !request.tasks.length) {
		return blocked("request");
	}

	let reply;
	try {
		reply = await tools.mcp__orchestrator_r1__plan(request);
	} catch {
		return blocked("plan", { reason: "native_call_failed" });
	}
	const plan = decode(reply);
	const isError = reply?.isError === true;
	if (!plan || (reply.isError !== undefined && reply.isError !== false) || plan.valid !== true || plan.parallelSafety !== "declared_disjoint" || plan.issueCount !== 0) {
		return blocked("plan", { parallelSafety: plan?.parallelSafety ?? null, isError });
	}

	const workId = request.workId.trim();
	const contractRevision = plan.contractRevision;
	if (plan.workId !== workId || !digest(contractRevision) || !Array.isArray(plan.taskAnchors) || plan.taskAnchors.length !== request.tasks.length) {
		return blocked("binding");
	}
	const anchors = new Map();
	for (const entry of plan.taskAnchors) {
		if (typeof entry?.taskId !== "string" || !digest(entry.anchor) || anchors.has(entry.taskId)) return blocked("binding");
		anchors.set(entry.taskId, entry.anchor);
	}
	const ids = request.tasks.map((task) => typeof task?.id === "string" ? task.id.trim() : null);
	if (new Set(ids).size !== ids.length || ids.some((id) => !anchors.has(id))) return blocked("binding");

	const packages = [];
	for (const [index, task] of request.tasks.entries()) {
		const taskId = ids[index];
		const expectedTaskAnchor = anchors.get(taskId);
		let delegated;
		try {
			delegated = await tools.mcp__orchestrator_r1__delegate({
				contract: { workId: request.workId, objective: request.objective, contractRevision, task },
				expectedTaskAnchor,
			});
		} catch {
			return blocked("delegate", { taskId });
		}
		const pack = decode(delegated);
		if (!pack || (delegated.isError !== undefined && delegated.isError !== false) ||
			pack.workId !== workId || pack.taskId !== taskId || pack.contractRevision !== contractRevision ||
			pack.objective !== request.objective.trim() || pack.taskAnchor !== expectedTaskAnchor ||
			pack.anchorStatus !== "matched_supplied_anchor" || pack.assignmentStatus !== "unassigned" || pack.worker !== undefined) {
			return blocked("delegate", { taskId });
		}
		packages.push(pack);
	}

	const receipt = { workId, contractRevision, packages, dispatchAuthorized: false };
	store(preparedKey, receipt);
	return { status: "prepared", workId, contractRevision, parallelSafety: plan.parallelSafety, taskIds: ids, dispatchAuthorized: false };
}

text(await prepare());
