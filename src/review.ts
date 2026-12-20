import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { devNull } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import * as z from "zod/v4";
import {
	audit,
	auditInput,
	delegate,
	delegateInput,
	digest,
	fragment,
	plan,
	planInput,
	TaskAnchorMismatchError,
} from "./core.js";

const MAX_TEXT = 2000;
const MAX_LIST = 32;
const MAX_FINDINGS = 64;
const GIT_MAX_BUFFER = 1024 * 1024;
const GIT_TIMEOUT_MS = 15_000;

const runId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const text = z.string().trim().min(1);
const exact = z.string().refine((value) => value.trim().length > 0);
const boundedText = text.max(MAX_TEXT);
const boundedExact = exact.max(MAX_TEXT);
const boundedQuote = z.string().max(MAX_TEXT);
const role = { role: z.literal("simplifier"), roleVersion: z.literal(1) };
const prepareMeta = {
	workId: planInput.shape.workId,
	baseSha: sha.describe(
		"Exact 40 lowercase hex SHA-1 Git commit for the old side (BASE), not a ref. Must exist locally and be an ancestor of headSha.",
	),
	headSha: sha.describe(
		"Exact 40 lowercase hex SHA-1 Git commit for the new side (HEAD), not a ref. Must exist locally.",
	),
};
const objectiveDescription =
	"The simplification objective for this Simplifier review (up to 2000 characters).";
const invariantsDescription =
	"At least one behavior or contract the Simplifier must preserve (up to 32 entries, 2000 characters each).";
const rulesDescription =
	"Additional review constraints (up to 32 entries, 2000 characters each). Use an empty array if none.";
const testRefsDescription =
	"Known test or verification references for the reviewer, not commands to execute (up to 32 entries, 2000 characters each). Use an empty array if none.";
