import * as z from "zod/v4";
import {
	delegate,
	delegateInput,
	digest,
	fragment,
	planInput,
	TaskAnchorMismatchError,
} from "./core.js";
import {
	assertNoLocalAttributes,
	BASE_DIFF_ARGS,
	GitOperationError,
	gitReader,
	parseRawDiff,
} from "./git.js";

const MAX_CHANGED_PATHS = 256;
const MAX_PATH_BYTES = 2000;
const SCOPE_GIT_MAX_BUFFER = 2 * 1024 * 1024;
const MAX_SCOPE_MCP_RESULT_BYTES = 1024 * 1024;
const DEFAULT_SOURCE_ID = "host-scope-verify";

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const id = planInput.shape.workId;
const revision = z.string().trim().min(1).max(256);

export const scopeVerifyInput = z.strictObject({
	contract: fragment.describe(
		"Original workId, objective, contractRevision and task retained by the host.",
	),
	expectedTaskAnchor: digest.describe(
		"Required original task anchor returned by plan. A mismatch returns ERROR.",
	),
	baseSha: sha.describe(
		"Exact 40 lowercase hex SHA-1 Git commit for BASE. Must exist locally and be an ancestor of headSha (baseSha === headSha is valid).",
	),
	headSha: sha.describe(
		"Exact 40 lowercase hex SHA-1 Git commit for HEAD. Must exist locally.",
	),
	criterionId: id
		.optional()
		.describe(
			"Optional acceptance criterion ID from contract.task.acceptance to bind the emitted host_observation.",
		),
	sourceId: id
		.optional()
		.describe(
			"Optional sourceId for the emitted observation (default: host-scope-verify).",
		),
	artifactRevision: revision
		.optional()
		.describe(
			"Optional opaque artifactRevision for the emitted observation (default: scope:<baseSha>..<headSha>).",
		),
});

export type ScopeVerifyInput = z.infer<typeof scopeVerifyInput>;

export type ScopeObservation = {
	criterionId: string;
	sourceId: string;
	sourceKind: "host_observation";
	taskAnchor: string;
	artifactRevision: string;
	status: "pass" | "fail" | "unknown";
	reference: string;
};

export type ScopeVerifyResult =
	| { status: "ERROR"; reason: string }
	| {
			status: "FUERA_DE_ALCANCE";
			reason: string;
			observation: ScopeObservation | null;
	  }
	| {
			status: "PASS" | "DRIFT" | "UNKNOWN_SCOPE";
			workId: string;
			taskId: string;
			contractRevision: string;
			taskAnchor: string;
			baseSha: string;
			headSha: string;
			baseEqualsHead: boolean;
			scopeKind: "declared" | "unknown";
			allowedWrite: string[];
			changedPaths: string[];
			inScopePaths: string[];
			outOfScopePaths: string[];
			observation: ScopeObservation | null;
			note: string;
	  };

type ObservationStatus =
	| "PASS"
	| "DRIFT"
	| "UNKNOWN_SCOPE"
	| "FUERA_DE_ALCANCE";

function buildScopeObservation(
	input: ScopeVerifyInput,
	taskAnchor: string,
	status: ObservationStatus,
	reason?: string,
): ScopeObservation | null {
	if (input.criterionId === undefined) return null;
	const base12 = input.baseSha.slice(0, 12);
	const head12 = input.headSha.slice(0, 12);
	const artifactRevision =
		input.artifactRevision ?? `scope:${input.baseSha}..${input.headSha}`;
	let obsStatus: "pass" | "fail" | "unknown";
	let reference: string;
	switch (status) {
		case "PASS":
			obsStatus = "pass";
			reference = `scope_verify:${base12}..${head12}:pass`;
			break;
		case "DRIFT":
			obsStatus = "fail";
			reference = `scope_verify:${base12}..${head12}:drift`;
			break;
		case "UNKNOWN_SCOPE":
			obsStatus = "unknown";
			reference = `scope_verify:${base12}..${head12}:unknown_scope`;
			break;
		case "FUERA_DE_ALCANCE":
			obsStatus = "unknown";
			reference = `scope_verify:${base12}..${head12}:fuera_de_alcance:${reason ?? "UNKNOWN"}`;
			break;
	}
	return {
		criterionId: input.criterionId,
		sourceId: input.sourceId ?? DEFAULT_SOURCE_ID,
		sourceKind: "host_observation",
		taskAnchor,
		artifactRevision,
		status: obsStatus,
		reference,
	};
}

function isAllowedWrite(path: string, allowedWrite: string[]): boolean {
	return allowedWrite.some(
		(allowed) => path === allowed || path.startsWith(`${allowed}/`),
	);
}

