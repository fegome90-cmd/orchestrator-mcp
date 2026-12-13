<p align="right"><strong>English</strong> · <a href="README.es.md">Español / referencia técnica</a></p>

<p align="center">
  <img src="assets/readme/hero.svg" width="100%" alt="Orchestrator MCP: contract-based agent coordination. The host retains the original task contract, judgment and execution; plan, delegate, audit and correct are optional tools.">
</p>

# Orchestrator MCP

**A local, contract-based coordination toolkit for AI agents.** Validate task dependencies and declared conflicts, prepare bounded assignments, reconcile evidence, and propose targeted repairs without taking control away from the host agent.

[Glama listing](https://glama.ai/mcp/servers/fegome90-cmd/orchestrator-mcp) · [Quick start](#quick-start) · [Technical reference (ES)](README.es.md) · [MIT license](LICENSE)

> **Experimental — v0.2.0.** The four tools are implemented; their impact on real multi-agent workflows has not yet been established.

## Why Orchestrator MCP?

Agent coordination gets difficult when the original objective, task boundaries and acceptance criteria change across handoffs. Orchestrator MCP gives the host structured contracts and explicit evidence states so that it can make those decisions with more context, without imposing a mandatory pipeline.

| Tool | What it returns |
| --- | --- |
| `plan` | Dependency waves, declared scope conflicts and task anchors. |
| `delegate` | A bounded assignment preserving the task goal, constraints and acceptance criteria. |
| `audit` | Evidence reconciliation by task anchor, criterion and artifact revision; missing, stale and contradictory reports stay visible. |
| `correct` | A repair, evidence-check or replanning proposal based on the same reports and host-supplied history. |

## Example: detect a declared conflict

Two unordered tasks declare writes to `src` and `src/api.ts`. The server flags the overlap: `parallelSafety: "conflict"` and MCP `isError: true`. The [core tests](tests/core.test.ts) cover this rule.

<details>
<summary>Copy the example arguments for <code>plan</code></summary>

```json
{
  "workId": "example",
  "objective": "Update the API",
  "tasks": [
    {
      "id": "a",
      "goal": "Refactor source",
      "scope": { "kind": "declared", "namespace": "repo", "read": [], "write": ["src"] },
      "acceptance": [{ "id": "c1", "check": "Regression tests pass" }]
    },
    {
      "id": "b",
      "goal": "Update API",
      "scope": { "kind": "declared", "namespace": "repo", "read": [], "write": ["src/api.ts"] },
      "acceptance": [{ "id": "c1", "check": "Regression tests pass" }]
    }
  ]
}
```

</details>

This illustrates declared conflict detection, not a benchmark or proof of physical isolation.

### Example: preserve a handoff

Add `"dependsOn": ["a"]` to task `b` in the example above. A new `plan` call should return waves `[["a"], ["b"]]` and `parallelSafety: "declared_disjoint"`. The overlapping writes are now ordered; this is not a guarantee of isolation.

<details>
<summary>See how the host passes the original contract to delegate and audit</summary>

Illustrative host code, not a standalone SDK client. `planArgs` is the parsed JSON from the first example. Implement `invoke(name, args)` with your MCP client: reject tool results with `isError: true` and decode the JSON text response.

```js
const ordered = {
  ...planArgs,
  tasks: planArgs.tasks.map(task =>
    task.id === "b" ? { ...task, dependsOn: ["a"] } : task
  )
};
const plan = await invoke("plan", ordered);
if (plan.parallelSafety !== "declared_disjoint") {
  throw new Error("Review the plan before dispatch");
}
const task = ordered.tasks.find(task => task.id === "a");
const binding = {
  contract: {
    workId: ordered.workId,
    objective: ordered.objective,
    contractRevision: plan.contractRevision,
    task
  },
  expectedTaskAnchor: plan.taskAnchors.find(a => a.taskId === task.id).anchor
};
const assignment = await invoke("delegate", { ...binding, worker: "worker-a" });

// Synthetic report for illustration only. In real use, dispatch through the host,
// run the acceptance check, and supply the actual result, reference and revision.
const review = await invoke("audit", {
  ...binding,
  expectedRevisions: [{ criterionId: "c1", artifactRevision: "example-rev" }],
  reports: [{
    criterionId: "c1",
    taskAnchor: binding.expectedTaskAnchor,
    sourceId: "host",
    sourceKind: "host_observation",
    status: "pass",
    reference: "example-test.log",
    artifactRevision: "example-rev"
  }]
});
```

Expected fields for these illustrative inputs: `assignment.assignmentStatus` is `"assigned"` and `review.status` is `"reported_pass"`. Neither field proves that work was dispatched, executed or independently verified. The host must inspect real evidence before accepting the task.

</details>

## Quick start

Requires Node.js 22+ and npm. Clone and build locally:

```sh
git clone https://github.com/fegome90-cmd/orchestrator-mcp.git
cd orchestrator-mcp
npm ci
npm run build
```

Register the server in a local MCP client that supports `stdio`. Adapt this configuration to your client's format and replace both placeholder paths with absolute paths:

```json
{
  "mcpServers": {
    "orchestrator": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/orchestrator-mcp/dist/src/server.js"]
    }
  }
}
```

For a direct stdio launch, run `npm start` after building. Standard output is reserved for MCP protocol messages; this is not a web server or an interactive CLI.

## How it works

1. **Plan:** call `plan` when useful. Check MCP `isError` first, then `parallelSafety`. Retain the original `workId`, `objective`, tasks, `contractRevision` and each `taskAnchors[].anchor` in the host.
2. **Delegate:** pass the original task as `contract: {workId, objective, contractRevision, task}` and its retained anchor as `expectedTaskAnchor`. The host selects workers and dispatches or executes the work.
3. **Audit:** reuse the same contract and anchor; supply reports and the relevant `expectedRevisions`. A reported pass requires a matching revision and a reference; the host still verifies the evidence.
4. **Correct:** reuse the same contract, anchor and reports. A repair proposal requires a current host-observed failure with a matching evidence reference and applicable repair history; the host enforces the repair budget and decides whether to act, recheck, replan or stop.

| `parallelSafety` | Host interpretation |
| --- | --- |
| `conflict` | Confirmed declared conflict; MCP `isError: true`. Review or revise the plan. |
| `needs_review` | Unresolved scope or namespace overlap; `valid: true` does not authorize parallel work. |
| `declared_disjoint` | No declared conflict among unordered tasks. Check actual isolation and merge safety before dispatch. |

The tools are optional, not an enforced sequence. A matching SHA-256 task anchor binds supplied contract content; it is not an authorization token. Do not regenerate the expected anchor from a modified handoff. Without the original anchor, `audit` requires review and `correct` does not propose actions. Read the [technical reference](README.es.md#herramientas-mcp-v02) for full input contracts, evidence semantics, repair budgets and migration from v0.1.

## Boundaries

- No built-in LLM calls, model selection, scheduling, worker dispatch, network access, database or task persistence.
- Declared scope separation does not prove runtime isolation or merge safety.
- Reports and artifact revisions are supplied by the host; the server does not independently inspect the evidence. A reported pass is not verification.
- The host retains final acceptance, execution and repair-budget enforcement. The tools do not approve or apply changes automatically.

## Development

```sh
npm ci
npm run check
npm test
```

CI runs the checks and tests on Node.js 22. See the [Spanish technical reference](README.es.md) for development conventions, optional pre-commit setup and PR/worktree guidance.

## License

[MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
