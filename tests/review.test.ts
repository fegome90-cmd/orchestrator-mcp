import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, type TestContext, test } from "node:test";
import {
	auditInput,
	delegate,
	delegateInput,
	fragment,
	plan,
	planInput,
	TaskAnchorMismatchError,
} from "../src/core.js";
import {
	createReviewService,
	reviewFinalizeInput,
	reviewPrepareInput,
} from "../src/review.js";

function isolatedGitEnv(homeDir: string): NodeJS.ProcessEnv {
	return {
		PATH: process.env.PATH,
		SystemRoot: process.env.SystemRoot,
		HOME: homeDir,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: join(homeDir, "empty-git-config"),
	};
}
function assertMinGitVersion() {
	const raw = execFileSync("git", ["--version"], {
		encoding: "utf8",
		env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
	}).trim();
	const match = /^git version (\d+)\.(\d+)/.exec(raw);
	const major = Number(match?.[1] ?? 0);
	const minor = Number(match?.[2] ?? 0);
	if (major < 2 || (major === 2 && minor < 45)) {
		throw new Error(
			`Git >= 2.45.0 is required for --no-lazy-fetch in review tests (found: ${raw})`,
		);
	}
}
before(() => assertMinGitVersion());

function fixture(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "simplifier-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const env = isolatedGitEnv(dir);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, env, encoding: "utf8" }).trim();
	git("init", "-q", "--template=", "--object-format=sha1");
	mkdirSync(join(dir, ".git", "info"), { recursive: true });
	const write = (path: string, data: string | Buffer) =>
		writeFileSync(join(dir, path), data);
	function commit() {
		git("add", "-A");
		git(
			"-c",
			"user.name=Fixture",
			"-c",
			"user.email=fixture@example.invalid",
			"commit",
			"-qm",
			"fixture",
		);
		return git("rev-parse", "HEAD");
	}
	const middle = "  // gap\n".repeat(9);
	write(
		"score.ts",
		`function score(x: boolean) {\n  return 0;\n}\n${middle}// old\n`,
	);
	write("labels.ts", "function labels(x: boolean) {\n  return 'no';\n}\n");
	const baseSha = commit();
	write(
		"score.ts",
		`function score(x: boolean) {\n  if (x) return 1;\n  return 1;\n}\n${middle}// new\n`,
	);
	write(
		"labels.ts",
		"function labels(x: boolean) {\n  if (x) return 'yes';\n  return 'no';\n}\n",
	);
	const headSha = commit();
	const input = {
		workId: "pilot",
		baseSha,
		headSha,
		objective: " Shorten ",
		invariants: [" Preserve "],
		rules: [],
		testRefs: [],
	};
	const service = createReviewService(dir);
	const result = service.prepare(input);
	assert.equal(result.status, "LISTO", JSON.stringify(result));
	const { binding, manifest, diff } = result;
	const runId = "run1";
	const taskAnchor = binding.expectedTaskAnchor;
	const artifactRevision = createHash("sha256")
		.update(JSON.stringify(manifest))
		.digest("hex");
	const observation = {
		runId,
		taskAnchor,
		artifactRevision,
		reference: "fixture",
		outcome: "FINISHED",
		scopeStatus: "pass",
	};
	const receipt = {
		runId,
		taskAnchor,
		diffSha256: manifest.diffSha256,
		role: "simplifier",
		roleVersion: 1,
		reviewedPaths: ["score.ts", "labels.ts"],
		findings: [],
	};
	const packet = {
		manifest,
		binding,
		expectedRunId: runId,
		observation,
		receipt,
	};
	return { dir, git, write, commit, input, packet, diff, ...service };
}
const foreign = "0".repeat(64);
const proposal = {
	path: "score.ts",
	side: "HEAD",
	line: 2,
	quote: "  if (x) return 1;",
	maintenanceCost: "duplicate",
	proposal: "remove branch",
	preserve: "always returns 1",
	verification: "test both cases",
};

