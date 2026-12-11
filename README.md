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

1. The host calls `plan` when useful and retains the original `contractRevision` and task anchors.
2. It may call `delegate` to prepare an assignment. The host selects workers and executes or dispatches the work.
3. It may call `audit` with worker reports, host observations and relevant artifact revisions.
4. It may call `correct` with the original evidence and repair history. The host decides whether to act, recheck, replan or stop.

The tools are optional, not an enforced sequence. A matching SHA-256 task anchor binds supplied contract content; it is not an authorization token. Read the [technical reference](README.es.md#herramientas-mcp-v02) for full input contracts, evidence semantics, repair budgets and migration from v0.1.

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