export const reviewPrepareInput = z.strictObject({
	...prepareMeta,
	objective: text.describe(objectiveDescription),
	invariants: z
		.array(text)
		.min(1)
		.max(MAX_LIST)
		.describe(invariantsDescription),
	rules: z.array(text).max(MAX_LIST).describe(rulesDescription),
	testRefs: z.array(text).max(MAX_LIST).describe(testRefsDescription),
});
const manifestSchema = z.strictObject({
	schemaVersion: z.literal(1),
	...prepareMeta,
	objective: boundedText.describe(objectiveDescription),
	invariants: z
		.array(boundedText)
		.min(1)
		.max(MAX_LIST)
		.describe(invariantsDescription),
	rules: z.array(boundedText).max(MAX_LIST).describe(rulesDescription),
	testRefs: z.array(boundedText).max(MAX_LIST).describe(testRefsDescription),
	...role,
	changedPaths: z
		.array(boundedExact)
		.min(1)
		.max(16)
		.describe("Exact Git-relative paths in this prepared review."),
	diffSha256: digest.describe(
		"SHA-256 of the prepared unified diff, not the manifest revision.",
	),
});
type Manifest = z.infer<typeof manifestSchema>;
const finding = z.strictObject({
	path: boundedExact.describe("Exact Git-relative path from changedPaths."),
	side: z
		.enum(["BASE", "HEAD"])
		.describe("BASE for a removed line, HEAD for an added line."),
	line: z
		.int()
		.positive()
		.describe(
			"1-based line number on the specified side of the diff. The host verifies changed-line membership via scopeStatus; review_finalize checks exact blob line text.",
		),
	quote: boundedQuote.describe(
		"Exact line text without the diff marker (a trailing CR on CRLF lines is normalized on both sides; blank or whitespace-only lines are allowed). review_finalize verifies exact text at (path, side, line) in the commit blob; the host verifies it belongs to a changed diff line.",
	),
	maintenanceCost: boundedText.describe(
		"Concrete maintenance cost introduced or exposed by this change.",
	),
	proposal: boundedText.describe(
		"Specific simplification to consider; no edit is applied.",
	),
	preserve: boundedText.describe(
		"Behavior or contract the proposal must preserve.",
	),
	verification: boundedText.describe(
		"How a human or test could verify preserved behavior.",
	),
});
export const reviewFinalizeInput = z.strictObject({
	manifest: manifestSchema.describe(
		"Copy manifest unchanged from the LISTO result of review_prepare.",
	),
	binding: z
		.strictObject({
			contract: fragment,
			expectedTaskAnchor: digest.describe(
				"Exact task anchor from the prepared binding.",
			),
		})
		.describe(
			"Copy binding unchanged from the same LISTO result of review_prepare.",
		),
	expectedRunId: runId.describe(
		"Host-assigned ID for this run, 1–64 ASCII letters, digits, underscores or hyphens, starting alphanumeric. Correlate a provider ID in the host; do not pass it raw if incompatible.",
	),
	observation: z
		.strictObject({
			runId: runId.describe(
				"Host run ID correlated to the observed provider run.",
			),
			outcome: z
				.enum(["FINISHED", "FAILED", "CANCELLED", "UNKNOWN"])
				.describe(
					"Actual terminal outcome observed by the host. Final text alone does not prove FINISHED.",
				),
			scopeStatus: z
				.enum(["pass", "fail", "unknown"])
				.describe(
					"Host-declared check of review scope and exact changed lines in the retained diff (not independently recomputed by the MCP).",
				),
			taskAnchor: digest.describe(
				"Exact expectedTaskAnchor from the prepared binding.",
			),
			artifactRevision: digest.describe(
				"SHA-256 of the canonical prepared manifest JSON, not diffSha256. Use the digest in the binding task constraint review_manifest_sha256.",
			),
			reference: boundedText.describe(
				"Host evidence reference for the matched terminal event and scope check.",
			),
		})
		.nullable()
		.describe(
			"Required host-supplied observation (not authenticated by the MCP); pass explicit null if absent, never a claim from the worker.",
		),
	receipt: z
		.strictObject({
			runId: runId.describe("Host-assigned run ID given to the Simplifier."),
			taskAnchor: digest.describe(
				"Task anchor given to the Simplifier, from the prepared binding.",
			),
			diffSha256: digest.describe(
				"Prepared diff digest from manifest.diffSha256.",
			),
			...role,
			reviewedPaths: z
				.array(boundedExact)
				.max(MAX_LIST)
				.describe(
					"Exact reviewed paths. Closing requires coverage of all manifest.changedPaths.",
				),
			findings: z
				.array(finding)
				.max(MAX_FINDINGS)
				.describe(
					"Read-only Simplifier proposals (up to 64). An empty array is valid.",
				),
		})
		.nullable()
		.describe(
			"Required Simplifier receipt for this run; pass explicit null if absent.",
		),
});
type Finalize = z.infer<typeof reviewFinalizeInput>;
const hash = (value: string | Buffer) =>
	createHash("sha256").update(value).digest("hex");
// Zod builds a fresh object in schema order, independent of the incoming wire order.
const manifestHash = (value: Manifest) =>
	hash(JSON.stringify(manifestSchema.parse(value)));
