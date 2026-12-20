import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, type TestContext, test } from "node:test";
import { fragment, plan, planInput } from "../src/core.js";
import { createReviewService } from "../src/review.js";
import { createScopeService, verifyScope } from "../src/scope.js";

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
			`Git >= 2.45.0 is required for --no-lazy-fetch in scope tests (found: ${raw})`,
		);
	}
}

before(() => assertMinGitVersion());

function makeRepo(t: TestContext, objectFormat: "sha1" | "sha256" = "sha1") {
	const dir = mkdtempSync(join(tmpdir(), "scope-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const env = isolatedGitEnv(dir);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, env, encoding: "utf8" }).trim();
	const gitBuf = (args: string[], input?: string | Buffer) =>
		execFileSync("git", args, { cwd: dir, env, input }).toString("utf8").trim();
	git("init", "-q", "--template=", `--object-format=${objectFormat}`);
	mkdirSync(join(dir, ".git", "info"), { recursive: true });
	const identity = [
		"-c",
		"user.name=Fixture",
		"-c",
		"user.email=fixture@example.invalid",
	];
	function commitFiles(files: Record<string, string | Buffer>, msg = "commit") {
		for (const [rel, content] of Object.entries(files)) {
			const full = join(dir, rel);
			mkdirSync(join(full, ".."), { recursive: true });
			writeFileSync(full, content);
			git("add", "--", rel);
		}
		git(...identity, "commit", "-qm", msg);
		return git("rev-parse", "HEAD");
	}
	function commitRawEntries(
		parent: string,
		entries: Array<{ path: string; oid: string; mode?: string }>,
		msg = "raw commit",
	) {
		const indexFile = join(dir, ".git", "tmp-scope-index");
		const idxEnv = { ...env, GIT_INDEX_FILE: indexFile };
		rmSync(indexFile, { force: true });
		execFileSync("git", ["read-tree", parent], { cwd: dir, env: idxEnv });
		const indexInfo = entries
			.map((e) => `${e.mode ?? "100644"} ${e.oid}\t${e.path}\0`)
			.join("");
		execFileSync("git", ["update-index", "-z", "--index-info"], {
			cwd: dir,
			env: idxEnv,
			input: indexInfo,
		});
		const tree = execFileSync("git", ["write-tree"], {
			cwd: dir,
			env: idxEnv,
			encoding: "utf8",
		}).trim();
		rmSync(indexFile, { force: true });
		return gitBuf([...identity, "commit-tree", tree, "-p", parent, "-m", msg]);
	}
	function commitAll(msg = "commit all") {
		git("add", "-A");
		git(...identity, "commit", "-qm", msg);
		return git("rev-parse", "HEAD");
	}
	function blobOid(content: string | Buffer) {
		return gitBuf(["hash-object", "-w", "--stdin"], content);
	}
	return {
		dir,
		env,
		git,
		gitBuf,
		identity,
		commitFiles,
		commitRawEntries,
		commitAll,
		blobOid,
	};
}

function buildBinding(
	scope:
		| { kind: "declared"; namespace: string; read: string[]; write: string[] }
		| { kind: "unknown" }
		| undefined,
	acceptance = [
		{ id: "scope_ok", check: "Diff stays in declared write scope" },
	],
) {
	const task = {
		id: "task-1",
		goal: "Update allowed files",
		dependsOn: [],
		...(scope === undefined ? {} : { scope }),
		constraints: [],
		acceptance,
	};
	const parsed = planInput.parse({
		workId: "scope-work",
		objective: "Verify committed scope",
		tasks: [task],
	});
	const planned = plan(parsed);
	assert.equal(planned.valid, true);
	const expectedTaskAnchor = planned.taskAnchors[0]?.anchor;
	assert.ok(expectedTaskAnchor);
	const contract = fragment.parse({
		workId: parsed.workId,
		objective: parsed.objective,
		contractRevision: planned.contractRevision,
		task: parsed.tasks[0],
	});
	return { contract, expectedTaskAnchor };
}

test("declared scope PASS covers exact file, directory prefix, binary blob, and empty diff", (t) => {
	const repo = makeRepo(t);
	const baseSha = repo.commitFiles({ "README.md": "init\n" });
	const headSha = repo.commitFiles({
		"src/api/auth.ts": "export const ok = true;\n",
		"assets/logo.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]),
	});
	const binding = buildBinding({
		kind: "declared",
		namespace: "repo",
		read: [],
		write: ["src/api", "assets/logo.png"],
	});
	const result = verifyScope(repo.dir, {
		...binding,
		baseSha,
		headSha,
		criterionId: "scope_ok",
	});
	assert.equal(result.status, "PASS");
	if (result.status !== "PASS") return;
	assert.equal(result.baseEqualsHead, false);
	assert.equal(result.scopeKind, "declared");
	assert.deepEqual(result.allowedWrite, ["assets/logo.png", "src/api"]);
	assert.deepEqual(result.changedPaths, ["assets/logo.png", "src/api/auth.ts"]);
	assert.deepEqual(result.inScopePaths, ["assets/logo.png", "src/api/auth.ts"]);
	assert.deepEqual(result.outOfScopePaths, []);
	assert.deepEqual(result.observation, {
		criterionId: "scope_ok",
		sourceId: "host-scope-verify",
		sourceKind: "host_observation",
		taskAnchor: binding.expectedTaskAnchor,
		artifactRevision: `scope:${baseSha}..${headSha}`,
		status: "pass",
		reference: `scope_verify:${baseSha.slice(0, 12)}..${headSha.slice(0, 12)}:pass`,
	});
	assert.equal(result.observation?.artifactRevision.length, 88);

	const emptyResult = verifyScope(repo.dir, {
		...binding,
		baseSha: headSha,
		headSha,
		sourceId: "custom-host",
		artifactRevision: "custom-rev-1",
	});
	assert.equal(emptyResult.status, "PASS");
	if (emptyResult.status !== "PASS") return;
	assert.equal(emptyResult.baseEqualsHead, true);
	assert.deepEqual(emptyResult.changedPaths, []);
	assert.equal(emptyResult.observation, null);
});

test("declared scope DRIFT enforces unidirectional prefixes, --no-renames, and no odd/tasks exclusion", (t) => {
	const repo = makeRepo(t);
	const baseSha = repo.commitFiles({
		"src/api/auth.ts": "old\n",
		"src/api/old.ts": "move me\n",
	});
	mkdirSync(join(repo.dir, "other"), { recursive: true });
	repo.git("mv", "src/api/old.ts", "other/moved.ts");
	const headSha = repo.commitFiles({
		"src/api/other.ts": "x\n",
		"src/api-v2/file.ts": "y\n",
		"odd/tasks/note.md": "not excluded\n",
	});

	// File-level write does NOT authorize sibling or parent directory
	const narrow = buildBinding({
		kind: "declared",
		namespace: "repo",
		read: [],
		write: ["src/api/auth.ts"],
	});
	const resNarrow = verifyScope(repo.dir, {
		...narrow,
		baseSha,
		headSha,
		criterionId: "scope_ok",
	});
	assert.equal(resNarrow.status, "DRIFT");
	if (resNarrow.status !== "DRIFT") return;
	assert.deepEqual(
		resNarrow.changedPaths,
		[
			"other/moved.ts",
			"odd/tasks/note.md",
			"src/api-v2/file.ts",
			"src/api/old.ts",
			"src/api/other.ts",
		].sort(),
	);
	assert.deepEqual(resNarrow.inScopePaths, []);
	assert.equal(resNarrow.outOfScopePaths.length, 5);
	assert.equal(resNarrow.observation?.status, "fail");
	assert.equal(
		resNarrow.observation?.reference,
		`scope_verify:${baseSha.slice(0, 12)}..${headSha.slice(0, 12)}:drift`,
	);

	// Dir-level write src/api does NOT match src/api-v2/file.ts or odd/tasks/note.md
	const dirBinding = buildBinding({
		kind: "declared",
		namespace: "repo",
		read: [],
		write: ["src/api"],
	});
	const resDir = verifyScope(repo.dir, { ...dirBinding, baseSha, headSha });
	assert.equal(resDir.status, "DRIFT");
	if (resDir.status !== "DRIFT") return;
	assert.deepEqual(resDir.inScopePaths, ["src/api/old.ts", "src/api/other.ts"]);
	assert.deepEqual(resDir.outOfScopePaths, [
		"odd/tasks/note.md",
		"other/moved.ts",
		"src/api-v2/file.ts",
	]);
});

test("inverse prefix matching rejects modified ancestor file src/api when write allows src/api/auth.ts", (t) => {
	const repo = makeRepo(t);
	const baseSha = repo.commitFiles({ "README.md": "init\n" });
	const headSha = repo.commitFiles({ "src/api": "regular file\n" });
	const binding = buildBinding({
		kind: "declared",
		namespace: "repo",
		read: [],
		write: ["src/api/auth.ts"],
	});
	const res = verifyScope(repo.dir, { ...binding, baseSha, headSha });
	assert.equal(res.status, "DRIFT");
	if (res.status !== "DRIFT") return;
	assert.deepEqual(res.inScopePaths, []);
	assert.deepEqual(res.outOfScopePaths, ["src/api"]);
});

test("rejects sha256 repository even when baseSha === headSha matches a 40-hex prefix", (t) => {
	const repo = makeRepo(t, "sha256");
	const fullSha256 = repo.commitFiles({ "src/a.ts": "1\n" });
	assert.equal(fullSha256.length, 64);
	const prefix40 = fullSha256.slice(0, 40);
	const binding = buildBinding({
		kind: "declared",
		namespace: "repo",
		read: [],
		write: ["src"],
	});
	const res = verifyScope(repo.dir, {
		...binding,
		baseSha: prefix40,
		headSha: prefix40,
		criterionId: "scope_ok",
	});
	assert.deepEqual(res, {
		status: "FUERA_DE_ALCANCE",
		reason: "REVISION_NO_ADMITIDA",
		observation: {
			criterionId: "scope_ok",
			sourceId: "host-scope-verify",
			sourceKind: "host_observation",
			taskAnchor: binding.expectedTaskAnchor,
			artifactRevision: `scope:${prefix40}..${prefix40}`,
			status: "unknown",
			reference: `scope_verify:${prefix40.slice(0, 12)}..${prefix40.slice(0, 12)}:fuera_de_alcance:REVISION_NO_ADMITIDA`,
		},
	});
});

test("unknown scope always returns UNKNOWN_SCOPE even on empty diff, after checking revisions", (t) => {
	const repo = makeRepo(t);
	const baseSha = repo.commitFiles({ "a.txt": "1\n" });
	const headSha = repo.commitFiles({ "a.txt": "2\n" });
	const binding = buildBinding(undefined);

	const nonEmpty = verifyScope(repo.dir, {
		...binding,
		baseSha,
		headSha,
		criterionId: "scope_ok",
	});
	assert.equal(nonEmpty.status, "UNKNOWN_SCOPE");
	if (nonEmpty.status !== "UNKNOWN_SCOPE") return;
	assert.deepEqual(nonEmpty.allowedWrite, []);
	assert.deepEqual(nonEmpty.inScopePaths, []);
	assert.deepEqual(nonEmpty.outOfScopePaths, ["a.txt"]);
	assert.equal(nonEmpty.observation?.status, "unknown");
	assert.equal(
		nonEmpty.observation?.reference,
		`scope_verify:${baseSha.slice(0, 12)}..${headSha.slice(0, 12)}:unknown_scope`,
	);

	const sameCommit = verifyScope(repo.dir, {
		...binding,
		baseSha: headSha,
		headSha,
		criterionId: "scope_ok",
	});
	assert.equal(sameCommit.status, "UNKNOWN_SCOPE");
	if (sameCommit.status !== "UNKNOWN_SCOPE") return;
	assert.equal(sameCommit.baseEqualsHead, true);
	assert.deepEqual(sameCommit.allowedWrite, []);

	// Non-ancestor must still fail closed with FUERA_DE_ALCANCE / REVISION_NO_ADMITIDA
	const reversed = verifyScope(repo.dir, {
		...binding,
		baseSha: headSha,
		headSha: baseSha,
		criterionId: "scope_ok",
	});
	assert.deepEqual(reversed, {
		status: "FUERA_DE_ALCANCE",
		reason: "REVISION_NO_ADMITIDA",
		observation: {
			criterionId: "scope_ok",
			sourceId: "host-scope-verify",
			sourceKind: "host_observation",
			taskAnchor: binding.expectedTaskAnchor,
			artifactRevision: `scope:${headSha}..${baseSha}`,
			status: "unknown",
			reference: `scope_verify:${headSha.slice(0, 12)}..${baseSha.slice(0, 12)}:fuera_de_alcance:REVISION_NO_ADMITIDA`,
		},
	});
});

test("linked worktree works and invalid repo/contract/criterion return ERROR", (t) => {
	const repo = makeRepo(t);
	const baseSha = repo.commitFiles({ "src/a.ts": "1\n" });
	const headSha = repo.commitFiles({ "src/a.ts": "2\n" });
	const wtDir = join(repo.dir, ".worktrees", "linked");
	t.after(() => rmSync(wtDir, { recursive: true, force: true }));
	repo.git("worktree", "add", "-q", "-b", "linked", wtDir, headSha);

	const binding = buildBinding({
		kind: "declared",
		namespace: "repo",
		read: [],
		write: ["src"],
	});
	const res = verifyScope(wtDir, { ...binding, baseSha, headSha });
	assert.equal(res.status, "PASS");

	// Lazy validation for invalid repoRoot
	assert.deepEqual(
		createScopeService("relative/path").verify({
			...binding,
			baseSha,
			headSha,
		}),
		{ status: "ERROR", reason: "REPO_INVALIDO" },
	);
	assert.deepEqual(
		createScopeService(join(repo.dir, "src")).verify({
			...binding,
			baseSha,
			headSha,
		}),
		{ status: "ERROR", reason: "REPO_INVALIDO" },
	);

	// Anchor mismatch
	assert.deepEqual(
		verifyScope(repo.dir, {
			...binding,
			expectedTaskAnchor: "0".repeat(64),
			baseSha,
			headSha,
		}),
		{ status: "ERROR", reason: "ANCHOR_MISMATCH" },
	);

	// Unknown criterionId
	assert.deepEqual(
		verifyScope(repo.dir, {
			...binding,
			baseSha,
			headSha,
			criterionId: "missing",
		}),
		{ status: "ERROR", reason: "CRITERION_UNKNOWN" },
	);

	// Tampered contractRevision triggers ANCHOR_MISMATCH (anchor hashes contractRevision)
	assert.deepEqual(
		verifyScope(repo.dir, {
			...binding,
			contract: { ...binding.contract, contractRevision: "a".repeat(64) },
			baseSha,
			headSha,
		}),
		{ status: "ERROR", reason: "ANCHOR_MISMATCH" },
	);

	// Structurally inconsistent contract (duplicate acceptance ID) triggers CONTRATO_INCONSISTENTE
	assert.deepEqual(
		verifyScope(repo.dir, {
			...binding,
			contract: {
				...binding.contract,
				task: {
					...binding.contract.task,
					acceptance: [
						{ id: "dup", check: "one" },
						{ id: "dup", check: "two" },
					],
				},
			},
			baseSha,
			headSha,
		}),
		{ status: "ERROR", reason: "CONTRATO_INCONSISTENTE" },
	);
});

test("fails closed on symlink, submodule, typechange, info/attributes, and >256 paths", (t) => {
	const repo = makeRepo(t);
	const binding = buildBinding({
		kind: "declared",
		namespace: "repo",
		read: [],
		write: ["src", "submod", "link", "file"],
	});
	const baseSha = repo.commitFiles({
		file: "regular\n",
		"src/base.txt": "ok\n",
	});

	// Symlink (120000)
	symlinkSync("src/base.txt", join(repo.dir, "link"));
	const symHead = repo.commitAll("add symlink");
	const symRes = verifyScope(repo.dir, {
		...binding,
		baseSha,
		headSha: symHead,
	});
	assert.equal(symRes.status, "FUERA_DE_ALCANCE");
	if (symRes.status !== "FUERA_DE_ALCANCE") return;
	assert.equal(symRes.reason, "ARCHIVO_NO_ADMITIDO");

	// Typechange (100644 -> 120000)
	const typeHead = repo.commitRawEntries(baseSha, [
		{ path: "file", oid: repo.blobOid("src/base.txt"), mode: "120000" },
	]);
	const typeRes = verifyScope(repo.dir, {
		...binding,
		baseSha,
		headSha: typeHead,
	});
	assert.equal(typeRes.status, "FUERA_DE_ALCANCE");
	if (typeRes.status !== "FUERA_DE_ALCANCE") return;
	assert.equal(typeRes.reason, "ARCHIVO_NO_ADMITIDO");

	// Submodule (160000)
	const subHead = repo.commitRawEntries(baseSha, [
		{ path: "submod", oid: baseSha, mode: "160000" },
	]);
	const subRes = verifyScope(repo.dir, {
		...binding,
		baseSha,
		headSha: subHead,
	});
	assert.equal(subRes.status, "FUERA_DE_ALCANCE");
	if (subRes.status !== "FUERA_DE_ALCANCE") return;
	assert.equal(subRes.reason, "ARCHIVO_NO_ADMITIDO");

	// > 256 changed paths
	const blob = repo.blobOid("x\n");
	const manyEntries = Array.from({ length: 257 }, (_, i) => ({
		path: `src/f${String(i).padStart(3, "0")}.txt`,
		oid: blob,
	}));
	const manyHead = repo.commitRawEntries(baseSha, manyEntries);
	const manyRes = verifyScope(repo.dir, {
		...binding,
		baseSha,
		headSha: manyHead,
	});
	assert.equal(manyRes.status, "FUERA_DE_ALCANCE");
	if (manyRes.status !== "FUERA_DE_ALCANCE") return;
	assert.equal(manyRes.reason, "LIMITE_EXCEDIDO");

	// Non-empty .git/info/attributes
	const okHead = repo.commitRawEntries(baseSha, [
		{ path: "src/ok.txt", oid: blob },
	]);
	writeFileSync(join(repo.dir, ".git", "info", "attributes"), "*.txt text\n");
	const attrRes = verifyScope(repo.dir, {
		...binding,
		baseSha,
		headSha: okHead,
	});
	assert.equal(attrRes.status, "FUERA_DE_ALCANCE");
	if (attrRes.status !== "FUERA_DE_ALCANCE") return;
	assert.equal(attrRes.reason, "ATRIBUTOS_LOCALES_NO_ADMITIDOS");
});

test("multibyte Unicode path preserves UTF-16 limit in review_* and applies UTF-8 limit in scope_verify", (t) => {
	const repo = makeRepo(t);
	const baseSha = repo.commitFiles({ "init.txt": "0\n" });
	// 11 segments of 65 'あ' chars => 731 UTF-16 units (<= 2000), 2161 UTF-8 bytes (> 2000)
	const seg = "あ".repeat(65);
	const longPath = `${Array.from({ length: 11 }, () => seg).join("/")}/f.txt`;
	assert.ok(longPath.length < 2000);
	assert.ok(Buffer.byteLength(longPath, "utf8") > 2000);

	const headSha = repo.commitRawEntries(baseSha, [
		{ path: longPath, oid: repo.blobOid("hello\n") },
	]);

	const reviewRes = createReviewService(repo.dir).prepare({
		workId: "unicode-review",
		baseSha,
		headSha,
		objective: "Preserve UTF-16 behavior",
		invariants: ["Keep exact limit unit"],
		rules: [],
		testRefs: [],
	});
	assert.equal(reviewRes.status, "LISTO");

	const binding = buildBinding({
		kind: "declared",
		namespace: "repo",
		read: [],
		write: [seg],
	});
	const scopeRes = createScopeService(repo.dir).verify({
		...binding,
		baseSha,
		headSha,
		criterionId: "scope_ok",
	});
	assert.equal(scopeRes.status, "FUERA_DE_ALCANCE");
	if (scopeRes.status !== "FUERA_DE_ALCANCE") return;
	assert.equal(scopeRes.reason, "LIMITE_EXCEDIDO");
	assert.equal(scopeRes.observation?.status, "unknown");
});

test("oversized serialized CallToolResult falls back to FUERA_DE_ALCANCE with unknown observation", (t) => {
	const repo = makeRepo(t);
	const baseSha = repo.commitFiles({ "init.txt": "0\n" });
	const blob = repo.blobOid("ok\n");
	// 100 quoted paths keep inner JSON < 1 MiB while double-escaped CallToolResult exceeds 1 MiB
	const seg = '"'.repeat(180);
	const prefix = Array.from({ length: 9 }, () => seg).join("/");
	const entries = Array.from({ length: 100 }, (_, i) => ({
		path: `q/${prefix}/f${String(i).padStart(3, "0")}.txt`,
		oid: blob,
	}));
	assert.ok(Buffer.byteLength(entries[0].path, "utf8") < 2000);
	const paths = entries.map((entry) => entry.path);
	const innerBytes = Buffer.byteLength(
		JSON.stringify({ changedPaths: paths, inScopePaths: paths }),
		"utf8",
	);
	const outerBytes = Buffer.byteLength(
		JSON.stringify({
			content: [
				{
					type: "text",
					text: JSON.stringify({ changedPaths: paths, inScopePaths: paths }),
				},
			],
		}),
		"utf8",
	);
	assert.ok(innerBytes < 1024 * 1024, `expected inner < 1 MiB: ${innerBytes}`);
	assert.ok(outerBytes > 1024 * 1024, `expected outer > 1 MiB: ${outerBytes}`);
	const headSha = repo.commitRawEntries(baseSha, entries);

	const binding = buildBinding({
		kind: "declared",
		namespace: "repo",
		read: [],
		write: ["q"],
	});
	const res = verifyScope(repo.dir, {
		...binding,
		baseSha,
		headSha,
		criterionId: "scope_ok",
	});
	assert.deepEqual(res, {
		status: "FUERA_DE_ALCANCE",
		reason: "LIMITE_EXCEDIDO",
		observation: {
			criterionId: "scope_ok",
			sourceId: "host-scope-verify",
			sourceKind: "host_observation",
			taskAnchor: binding.expectedTaskAnchor,
			artifactRevision: `scope:${baseSha}..${headSha}`,
			status: "unknown",
			reference: `scope_verify:${baseSha.slice(0, 12)}..${headSha.slice(0, 12)}:fuera_de_alcance:LIMITE_EXCEDIDO`,
		},
	});
});