export function verifyScope(
	repoRoot: string,
	input: ScopeVerifyInput,
): ScopeVerifyResult {
	let delegated: ReturnType<typeof delegate>;
	try {
		delegated = delegate(
			delegateInput.parse({
				contract: input.contract,
				expectedTaskAnchor: input.expectedTaskAnchor,
			}),
		);
	} catch (error) {
		if (error instanceof TaskAnchorMismatchError)
			return { status: "ERROR", reason: "ANCHOR_MISMATCH" };
		return { status: "ERROR", reason: "CONTRATO_INCONSISTENTE" };
	}
	if (
		input.criterionId !== undefined &&
		!delegated.acceptance.some((entry) => entry.id === input.criterionId)
	) {
		return { status: "ERROR", reason: "CRITERION_UNKNOWN" };
	}
	try {
		const { cwd, git } = gitReader(repoRoot, input.headSha, {
			maxBuffer: SCOPE_GIT_MAX_BUFFER,
		});
		const objectFormat = git(["rev-parse", "--show-object-format"])
			.toString()
			.replace(/\n$/, "");
		if (objectFormat !== "sha1") {
			throw new GitOperationError("FUERA_DE_ALCANCE", "REVISION_NO_ADMITIDA");
		}
		const resolved = git(
			["cat-file", "--batch-check=%(objectname) %(objecttype)"],
			"GIT_ERROR",
			`${input.baseSha}\n${input.headSha}\n`,
		).toString();
		if (resolved !== `${input.baseSha} commit\n${input.headSha} commit\n`) {
			throw new GitOperationError("FUERA_DE_ALCANCE", "REVISION_NO_ADMITIDA");
		}
		git(["merge-base", "--is-ancestor", input.baseSha, input.headSha]);
		assertNoLocalAttributes(cwd, git);
		const raw = git([
			...BASE_DIFF_ARGS,
			"--raw",
			"-z",
			"--no-abbrev",
			input.baseSha,
			input.headSha,
			"--",
		]);
		const entries = parseRawDiff(raw, {
			maxPaths: MAX_CHANGED_PATHS,
			maxPathLimit: MAX_PATH_BYTES,
			pathLimitUnit: "utf8",
			allowEmpty: true,
		});
		const changedPaths = [...new Set(entries.map((entry) => entry.path))].sort(
			(a, b) => (a < b ? -1 : a > b ? 1 : 0),
		);
		const baseEqualsHead = input.baseSha === input.headSha;
		let status: "PASS" | "DRIFT" | "UNKNOWN_SCOPE";
		let allowedWrite: string[];
		let inScopePaths: string[];
		let outOfScopePaths: string[];
		if (delegated.scope.kind === "unknown") {
			status = "UNKNOWN_SCOPE";
			allowedWrite = [];
			inScopePaths = [];
			outOfScopePaths = changedPaths;
		} else {
			allowedWrite = delegated.scope.write;
			inScopePaths = [];
			outOfScopePaths = [];
			for (const path of changedPaths) {
				if (isAllowedWrite(path, allowedWrite)) {
					inScopePaths.push(path);
				} else {
					outOfScopePaths.push(path);
				}
			}
			status = outOfScopePaths.length === 0 ? "PASS" : "DRIFT";
		}
		const tentativePayload: ScopeVerifyResult = {
			status,
			workId: delegated.workId,
			taskId: delegated.taskId,
			contractRevision: delegated.contractRevision,
			taskAnchor: delegated.taskAnchor,
			baseSha: input.baseSha,
			headSha: input.headSha,
			baseEqualsHead,
			scopeKind: delegated.scope.kind,
			allowedWrite,
			changedPaths,
			inScopePaths,
			outOfScopePaths,
			observation: buildScopeObservation(input, delegated.taskAnchor, status),
			note: "Checks committed baseSha..headSha Git metadata only against task.scope.write (--no-renames). Does not inspect uncommitted edits, read access, or physical sandbox isolation, and does not authorize merging.",
		};
		const resultBytes = Buffer.byteLength(
			JSON.stringify({
				content: [{ type: "text", text: JSON.stringify(tentativePayload) }],
			}),
			"utf8",
		);
		if (resultBytes > MAX_SCOPE_MCP_RESULT_BYTES) {
			return {
				status: "FUERA_DE_ALCANCE",
				reason: "LIMITE_EXCEDIDO",
				observation: buildScopeObservation(
					input,
					delegated.taskAnchor,
					"FUERA_DE_ALCANCE",
					"LIMITE_EXCEDIDO",
				),
			};
		}
		return tentativePayload;
	} catch (error) {
		if (error instanceof GitOperationError) {
			if (error.status === "FUERA_DE_ALCANCE") {
				return {
					status: "FUERA_DE_ALCANCE",
					reason: error.message,
					observation: buildScopeObservation(
						input,
						delegated.taskAnchor,
						"FUERA_DE_ALCANCE",
						error.message,
					),
				};
			}
			return { status: "ERROR", reason: error.message };
		}
		return { status: "ERROR", reason: "GIT_ERROR" };
	}
}

export function createScopeService(repoRoot: string): {
	verify(value: unknown): ScopeVerifyResult;
} {
	return {
		verify(value: unknown): ScopeVerifyResult {
			const input = scopeVerifyInput.parse(value);
			return verifyScope(repoRoot, input);
		},
	};
}