const criterionId = "review_completed";
function taskFor(m: Manifest, revision: string) {
	return {
		id: "simplifier",
		goal: "Revisar simplificacion sin cambiar comportamiento",
		dependsOn: [],
		scope: {
			kind: "declared",
			namespace: "repo",
			read: m.changedPaths,
			write: [],
		},
		constraints: [`review_manifest_sha256:${revision}`],
		acceptance: [
			{
				id: criterionId,
				check: "Recibo valido y terminacion observada para esta revision",
			},
		],
	};
}
function bindManifest(m: Manifest) {
	const input = planInput.parse({
		workId: m.workId,
		objective: m.objective,
		tasks: [taskFor(m, manifestHash(m))],
	});
	const p = plan(input);
	const expectedTaskAnchor = p.taskAnchors.find(
		(t) => t.taskId === "simplifier",
	)?.anchor;
	if (!p.valid || !expectedTaskAnchor) throw new Error("contract");
	const contract = fragment.parse({
		workId: input.workId,
		objective: input.objective,
		task: input.tasks[0],
		contractRevision: p.contractRevision,
	});
	return { contract, expectedTaskAnchor };
}
function hasControlChar(value: string) {
	for (let i = 0; i < value.length; i += 1) {
		const code = value.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
}
function validPath(path: string) {
	return (
		path.trim() === path &&
		!hasControlChar(path) &&
		!/^(?:~|[a-zA-Z]:)/.test(path) &&
		!/[\\*?[\]]/.test(path) &&
		path
			.split("/")
			.every((part) => part !== "" && part !== "." && part !== "..")
	);
}
function matches(m: Manifest, revision: string, binding: Finalize["binding"]) {
	const { contract } = binding;
	if (
		m.workId !== contract.workId ||
		m.objective !== contract.objective ||
		!m.changedPaths.every(validPath) ||
		!isDeepStrictEqual(contract.task, taskFor(m, revision))
	)
		return false;
	try {
		const { scope } = delegate(delegateInput.parse(binding));
		return (
			scope.kind === "declared" && isDeepStrictEqual(scope.read, m.changedPaths)
		);
	} catch (error) {
		if (error instanceof TaskAnchorMismatchError) return false;
		throw error;
	}
}
class ReviewError extends Error {
	constructor(
		readonly status: "ERROR" | "FUERA_DE_ALCANCE" | "SIN_DIFF",
		reason: string,
	) {
		super(reason);
	}
}
function outside(reason: string): never {
	throw new ReviewError("FUERA_DE_ALCANCE", reason);
}
function failure(error: unknown) {
	return error instanceof ReviewError
		? { status: error.status, reason: error.message }
		: { status: "ERROR" as const, reason: "CONTRATO_INCONSISTENTE" };
}
function decode(bytes: Buffer) {
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			bytes,
		);
	} catch {
		return outside("ARCHIVO_NO_ADMITIDO");
	}
}
function gitReader(root: string, head: string) {
	if (!isAbsolute(root)) throw new ReviewError("ERROR", "REPO_INVALIDO");
	let cwd: string;
	try {
		cwd = realpathSync(root);
		if (!statSync(cwd).isDirectory()) throw new Error("not a directory");
	} catch {
		throw new ReviewError("ERROR", "REPO_INVALIDO");
	}
	const env = {
		PATH: process.env.PATH,
		SystemRoot: process.env.SystemRoot,
		LC_ALL: "C",
		GIT_ATTR_SOURCE: head,
		GIT_ATTR_NOSYSTEM: "1",
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: devNull,
		GIT_OPTIONAL_LOCKS: "0",
		GIT_TERMINAL_PROMPT: "0",
	};
	function git(args: string[], error = "GIT_ERROR", input?: string) {
		const r = spawnSync(
			"git",
			[
				"--no-lazy-fetch",
				"--no-replace-objects",
				"-c",
				`core.hooksPath=${devNull}`,
				"-c",
				"core.fsmonitor=false",
				"-c",
				`core.attributesFile=${devNull}`,
				...args,
			],
			{
				cwd,
				env,
				input,
				maxBuffer: GIT_MAX_BUFFER,
				timeout: GIT_TIMEOUT_MS,
				killSignal: "SIGKILL",
			},
		);
		if ((r.error as NodeJS.ErrnoException | undefined)?.code === "ENOBUFS")
			outside("LIMITE_EXCEDIDO");
		if (r.error || r.status === null)
			throw new ReviewError("ERROR", "GIT_ERROR");
		if (r.status === 1 && args[0] === "merge-base")
			outside("REVISION_NO_ADMITIDA");
		if (r.status !== 0) throw new ReviewError("ERROR", error);
		return r.stdout;
	}
	const top = git(["rev-parse", "--show-toplevel"], "REPO_INVALIDO")
		.toString()
		.replace(/\n$/, "");
	if (top !== cwd) throw new ReviewError("ERROR", "REPO_INVALIDO");
	return { cwd, git };
}
type Git = ReturnType<typeof gitReader>["git"];
function checkCommits(
	git: Git,
	base: string,
	head: string,
	finalizing: boolean,
) {
	const types = git(
		["cat-file", "--batch-check=%(objecttype)"],
		"GIT_ERROR",
		`${base}\n${head}\n`,
	).toString();
	if (types !== "commit\ncommit\n") {
		if (finalizing) throw new ReviewError("ERROR", "OBJETO_NO_DISPONIBLE");
		outside("REVISION_NO_ADMITIDA");
	}
}
function inventory(git: Git, raw: Buffer) {
	if (!raw.length) throw new ReviewError("SIN_DIFF", "DIFF_VACIO");
	const fields = decode(raw).split("\0");
	if (fields.pop() !== "" || fields.length % 2)
		throw new ReviewError("ERROR", "GIT_ERROR");
	if (fields.length > 32) outside("LIMITE_EXCEDIDO");
	const paths: string[] = [];
	const blobs = new Set<string>();
	for (let i = 0; i < fields.length; i += 2) {
		const path = fields[i + 1];
		const entry =
			/^:(\d{6}) (\d{6}) ([a-f0-9]{40}) ([a-f0-9]{40}) ([AMD])$/.exec(
				fields[i],
			);
		if (!entry) outside("ARCHIVO_NO_ADMITIDO");
		for (const side of [1, 2]) {
			if (entry[side] === "000000") continue;
			if (!["100644", "100755"].includes(entry[side]))
				outside("ARCHIVO_NO_ADMITIDO");
			blobs.add(entry[side + 2]);
		}
		if (!validPath(path)) outside("RUTA_NO_ADMITIDA");
		if (path.length > 2000) outside("LIMITE_EXCEDIDO");
		paths.push(path);
	}
	for (const oid of blobs) {
		if (
			decode(git(["cat-file", "blob", oid], "OBJETO_NO_DISPONIBLE")).includes(
				"\0",
			)
		)
			outside("ARCHIVO_NO_ADMITIDO");
	}
	return paths.sort();
}
function prepare(root: string, input: z.infer<typeof reviewPrepareInput>) {
	const { baseSha, headSha, objective, invariants, rules, testRefs } = input;
	if (
		[objective, ...invariants, ...rules, ...testRefs].some(
			(t) => t.length > MAX_TEXT,
		)
	)
		outside("LIMITE_EXCEDIDO");
	const { cwd, git } = gitReader(root, headSha);
	checkCommits(git, baseSha, headSha, false);
	git(["merge-base", "--is-ancestor", baseSha, headSha]);
	const attr = git(["rev-parse", "--git-path", "info/attributes"])
		.toString()
		.replace(/\n$/, "");
	let size: number | undefined;
	try {
		size = statSync(resolve(cwd, attr), { throwIfNoEntry: false })?.size;
	} catch {
		throw new ReviewError("ERROR", "GIT_ERROR");
	}
	if (size) outside("ATRIBUTOS_LOCALES_NO_ADMITIDOS");
	const diffArgs = [
		"diff",
		"--no-ext-diff",
		"--no-textconv",
		"--no-color",
		"--ignore-submodules=none",
		"--no-relative",
		"--no-renames",
		`-O${devNull}`,
	];
	const range = [baseSha, headSha, "--"];
	const changedPaths = inventory(
		git,
		git([...diffArgs, "--raw", "-z", "--no-abbrev", ...range]),
	);
	const bytes = git([
		"-c",
		"core.bigFileThreshold=512m",
		"-c",
		"core.quotePath=true",
		"-c",
		"diff.suppressBlankEmpty=false",
		...diffArgs,
		"--full-index",
		"--no-indent-heuristic",
		"--diff-algorithm=myers",
		"--unified=3",
		"--inter-hunk-context=0",
		"--src-prefix=a/",
		"--dst-prefix=b/",
		...range,
	]);
	const diff = decode(bytes);
	if (!diff || diff.includes("\0") || /^Binary files .* differ$/m.test(diff))
		outside("ARCHIVO_NO_ADMITIDO");
	const manifest = manifestSchema.parse({
		schemaVersion: 1,
		...input,
		role: "simplifier",
		roleVersion: 1,
		changedPaths,
		diffSha256: hash(bytes),
	});
	return {
		status: "LISTO" as const,
		manifest,
		diff,
		binding: bindManifest(manifest),
	};
}
type BlobLine = { text: string; crlf: boolean };
function splitBlobLines(blob: string): BlobLine[] {
	if (blob.length === 0) return [];
	const hasTrailingLf = blob.endsWith("\n");
	const raw = (hasTrailingLf ? blob.slice(0, -1) : blob).split("\n");
	return raw.map((line, index) => {
		const followedByLf = index < raw.length - 1 || hasTrailingLf;
		const crlf = followedByLf && line.endsWith("\r");
		return { text: crlf ? line.slice(0, -1) : line, crlf };
	});
}
function evidence(
	root: string,
	m: Manifest,
	findings: z.infer<typeof finding>[],
) {
	const { git } = gitReader(root, m.headSha);
	checkCommits(git, m.baseSha, m.headSha, true);
	const blobs = new Map<string, BlobLine[]>();
	for (const f of findings) {
		if (!m.changedPaths.includes(f.path)) return false;
		const commit = f.side === "BASE" ? m.baseSha : m.headSha;
		const key = `${commit}\0${f.path}`;
		let lines = blobs.get(key);
		if (lines === undefined) {
			const entry = git(
				["--literal-pathspecs", "ls-tree", "-z", commit, "--", f.path],
				"OBJETO_NO_DISPONIBLE",
			);
			if (!entry.length) return false;
			const oid = /^100(?:644|755) blob ([a-f0-9]{40})\t/.exec(
				decode(entry),
			)?.[1];
			if (!oid) return false;
			const blob = decode(
				git(["cat-file", "blob", oid], "OBJETO_NO_DISPONIBLE"),
			);
			if (blob.includes("\0")) return false;
			lines = splitBlobLines(blob);
			blobs.set(key, lines);
		}
		const lineEntry = lines[f.line - 1];
		if (lineEntry === undefined) return false;
		const quote = lineEntry.crlf ? f.quote.replace(/\r$/, "") : f.quote;
		if (lineEntry.text !== quote) return false;
	}
	return true;
}
const incomplete = (reason: string) => ({
	status: "INCOMPLETO" as const,
	reason,
});
const stale = (reason: string) => ({ status: "OBSOLETO" as const, reason });
function finalize(root: string, input: Finalize) {
	const {
		manifest: m,
		binding,
		observation: o,
		receipt: r,
		expectedRunId,
	} = input;
	const revision = manifestHash(m);
	if (!matches(m, revision, binding)) return stale("PAQUETE_DISTINTO");
	if (!o || !r) return incomplete("TERMINACION_NO_ACREDITADA");
	if (
		[o, r].some(
			(x) =>
				x.runId !== expectedRunId ||
				x.taskAnchor !== binding.expectedTaskAnchor,
		) ||
		r.diffSha256 !== m.diffSha256 ||
		o.artifactRevision !== revision
	)
		return stale("RECIBO_DISTINTO");
	if (o.outcome !== "FINISHED") return incomplete("TERMINACION_NO_ACREDITADA");
	if (!isDeepStrictEqual([...r.reviewedPaths].sort(), m.changedPaths))
		return incomplete("COBERTURA_INVALIDA");
	if (o.scopeStatus !== "pass") return incomplete("ALCANCE_NO_ACREDITADO");
	if (!evidence(root, m, r.findings)) return incomplete("EVIDENCIA_INVALIDA");
	const report = {
		criterionId,
		sourceId: "host",
		sourceKind: "host_observation",
		taskAnchor: o.taskAnchor,
		artifactRevision: o.artifactRevision,
		reference: o.reference,
		status: "pass",
	};
	const { status: auditStatus } = audit(
		auditInput.parse({
			...binding,
			reports: [report],
			expectedRevisions: [{ criterionId, artifactRevision: revision }],
		}),
	);
	if (auditStatus !== "reported_pass")
		return { ...incomplete("AUDITORIA_NO_CONCLUYENTE"), auditStatus };
	return {
		status: r.findings.length
			? ("CON_PROPUESTAS" as const)
			: ("SIN_PROPUESTAS" as const),
		findings: r.findings,
		auditStatus,
	};
}
export function createReviewService(repoRoot: string) {
	return {
		prepare(value: unknown) {
			const input = reviewPrepareInput.parse(value);
			try {
				return prepare(repoRoot, input);
			} catch (error) {
				return failure(error);
			}
		},
		finalize(value: unknown) {
			const input = reviewFinalizeInput.parse(value);
			try {
				return finalize(repoRoot, input);
			} catch (error) {
				return failure(error);
			}
		},
	};
}