test("T2: pinned bytes, inherited diff settings and local attributes", (t) => {
	const { dir, git, write, input, packet, diff, prepare } = fixture(t);
	const { manifest } = packet;
	assert.deepEqual(createReviewService(join(dir, "score.ts")).prepare(input), {
		status: "ERROR",
		reason: "REPO_INVALIDO",
	});
	assert.deepEqual(manifest.changedPaths, ["labels.ts", "score.ts"]);
	assert.equal(manifest.objective, "Shorten");
	assert.equal(
		manifest.diffSha256,
		createHash("sha256").update(diff).digest("hex"),
	);
	assert.equal(diff.match(/^@@/gm)?.length, 3);
	write("score.ts", "local");
	git("add", "score.ts");
	write(".gitattributes", "score.ts -diff\n");
	write("order", "score.ts\nlabels.ts\n");
	git("config", "diff.orderFile", join(dir, "order"));
	git("config", "diff.interHunkContext", "20");
	assert.deepEqual(prepare(input), {
		status: "LISTO",
		binding: packet.binding,
		manifest,
		diff,
	});
	assert.deepEqual(prepare({ ...input, headSha: input.baseSha }), {
		status: "SIN_DIFF",
		reason: "DIFF_VACIO",
	});
	for (const headSha of ["0".repeat(40), git("rev-parse", "HEAD:score.ts")]) {
		assert.deepEqual(prepare({ ...input, headSha }), {
			status: "FUERA_DE_ALCANCE",
			reason: "REVISION_NO_ADMITIDA",
		});
	}
	assert.deepEqual(
		prepare({ ...input, headSha: input.baseSha, baseSha: input.headSha }),
		{ status: "FUERA_DE_ALCANCE", reason: "REVISION_NO_ADMITIDA" },
	);
	write(".git/info/attributes", "score.ts -diff\n");
	assert.deepEqual(prepare(input), {
		status: "FUERA_DE_ALCANCE",
		reason: "ATRIBUTOS_LOCALES_NO_ADMITIDOS",
	});
});
test("T2: two checkouts keep the review packet stable across local Git formatting", async (t) => {
	const { dir, git, write, commit, input, prepare } = fixture(t);
	write("café.ts", "export const label = 'café';\n\nexport const score = 1;\n");
	const baseSha = commit();
	write("café.ts", "export const label = 'café';\n\nexport const score = 2;\n");
	const headSha = commit();
	const reviewInput = { ...input, baseSha, headSha };

	const otherRoot = mkdtempSync(join(tmpdir(), "simplifier-clone-"));
	t.after(() => rmSync(otherRoot, { recursive: true, force: true }));
	const other = join(otherRoot, "checkout");
	const otherEnv = isolatedGitEnv(otherRoot);
	execFileSync("git", ["clone", "-q", "--no-local", dir, other], {
		env: otherEnv,
	});
	git("config", "core.abbrev", "7");
	git("config", "core.quotePath", "true");
	git("config", "diff.suppressBlankEmpty", "false");

	const first = prepare(reviewInput);
	assert.equal(first.status, "LISTO");
	assert.deepEqual(first.manifest.changedPaths, ["café.ts"]);
	assert.match(first.diff, /^index [a-f0-9]{40}\.\.[a-f0-9]{40} /m);

	for (const [name, abbrev, quotePath, blankEmpty] of [
		["core.abbrev", "12", "true", "false"],
		["core.quotePath", "7", "false", "false"],
		["diff.suppressBlankEmpty", "7", "true", "true"],
		["combined", "12", "false", "true"],
	] as const) {
		await t.test(name, () => {
			for (const [key, value] of [
				["core.abbrev", abbrev],
				["core.quotePath", quotePath],
				["diff.suppressBlankEmpty", blankEmpty],
			]) {
				execFileSync("git", ["-C", other, "config", key, value], {
					env: otherEnv,
				});
			}
			const second = createReviewService(other).prepare(reviewInput);
			assert.equal(second.status, "LISTO");
			assert.equal(second.diff, first.diff);
			assert.equal(second.manifest.diffSha256, first.manifest.diffSha256);
			assert.equal(
				second.binding.expectedTaskAnchor,
				first.binding.expectedTaskAnchor,
			);
		});
	}
	await t.test("core.bigFileThreshold", () => {
		execFileSync("git", ["-C", other, "config", "core.bigFileThreshold", "1"], {
			env: otherEnv,
		});
		const second = createReviewService(other).prepare(reviewInput);
		assert.equal(second.status, "LISTO");
		assert.equal(second.diff, first.diff);
		assert.equal(second.manifest.diffSha256, first.manifest.diffSha256);
		assert.equal(
			second.binding.expectedTaskAnchor,
			first.binding.expectedTaskAnchor,
		);
	});
});
test("T2: gitlink remains visible with ignoreSubmodules=all", (t) => {
	const { write, git, input, prepare } = fixture(t);
	git("config", "diff.ignoreSubmodules", "all");
	git(
		"update-index",
		"--add",
		"--cacheinfo",
		"160000",
		input.headSha,
		"vendor",
	);
	write("file", "delta");
	git("add", "file");
	git(
		"-c",
		"user.name=Fixture",
		"-c",
		"user.email=fixture@example.invalid",
		"commit",
		"-qm",
		"fixture",
	);
	assert.deepEqual(prepare({ ...input, headSha: git("rev-parse", "HEAD") }), {
		status: "FUERA_DE_ALCANCE",
		reason: "ARCHIVO_NO_ADMITIDO",
	});
});
for (const [path, reason] of [
	["binary", "ARCHIVO_NO_ADMITIDO"],
	["link", "ARCHIVO_NO_ADMITIDO"],
	["bad-name", "ARCHIVO_NO_ADMITIDO"],
	["invalid-utf8", "ARCHIVO_NO_ADMITIDO"],
	["src/[id].ts", "RUTA_NO_ADMITIDA"],
	[" space", "RUTA_NO_ADMITIDA"],
	["space ", "RUTA_NO_ADMITIDA"],
	["large", "LIMITE_EXCEDIDO"],
] as const) {
	test(`T2/T3: ${path}`, (t) => {
		const { dir, write, prepare, input, commit } = fixture(t);
		mkdirSync(join(dir, "src"));
		if (path === "bad-name") {
			// APFS rejects non-UTF-8 names; put the same bytes directly in Git.
			const git = (args: string[], stdin?: Buffer | string) =>
				execFileSync("git", args, {
					cwd: dir,
					env: isolatedGitEnv(dir),
					encoding: "utf8",
					input: stdin,
				}).trim();
			const blob = git(["hash-object", "-w", "--stdin"], "ok");
			git(
				["update-index", "-z", "--index-info"],
				Buffer.concat([Buffer.from(`100644 ${blob}\t`), Buffer.from([255, 0])]),
			);
			const tree = git(["write-tree"]);
			const headSha = git([
				"-c",
				"user.name=Fixture",
				"-c",
				"user.email=fixture@example.invalid",
				"commit-tree",
				tree,
				"-p",
				input.headSha,
				"-m",
				"invalid UTF-8 fixture",
			]);
			assert.deepEqual(prepare({ ...input, headSha }), {
				status: "FUERA_DE_ALCANCE",
				reason,
			});
			return;
		}
		if (path === "link") symlinkSync("score.ts", join(dir, path));
		else if (path === "binary") write(path, "x\0y");
		else if (path === "invalid-utf8") write(path, Buffer.from([255]));
		else if (path === "large") write(path, "A".repeat(1024 * 1024 + 1));
		else write(path, "ok");
		assert.deepEqual(prepare({ ...input, headSha: commit() }), {
			status: "FUERA_DE_ALCANCE",
			reason,
		});
	});
}
test("T3: 16 vs 17, Unicode, text limits and strict schema", (t) => {
	const { write, prepare, input, commit } = fixture(t);
	for (let i = 0; i < 14; i++) write(`diseño${i}`, "si");
	const ready = prepare({ ...input, headSha: commit() });
	assert.equal(ready.status, "LISTO");
	assert.equal(ready.manifest.changedPaths.length, 16);
	assert.ok(ready.manifest.changedPaths.includes("diseño1"));
	write("extra", "x");
	const limit = { status: "FUERA_DE_ALCANCE", reason: "LIMITE_EXCEDIDO" };
	assert.deepEqual(prepare({ ...input, headSha: commit() }), limit);
	assert.deepEqual(prepare({ ...input, objective: "x".repeat(2001) }), limit);
	for (const change of [
		{ repo: "." },
		{ headSha: "HEAD" },
		{ invariants: [] },
		{ rules: [false] },
	])
		assert.throws(() => prepare({ ...input, ...change }));
});
test("T4: canonical keys, different package vs stale report", (t) => {
	const { packet, finalize } = fixture(t);
	const { binding, manifest, observation } = packet;
	const { contract } = binding;
	const { task } = contract;
	const reversed = Object.fromEntries(Object.entries(manifest).reverse());
	assert.equal(
		finalize({ ...packet, manifest: reversed }).status,
		"SIN_PROPUESTAS",
	);
	for (const change of [
		{ manifest: { ...manifest, rules: ["new"] } },
		{ binding: { ...binding, expectedTaskAnchor: foreign } },
		...[
			{ goal: "change" },
			{ scope: { ...task.scope, namespace: "other" } },
		].map((edit) => ({
			binding: {
				...binding,
				contract: { ...contract, task: { ...task, ...edit } },
			},
		})),
	])
		assert.deepEqual(finalize({ ...packet, ...change }), {
			status: "OBSOLETO",
			reason: "PAQUETE_DISTINTO",
		});
	assert.deepEqual(
		finalize({
			...packet,
			observation: { ...observation, taskAnchor: foreign },
		}),
		{ status: "OBSOLETO", reason: "RECIBO_DISTINTO" },
	);
});
test("T5: absence, termination, scope and separate runs", (t) => {
	const { packet, finalize } = fixture(t);
	const { observation, receipt } = packet;
	for (const change of [
		{ receipt: undefined },
		{ observation: undefined },
		{ expectedRunId: " x" },
		{ receipt: { ...receipt, extra: true } },
		{ observation: { ...observation, runId: "x " } },
	]) {
		assert.equal(
			reviewFinalizeInput.safeParse({ ...packet, ...change }).success,
			false,
		);
	}
	for (const change of [
		{ observation: null },
		{ receipt: null },
		...["FAILED", "CANCELLED", "UNKNOWN"].map((outcome) => ({
			observation: { ...observation, outcome },
		})),
	]) {
		assert.deepEqual(finalize({ ...packet, ...change }), {
			status: "INCOMPLETO",
			reason: "TERMINACION_NO_ACREDITADA",
		});
	}
	for (const scopeStatus of ["fail", "unknown"])
		assert.deepEqual(
			finalize({ ...packet, observation: { ...observation, scopeStatus } }),
			{ status: "INCOMPLETO", reason: "ALCANCE_NO_ACREDITADO" },
		);
	for (const change of [
		{ expectedRunId: "run2" },
		{ observation: { ...observation, runId: "run2" } },
		{ observation: { ...observation, artifactRevision: foreign } },
		...[
			{ runId: "run2" },
			{ diffSha256: foreign },
			{ taskAnchor: foreign },
		].map((edit) => ({ receipt: { ...receipt, ...edit } })),
	]) {
		assert.deepEqual(finalize({ ...packet, ...change }), {
			status: "OBSOLETO",
			reason: "RECIBO_DISTINTO",
		});
	}
	// Force an inconclusive core assessment at the audit boundary, not a real host run.
	const parse = auditInput.parse.bind(auditInput);
	t.mock.method(auditInput, "parse", (value: unknown) => ({
		...parse(value),
		reports: [],
	}));
	assert.deepEqual(finalize(packet), {
		status: "INCOMPLETO",
		reason: "AUDITORIA_NO_CONCLUYENTE",
		auditStatus: "needs_review",
	});
});
test("T6: exact primary evidence on both sides, coverage and distinct proposals", (t) => {
	const { packet, finalize, diff } = fixture(t);
	const { receipt, observation } = packet;
	assert.match(diff, /^\+ {2}if \(x\) return 1;$/m);
	assert.match(diff, /^- {2}return 0;$/m);
	const findings = [
		proposal,
		{ ...proposal, proposal: "second" },
		{ ...proposal, side: "BASE", quote: "  return 0;" },
	];
	assert.deepEqual(finalize({ ...packet, receipt: { ...receipt, findings } }), {
		status: "CON_PROPUESTAS",
		findings,
		auditStatus: "reported_pass",
	});
	assert.deepEqual(finalize(packet), {
		status: "SIN_PROPUESTAS",
		findings: [],
		auditStatus: "reported_pass",
	});
	for (const reviewedPaths of [
		["score.ts"],
		["score.ts", "score.ts"],
		[...receipt.reviewedPaths, "extra"],
	]) {
		assert.deepEqual(
			finalize({ ...packet, receipt: { ...receipt, reviewedPaths } }),
			{ status: "INCOMPLETO", reason: "COBERTURA_INVALIDA" },
		);
	}
	for (const change of [
		{ quote: proposal.quote.trim() },
		{ line: 400 },
		{ path: "foreign" },
		{ side: "BASE" },
	]) {
		assert.deepEqual(
			finalize({
				...packet,
				receipt: { ...receipt, findings: [{ ...proposal, ...change }] },
			}),
			{ status: "INCOMPLETO", reason: "EVIDENCIA_INVALIDA" },
		);
	}
	assert.deepEqual(
		finalize({
			...packet,
			observation: { ...observation, scopeStatus: "fail" },
			receipt: {
				...receipt,
				findings: [
					{ ...proposal, line: 1, quote: "function score(x: boolean) {" },
				],
			},
		}),
		{ status: "INCOMPLETO", reason: "ALCANCE_NO_ACREDITADO" },
	);
});
test("T6: unavailable objects, even with empty findings for missing commit", (t) => {
	const { packet, finalize, dir, git, prepare, input } = fixture(t);
	function hide(oid: string) {
		const file = join(dir, ".git", "objects", oid.slice(0, 2), oid.slice(2));
		renameSync(file, `${file}.away`);
	}
	const missing = { status: "ERROR", reason: "OBJETO_NO_DISPONIBLE" };
	hide(git("rev-parse", "HEAD:score.ts"));
	assert.deepEqual(prepare(input), missing);
	assert.deepEqual(
		finalize({
			...packet,
			receipt: { ...packet.receipt, findings: [proposal] },
		}),
		missing,
	);
	hide(input.baseSha);
	assert.deepEqual(finalize(packet), missing);
});
test("T3/hardening: control characters in path and symlinked repo attributes", (t) => {
	const { dir, write, prepare, input } = fixture(t);
	const gitRaw = (args: string[], stdin?: Buffer | string) =>
		execFileSync("git", args, {
			cwd: dir,
			env: isolatedGitEnv(dir),
			encoding: "utf8",
			input: stdin,
		}).trim();
	const blob = gitRaw(["hash-object", "-w", "--stdin"], "ok");
	gitRaw(
		["update-index", "-z", "--index-info"],
		Buffer.from(`100644 ${blob}\tsrc/tab\tfile.ts\0`),
	);
	const tree = gitRaw(["write-tree"]);
	const headSha = gitRaw([
		"-c",
		"user.name=Fixture",
		"-c",
		"user.email=fixture@example.invalid",
		"commit-tree",
		tree,
		"-p",
		input.headSha,
		"-m",
		"tab path",
	]);
	assert.deepEqual(prepare({ ...input, headSha }), {
		status: "FUERA_DE_ALCANCE",
		reason: "RUTA_NO_ADMITIDA",
	});
	const linkRoot = mkdtempSync(join(tmpdir(), "simplifier-link-"));
	t.after(() => rmSync(linkRoot, { recursive: true, force: true }));
	const repoLink = join(linkRoot, "repo");
	symlinkSync(dir, repoLink, "junction");
	write(".git/info/attributes", "score.ts -diff\n");
	assert.deepEqual(createReviewService(repoLink).prepare(input), {
		status: "FUERA_DE_ALCANCE",
		reason: "ATRIBUTOS_LOCALES_NO_ADMITIDOS",
	});
});
test("T3/hardening: Zod bounds on review inputs, manifest and receipt", (t) => {
	const { input, packet, prepare } = fixture(t);
	const overList = Array.from({ length: 33 }, (_, i) => `item-${i}`);
	for (const badPrepare of [
		{ ...input, invariants: overList },
		{ ...input, rules: overList },
		{ ...input, testRefs: overList },
	]) {
		assert.equal(reviewPrepareInput.safeParse(badPrepare).success, false);
	}
	assert.deepEqual(prepare({ ...input, objective: "x".repeat(2001) }), {
		status: "FUERA_DE_ALCANCE",
		reason: "LIMITE_EXCEDIDO",
	});
	const overFindings = Array.from({ length: 65 }, (_, i) => ({
		...proposal,
		proposal: `proposal-${i}`,
	}));
	for (const badFinalize of [
		{
			...packet,
			manifest: { ...packet.manifest, objective: "x".repeat(2001) },
		},
		{
			...packet,
			receipt: { ...packet.receipt, reviewedPaths: overList },
		},
		{
			...packet,
			receipt: { ...packet.receipt, findings: overFindings },
		},
		{
			...packet,
			receipt: {
				...packet.receipt,
				findings: [{ ...proposal, proposal: "x".repeat(2001) }],
			},
		},
	]) {
		assert.equal(reviewFinalizeInput.safeParse(badFinalize).success, false);
	}
	assert.throws(
		() =>
			delegate(
				delegateInput.parse({
					...packet.binding,
					expectedTaskAnchor: foreign,
				}),
			),
		(error: unknown) =>
			error instanceof TaskAnchorMismatchError &&
			error.message === "Task contract does not match supplied anchor",
	);
});
test("T6/hardening: context-line boundary relies on scopeStatus and rejects NUL blobs", (t) => {
	const { write, commit, packet, finalize } = fixture(t);
	const { observation, receipt } = packet;
	const contextFinding = {
		...proposal,
		line: 1,
		quote: "function score(x: boolean) {",
	};
	assert.deepEqual(
		finalize({
			...packet,
			receipt: { ...receipt, findings: [contextFinding, proposal] },
		}),
		{
			status: "CON_PROPUESTAS",
			findings: [contextFinding, proposal],
			auditStatus: "reported_pass",
		},
	);
	assert.deepEqual(
		finalize({
			...packet,
			observation: { ...observation, scopeStatus: "fail" },
			receipt: { ...receipt, findings: [contextFinding] },
		}),
		{ status: "INCOMPLETO", reason: "ALCANCE_NO_ACREDITADO" },
	);
	write("nul.ts", "line1\n\0line2\n");
	const nulHeadSha = commit();
	const nulManifest = {
		schemaVersion: 1 as const,
		workId: packet.manifest.workId,
		baseSha: packet.manifest.baseSha,
		headSha: nulHeadSha,
		objective: packet.manifest.objective,
		invariants: packet.manifest.invariants,
		rules: packet.manifest.rules,
		testRefs: packet.manifest.testRefs,
		role: "simplifier" as const,
		roleVersion: 1 as const,
		changedPaths: ["nul.ts"],
		diffSha256: foreign,
	};
	const revision = createHash("sha256")
		.update(JSON.stringify(nulManifest))
		.digest("hex");
	const p = plan(
		planInput.parse({
			workId: nulManifest.workId,
			objective: nulManifest.objective,
			tasks: [
				{
					id: "simplifier",
					goal: "Revisar simplificacion sin cambiar comportamiento",
					dependsOn: [],
					scope: {
						kind: "declared",
						namespace: "repo",
						read: ["nul.ts"],
						write: [],
					},
					constraints: [`review_manifest_sha256:${revision}`],
					acceptance: [
						{
							id: "review_completed",
							check: "Recibo valido y terminacion observada para esta revision",
						},
					],
				},
			],
		}),
	);
	const taskAnchor = p.taskAnchors[0]?.anchor;
	assert.ok(taskAnchor);
	const nulContract = fragment.parse({
		workId: nulManifest.workId,
		objective: nulManifest.objective,
		contractRevision: p.contractRevision,
		task: {
			id: "simplifier",
			goal: "Revisar simplificacion sin cambiar comportamiento",
			dependsOn: [],
			scope: {
				kind: "declared",
				namespace: "repo",
				read: ["nul.ts"],
				write: [],
			},
			constraints: [`review_manifest_sha256:${revision}`],
			acceptance: [
				{
					id: "review_completed",
					check: "Recibo valido y terminacion observada para esta revision",
				},
			],
		},
	});
	assert.deepEqual(
		finalize({
			manifest: nulManifest,
			binding: { contract: nulContract, expectedTaskAnchor: taskAnchor },
			expectedRunId: packet.expectedRunId,
			observation: {
				...observation,
				taskAnchor,
				artifactRevision: revision,
			},
			receipt: {
				...receipt,
				taskAnchor,
				diffSha256: foreign,
				reviewedPaths: ["nul.ts"],
				findings: [
					{
						...proposal,
						path: "nul.ts",
						line: 1,
						quote: "line1",
					},
				],
			},
		}),
		{ status: "INCOMPLETO", reason: "EVIDENCIA_INVALIDA" },
	);
});
test("T6/hardening: blank, whitespace-only, trailing-LF and CRLF quotes", (t) => {
	const { write, commit, input, prepare, finalize } = fixture(t);
	write("ws.ts", "keep\nold\r\n");
	const baseSha = commit();
	write("ws.ts", "keep\n\n   \nnew\r\n");
	const headSha = commit();
	const prepared = prepare({ ...input, baseSha, headSha });
	assert.equal(prepared.status, "LISTO");
	assert.deepEqual(prepared.manifest.changedPaths, ["ws.ts"]);
	const runId = "ws-run";
	const taskAnchor = prepared.binding.expectedTaskAnchor;
	const packet = {
		manifest: prepared.manifest,
		binding: prepared.binding,
		expectedRunId: runId,
		observation: {
			runId,
			taskAnchor,
			artifactRevision: createHash("sha256")
				.update(JSON.stringify(prepared.manifest))
				.digest("hex"),
			reference: "fixture",
			outcome: "FINISHED",
			scopeStatus: "pass",
		},
		receipt: {
			runId,
			taskAnchor,
			diffSha256: prepared.manifest.diffSha256,
			role: "simplifier",
			roleVersion: 1,
			reviewedPaths: ["ws.ts"],
			findings: [] as Array<typeof proposal>,
		},
	};
	const wsFinding = (line: number, quote: string) => ({
		...proposal,
		path: "ws.ts",
		side: "HEAD" as const,
		line,
		quote,
	});
	const validFindings = [
		wsFinding(2, ""),
		wsFinding(3, "   "),
		wsFinding(4, "new"),
		wsFinding(4, "new\r"),
	];
	assert.deepEqual(
		finalize({
			...packet,
			receipt: { ...packet.receipt, findings: validFindings },
		}),
		{
			status: "CON_PROPUESTAS",
			findings: validFindings,
			auditStatus: "reported_pass",
		},
	);
	for (const bad of [wsFinding(5, ""), wsFinding(1, "keep\r")]) {
		assert.deepEqual(
			finalize({
				...packet,
				receipt: { ...packet.receipt, findings: [bad] },
			}),
			{ status: "INCOMPLETO", reason: "EVIDENCIA_INVALIDA" },
		);
	}
});
