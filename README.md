<p align="right"><strong>English</strong> · <a href="README.es.md">Español / referencia técnica</a></p>

<p align="center">
  <img src="assets/readme/hero.svg" width="100%" alt="Orchestrator MCP: contract-based agent coordination. The host retains the original task contract, judgment and execution; plan, delegate, audit and correct are optional tools.">
</p>

# Orchestrator MCP

**A local, contract-based coordination toolkit for AI agents.** Validate task dependencies and declared conflicts, prepare bounded assignments, reconcile evidence, and propose targeted repairs without taking control away from the host agent.

[Glama listing](https://glama.ai/mcp/servers/fegome90-cmd/orchestrator-mcp) · [Quick start](#quick-start) · [Technical reference (ES)](README.es.md) · [MIT license](LICENSE)

> **Experimental — v0.2.0.** The four core tools are implemented by default (plus two opt-in Simplifier review tools when `ORCHESTRATOR_REVIEW_REPO` is set); their impact on real multi-agent workflows has not yet been established.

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

This illustrates declared conflict detection, not proof of physical isolation.

## Example: preserve a handoff

Add `"dependsOn": ["a"]` to task `b` in the example above. A new `plan` call should return waves `[["a"], ["b"]]` and `parallelSafety: "declared_disjoint"`, ordering the overlapping writes.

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

1. **Plan:** call `plan` when useful. Check MCP `isError` first, then `parallelSafety`. When `isError` is `true`, the payload is either a structured JSON diagnostic (for `plan` with `parallelSafety: "conflict"`) or a plain-text error wrapped by the MCP SDK (for Zod schema and domain-validation throws). Retain the original `workId`, `objective`, tasks, `contractRevision` and each `taskAnchors[].anchor` in the host. `constraints` preserves input order and duplicates after input validation (trimmed strings), affecting `contractRevision` and task anchors, unlike `dependsOn`, `scope` and `acceptance`, which are normalized before hashing.
2. **Delegate:** pass the original task as `contract: {workId, objective, contractRevision, task}` and its retained anchor as `expectedTaskAnchor`. With `worker`, `assignmentStatus` is `assigned`; omitting `expectedTaskAnchor` still allows `assignmentStatus: "assigned"` with `anchorStatus: "not_provided"`, meaning the contract was not verified against the original anchor. `reportFields` (`artifacts`, `checks_run`, `results`, `blockers`) are worker-facing prose sections, not structured audit reports: the host maps them to `audit` reports and supplies `sourceId`, `sourceKind`, `taskAnchor`, `criterionId` and `artifactRevision`, and validates `reference`. Workers never self-declare `host_observation`. The host selects workers and dispatches or executes the work.
3. **Audit:** reuse the same contract and anchor; supply reports and the relevant `expectedRevisions`. Without `expectedTaskAnchor`, only top-level `status` (`needs_review`) and `anchorStatus` (`not_provided`) govern acceptance, not per-criterion `assessments[].state`, even if those assessments show `reported_pass` against the supplied contract. A reported pass requires a matching revision and a reference; the host still verifies the evidence.
4. **Correct:** reuse the same contract, anchor and reports. Evaluation precedence checks `state === "reported_fail"` plus a current `host_observation` failure (`applicability === "matches_supplied_revision"`, `status: "fail"`, report `reference` present) BEFORE any `maxRepairs`/`repairsExecuted` budget escalation, which returns `replan_or_escalate` with reason `repair_budget_exhausted`. The "missing or mismatched" reference check applies to `history.current.evidenceReference`, not to the report's own `reference`. After `no_progress` with a repeated `strategyKey`, `correct` escalates as `same_failure_no_progress` when the `failureKey` is unchanged, or `no_progress_same_strategy` when the `failureKey` differs but the strategy repeats. The host enforces the repair budget and decides whether to act, recheck, replan or stop.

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

## Optional read-only Simplifier review

When `ORCHESTRATOR_REVIEW_REPO` is set to the absolute path of a trusted local Git checkout (one server process per checkout; per-request repository paths are not accepted), the same stdio binary registers two additional tools:

| Tool | Purpose |
| --- | --- |
| `review_prepare` | Pin two exact local SHA-1 commits (`baseSha` ancestor of `headSha`), validate up to 16 regular UTF-8 paths without NUL or `.git/info/attributes` overrides, and emit `manifest`, `diff`, and `binding`. |
| `review_finalize` | Reconcile retained `manifest` and `binding` against `expectedRunId`, host-supplied `observation` (or explicit `null`), and Simplifier `receipt` (or explicit `null`). |

**Security & trust boundary:**

- Enable `ORCHESTRATOR_REVIEW_REPO` only for clients authorized to read raw commit contents: `diff` includes original lines without redaction.
- Launch a single Simplifier only when `review_prepare` returns `LISTO` (`SIN_DIFF`, `FUERA_DE_ALCANCE`, and `ERROR` do not start a review).
- Always check MCP `isError` before parsing `content[0].text` as domain JSON: schema validation errors (such as an extra `repo` field) return `isError: true` with plain non-JSON text and no domain `status`. For JSON domain responses, read `status` (`INCOMPLETO`, `OBSOLETO`, `FUERA_DE_ALCANCE` for invalid-UTF-8 or oversized blobs, `CON_PROPUESTAS`, `SIN_PROPUESTAS`); only `status === "ERROR"` (including `REPO_INVALIDO` and `OBJETO_NO_DISPONIBLE` if a prepared commit/blob becomes unavailable) sets `isError: true`.
- The MCP server does **not** dispatch agents, enforce a read-only sandbox, or authenticate host observations (`sourceKind: "host_observation"`). `review_finalize` checks `manifest`/`binding` consistency, `changedPaths` coverage, and exact blob line text at `(path, side, line)`, while the host attests actual run completion and changed diff-line membership via `scopeStatus`.
- End-to-end flow has been verified with an external `read-only` Codex CLI Simplifier process; running a write-blocked Simplifier directly inside T3 Code remains unverified, so the host must enforce read-only isolation.

See the [Spanish technical reference](README.es.md#piloto-opcional-simplifier-de-solo-lectura) for full protocol limits, Git flags, and error reasons.

## Optional read-only scope verification

When `ORCHESTRATOR_SCOPE_REPO` is set to the absolute path of a trusted local Git checkout (orthogonal to `ORCHESTRATOR_REVIEW_REPO`; one server process per checkout, no per-request repository paths), the server registers `scope_verify`.

- Checks committed `baseSha..headSha` Git diff metadata (`--no-renames`, `baseSha` ancestor of `headSha`, empty diff `baseSha === headSha` yields `PASS` only for declared scope; `scope.kind === "unknown"` always yields `UNKNOWN_SCOPE` with `allowedWrite: []`).
- Matches `task.scope.write` using unidirectional directory prefixes (`p === allowed || p.startsWith(allowed + "/")`) with zero magic exclusions (does not ignore `odd/tasks/`).
- Requires Git >= 2.45.0 (`--no-lazy-fetch`) and rejects symlinks, submodules, typechanges, non-UTF-8 paths, non-empty `.git/info/attributes`, > 256 changed paths, paths > 2000 UTF-8 bytes, or serialized `CallToolResult` payloads > 1 MiB. Does **not** read file blobs, inspect uncommitted edits, verify read access, prove physical sandbox isolation, or authorize merging.
- Only `status === "ERROR"` (including `REPO_INVALIDO`, `ANCHOR_MISMATCH`, `CRITERION_UNKNOWN`, `CONTRATO_INCONSISTENTE`) and MCP schema validation failures set `isError: true`. `PASS`, `DRIFT`, `UNKNOWN_SCOPE`, and `FUERA_DE_ALCANCE` return `isError: false`.
- Optionally emits a `host_observation` bound to `criterionId` (default `sourceId: "host-scope-verify"`, default `artifactRevision: "scope:<baseSha>..<headSha>"`).

## Development

```sh
npm ci
npm run check
npm test
```

Requires Node.js >= 22 (and Git >= 2.45.0 for `--no-lazy-fetch` in the review tools and test suite). CI runs `check` and `npm test` on Node.js 22 (and `chromium` UI regression tests on PRs via `npm run test:browser`). See [examples/t3/README.md](examples/t3/README.md) for the portable T3 selector example and the [Spanish technical reference](README.es.md) for development conventions, optional pre-commit setup, and PR/worktree guidance.

For host-side TDD evidence profiles (`minimal` and `strict_tdd`), see [docs/tdd-evidence-profile.md](docs/tdd-evidence-profile.md) and the helper [examples/tdd/tdd-evidence.mjs](examples/tdd/tdd-evidence.mjs). The helper has zero npm dependencies and requires Node.js 22+ and `git` in `PATH` for the revision helpers.

## License

[MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
