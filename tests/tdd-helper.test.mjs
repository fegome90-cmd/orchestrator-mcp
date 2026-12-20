import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
	buildTddCriteria,
	computeCandidateRevision,
	computeRedRevision,
} from "../examples/tdd/tdd-evidence.mjs";

const helperPath = fileURLToPath(
	new URL("../examples/tdd/tdd-evidence.mjs", import.meta.url),
);
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function createRepo(t, providedCwd) {
	const cwd =
		providedCwd ?? mkdtempSync(join(tmpdir(), "orchestrator-tdd-helper-"));
	if (!providedCwd) {
		t.after(() => rmSync(cwd, { recursive: true, force: true }));
	}
	const env = {
		PATH: process.env.PATH,
		SystemRoot: process.env.SystemRoot,
		HOME: cwd,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: join(cwd, "empty-git-config"),
		GIT_AUTHOR_NAME: "Test Author",
		GIT_AUTHOR_EMAIL: "test@example.com",
		GIT_COMMITTER_NAME: "Test Author",
		GIT_COMMITTER_EMAIL: "test@example.com",
	};
	function gitResult(args, input) {
		const res = spawnSync("git", args, { cwd, env, input, encoding: "utf8" });
		assert.ifError(res.error);
		return res;
	}
	function git(args, input) {
		const res = gitResult(args, input);
		assert.equal(res.status, 0, res.stderr);
		return res.stdout;
	}
	git(["init", "--quiet", "--template="]);
	const write = (relPath, contents) => {
		const full = join(cwd, relPath);
		mkdirSync(dirname(full), { recursive: true });
		writeFileSync(full, contents);
	};
	const commitAll = (message) => {
		git(["add", "-A"]);
		git(["commit", "--quiet", "-m", message]);
	};
	const snapshotGuards = (trackedFiles) => {
		const indexPath = join(
			cwd,
			git(["rev-parse", "--git-path", "index"]).trim(),
		);
		const beforeIndex = createHash("sha256")
			.update(readFileSync(indexPath))
			.digest("hex");
		const beforeFiles = new Map(
			trackedFiles.map((relPath) => [
				relPath,
				readFileSync(join(cwd, relPath), "utf8"),
			]),
		);
		return () => {
			assert.equal(
				createHash("sha256").update(readFileSync(indexPath)).digest("hex"),
				beforeIndex,
				"git index bytes changed",
			);
			for (const [relPath, expected] of beforeFiles) {
				assert.equal(
					readFileSync(join(cwd, relPath), "utf8"),
					expected,
					`worktree changed: ${relPath}`,
				);
			}
		};
	};
	return { cwd, env, git, gitResult, write, commitAll, snapshotGuards };
}

function runCli(args, options = {}) {
	return spawnSync(process.execPath, [helperPath, ...args], {
		encoding: "utf8",
		...options,
	});
}

function restoreEnv(key, value) {
	if (value === undefined) {
		delete process.env[key];
		return;
	}
	process.env[key] = value;
}

test("buildTddCriteria returns valid criteria and rejects prototype and unknown profiles", () => {
	const minimal = buildTddCriteria("minimal");
	assert.deepEqual(
		minimal.map((c) => c.id),
		["check", "green"],
	);
	for (const criterion of minimal) {
		assert.match(criterion.id, idPattern);
		assert.ok(criterion.check.length > 0);
	}

	const strict = buildTddCriteria("strict_tdd");
	assert.deepEqual(
		strict.map((c) => c.id),
		["tdd_red", "tdd_green", "tdd_triangulate", "tdd_verify"],
	);
	for (const criterion of strict) {
		assert.match(criterion.id, idPattern);
		assert.ok(criterion.check.length > 0);
	}

	const defaultStrict = buildTddCriteria();
	assert.deepEqual(
		defaultStrict.map((c) => c.id),
		["tdd_red", "tdd_green", "tdd_triangulate", "tdd_verify"],
	);

	for (const badProfile of [
		"unknown",
		"constructor",
		"toString",
		"__proto__",
		"hasOwnProperty",
	]) {
		assert.throws(() => buildTddCriteria(badProfile), /Unknown profile/i);
	}
});

test("computeRedRevision hashes base tree and sorted test bytes without mutating git", (t) => {
	const repo = createRepo(t);
	repo.write("src/index.ts", "export const x = 1;\n");
	repo.write("tests/a.test.ts", "test('a', () => {});\n");
	repo.write("tests/b.test.ts", "test('b', () => {});\n");
	repo.commitAll("initial");

	const verifyUnchanged = repo.snapshotGuards([
		"src/index.ts",
		"tests/a.test.ts",
		"tests/b.test.ts",
	]);
	const first = computeRedRevision({
		cwd: repo.cwd,
		baseRef: "HEAD",
		testPaths: ["tests/b.test.ts", "tests/a.test.ts", "tests/a.test.ts"],
	});
	const second = computeRedRevision({
		cwd: repo.cwd,
		baseRef: "HEAD",
		testPaths: ["tests/a.test.ts", "tests/b.test.ts"],
	});
	verifyUnchanged();

	assert.match(first.artifactRevision, /^red:[a-f0-9]{12}:[a-f0-9]{16}$/);
	assert.ok(first.artifactRevision.length <= 256);
	assert.equal(first.artifactRevision, second.artifactRevision);
	assert.deepEqual(first.testPaths, ["tests/a.test.ts", "tests/b.test.ts"]);

	repo.write("tests/a.test.ts", "test('a', () => {}); \n");
	const modified = computeRedRevision({
		cwd: repo.cwd,
		baseRef: "HEAD",
		testPaths: ["tests/a.test.ts", "tests/b.test.ts"],
	});
	assert.notEqual(modified.testsDigest, first.testsDigest);
	assert.notEqual(modified.artifactRevision, first.artifactRevision);

	repo.write("src/index.ts", "export const x = 2;\n");
	repo.commitAll("second");
	const afterBaseMove = computeRedRevision({
		cwd: repo.cwd,
		baseRef: "HEAD",
		testPaths: ["tests/a.test.ts", "tests/b.test.ts"],
	});
	assert.notEqual(afterBaseMove.baseTree, first.baseTree);
	assert.notEqual(afterBaseMove.artifactRevision, modified.artifactRevision);
});

test("computeRedRevision allows untracked test files and non-HEAD base with only odd/tasks changes", (t) => {
	const repo = createRepo(t);
	repo.write("src/index.ts", "export const x = 1;\n");
	repo.write("tests/a.test.ts", "test('a', () => {});\n");
	repo.commitAll("base");
	const baseSha = repo.git(["rev-parse", "HEAD"]).trim();
	const baseTree = repo.git(["rev-parse", "HEAD^{tree}"]).trim();

	repo.write("odd/tasks/note.md", "# task note\n");
	repo.commitAll("odd tasks note");
	const headTree = repo.git(["rev-parse", "HEAD^{tree}"]).trim();
	assert.notEqual(headTree, baseTree);

	const atBase = computeRedRevision({
		cwd: repo.cwd,
		baseRef: baseSha,
		testPaths: ["tests/a.test.ts"],
	});
	assert.equal(atBase.baseRef, baseSha);
	assert.equal(atBase.baseTree, baseTree);
	assert.match(atBase.artifactRevision, /^red:/);

	repo.write("tests/new.test.ts", "test('new', () => {});\n");
	const withUntrackedTest = computeRedRevision({
		cwd: repo.cwd,
		testPaths: ["tests/new.test.ts"],
	});
	assert.equal(withUntrackedTest.baseTree, headTree);
	assert.match(withUntrackedTest.artifactRevision, /^red:/);
});

test("computeRedRevision rejects dirty production files and untracked non-test files", (t) => {
	const repo = createRepo(t);
	repo.write("src/index.ts", "export const x = 1;\n");
	repo.write("tests/a.test.ts", "test('a', () => {});\n");
	repo.commitAll("base");

	repo.write("src/index.ts", "export const x = 2;\n");
	assert.throws(
		() => computeRedRevision({ cwd: repo.cwd, testPaths: ["tests/a.test.ts"] }),
		/Dirty non-test files/i,
	);

	repo.git(["add", "src/index.ts"]);
	assert.throws(
		() => computeRedRevision({ cwd: repo.cwd, testPaths: ["tests/a.test.ts"] }),
		/Dirty non-test files/i,
	);

	repo.commitAll("production change");
	repo.write("src/other.ts", "export const y = 1;\n");
	assert.throws(
		() => computeRedRevision({ cwd: repo.cwd, testPaths: ["tests/a.test.ts"] }),
		/Dirty non-test files/i,
	);
});

test("computeRedRevision rejects unborn HEAD, invalid paths, and dirty baseRefs", (t) => {
	const repo = createRepo(t);
	repo.write("tests/a.test.ts", "test('a', () => {});\n");

	assert.throws(
		() => computeRedRevision({ cwd: repo.cwd, testPaths: ["tests/a.test.ts"] }),
		/unborn HEAD|Unable to resolve baseRef/i,
	);

	repo.commitAll("init");

	assert.throws(() => computeRedRevision({ cwd: repo.cwd }), /testPaths/i);
	assert.throws(
		() => computeRedRevision({ cwd: repo.cwd, testPaths: [] }),
		/testPaths/i,
	);
	assert.throws(
		() => computeRedRevision({ cwd: repo.cwd, testPaths: "tests/a.test.ts" }),
		/testPaths/i,
	);
	assert.throws(
		() =>
			computeRedRevision({
				cwd: repo.cwd,
				baseRef: "",
				testPaths: ["tests/a.test.ts"],
			}),
		/baseRef/i,
	);
	assert.throws(
		() =>
			computeRedRevision({
				cwd: repo.cwd,
				baseRef: "-x",
				testPaths: ["tests/a.test.ts"],
			}),
		/baseRef/i,
	);
	assert.throws(
		() =>
			computeRedRevision({
				cwd: repo.cwd,
				baseRef: "does-not-exist",
				testPaths: ["tests/a.test.ts"],
			}),
		/unborn HEAD|Unknown ref|Unable to resolve baseRef/i,
	);

	const badPaths = [
		"",
		" tests/a.test.ts",
		"tests/a.test.ts ",
		"tests/a\0.test.ts",
		"/etc/passwd",
		"../escape.ts",
		"tests\\a.test.ts",
		"C:tests/a.test.ts",
		"tests//a.test.ts",
		"tests/./a.test.ts",
		"tests/../a.test.ts",
		"odd/tasks",
		"odd/tasks/feature.md",
		"ODD/TASKS/feature.md",
		".git/config",
		".GIT/config",
	];
	for (const badPath of badPaths) {
		assert.throws(
			() => computeRedRevision({ cwd: repo.cwd, testPaths: [badPath] }),
			/Invalid path/i,
			`expected invalid path rejection for ${JSON.stringify(badPath)}`,
		);
	}
	assert.throws(
		() => computeRedRevision({ cwd: repo.cwd, testPaths: [null] }),
		/Invalid path/i,
	);
	assert.throws(
		() =>
			computeRedRevision({
				cwd: repo.cwd,
				testPaths: ["tests/missing.test.ts"],
			}),
		/missing file or broken symlink/i,
	);
});

test("computeRedRevision rejects symlink escapes, reserved aliases, and duplicate canonical targets", {
	skip: process.platform === "win32",
}, (t) => {
	const repo = createRepo(t);
	const outsideDir = mkdtempSync(join(tmpdir(), "orchestrator-tdd-outside-"));
	t.after(() => rmSync(outsideDir, { recursive: true, force: true }));
	const outsideFile = join(outsideDir, "outside.test.ts");
	writeFileSync(outsideFile, "outside\n");

	repo.write("src/index.ts", "export const x = 1;\n");
	repo.write("tests/a.test.ts", "test('a', () => {});\n");
	repo.write("odd/tasks/secret.md", "# secret\n");
	symlinkSync(outsideFile, join(repo.cwd, "tests", "escape.test.ts"));
	symlinkSync("a.test.ts", join(repo.cwd, "tests", "alias.test.ts"));
	symlinkSync(
		"../odd/tasks/secret.md",
		join(repo.cwd, "tests", "sneak.test.ts"),
	);
	symlinkSync("../.git/config", join(repo.cwd, "tests", "git-config.test.ts"));
	symlinkSync("missing.test.ts", join(repo.cwd, "tests", "broken.test.ts"));
	repo.commitAll("base");

	assert.throws(
		() =>
			computeRedRevision({
				cwd: repo.cwd,
				testPaths: ["tests/escape.test.ts"],
			}),
		/escapes repository root/i,
	);
	assert.throws(
		() =>
			computeRedRevision({ cwd: repo.cwd, testPaths: ["tests/sneak.test.ts"] }),
		/odd\/tasks/i,
	);
	assert.throws(
		() =>
			computeRedRevision({
				cwd: repo.cwd,
				testPaths: ["tests/git-config.test.ts"],
			}),
		/\.git/i,
	);
	assert.throws(
		() =>
			computeRedRevision({
				cwd: repo.cwd,
				testPaths: ["tests/broken.test.ts"],
			}),
		/missing file or broken symlink/i,
	);
	assert.throws(
		() => computeRedRevision({ cwd: repo.cwd, testPaths: ["tests"] }),
		/not a regular file/i,
	);

	const viaSymlink = computeRedRevision({
		cwd: repo.cwd,
		testPaths: ["tests/alias.test.ts"],
	});
	assert.match(viaSymlink.artifactRevision, /^red:/);
	assert.deepEqual(viaSymlink.testPaths, ["tests/alias.test.ts"]);

	assert.throws(
		() =>
			computeRedRevision({
				cwd: repo.cwd,
				testPaths: ["tests/a.test.ts", "tests/alias.test.ts"],
			}),
		/Duplicate canonical test target/i,
	);
});

test("computeRedRevision resolves repo root from a subdirectory and ignores poisoned git env", (t) => {
	const repo = createRepo(t);
	repo.write("src/index.ts", "export const x = 1;\n");
	repo.write("tests/a.test.ts", "test('a', () => {});\n");
	repo.commitAll("base");
	const subdir = join(repo.cwd, "packages", "app");
	mkdirSync(subdir, { recursive: true });

	const fromRoot = computeRedRevision({
		cwd: repo.cwd,
		testPaths: ["tests/a.test.ts"],
	});
	const fromSubdir = computeRedRevision({
		cwd: subdir,
		testPaths: ["tests/a.test.ts"],
	});
	assert.equal(fromSubdir.artifactRevision, fromRoot.artifactRevision);
	assert.equal(fromSubdir.baseTree, fromRoot.baseTree);

	const savedGitDir = process.env.GIT_DIR;
	const savedWorkTree = process.env.GIT_WORK_TREE;
	const savedIndexFile = process.env.GIT_INDEX_FILE;
	process.env.GIT_DIR = join(repo.cwd, "missing.git");
	process.env.GIT_WORK_TREE = join(repo.cwd, "missing-worktree");
	process.env.GIT_INDEX_FILE = join(repo.cwd, "missing-index");
	try {
		const poisoned = computeRedRevision({
			cwd: subdir,
			testPaths: ["tests/a.test.ts"],
		});
		assert.equal(poisoned.artifactRevision, fromRoot.artifactRevision);
	} finally {
		restoreEnv("GIT_DIR", savedGitDir);
		restoreEnv("GIT_WORK_TREE", savedWorkTree);
		restoreEnv("GIT_INDEX_FILE", savedIndexFile);
	}
});

test("computeCandidateRevision excludes odd/tasks in head and staged modes without mutating git", (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("odd/tasks/note.md", "# v1\n");
	repo.commitAll("base");

	const verifyHeadClean = repo.snapshotGuards([
		"src/a.ts",
		"odd/tasks/note.md",
	]);
	const head1 = computeCandidateRevision({ cwd: repo.cwd, mode: "head" });
	verifyHeadClean();
	assert.match(head1.artifactRevision, /^candidate:head:[a-f0-9]{24}$/);
	assert.equal(head1.includedCount, 1);
	assert.equal(head1.excludedCount, 1);
	assert.equal(head1.excludedPrefix, "odd/tasks/");
	assert.deepEqual(head1.excludePrefixes, ["odd/tasks/"]);

	repo.write("odd/tasks/note.md", "# v2 updated log\n");
	repo.commitAll("docs only");
	const head2 = computeCandidateRevision({ cwd: repo.cwd, mode: "head" });
	assert.equal(head2.artifactRevision, head1.artifactRevision);
	assert.notEqual(head2.headTree, head1.headTree);

	repo.write("src/a.ts", "export const a = 2;\n");
	repo.commitAll("code change");
	const head3 = computeCandidateRevision({ cwd: repo.cwd, mode: "head" });
	assert.notEqual(head3.artifactRevision, head2.artifactRevision);

	const staged1 = computeCandidateRevision({ cwd: repo.cwd, mode: "staged" });
	assert.match(staged1.artifactRevision, /^candidate:staged:[a-f0-9]{24}$/);
	assert.equal(staged1.headTree, undefined);

	repo.write("odd/tasks/note.md", "# v3 staged note\n");
	repo.git(["add", "odd/tasks/note.md"]);
	const verifyStagedClean = repo.snapshotGuards([
		"src/a.ts",
		"odd/tasks/note.md",
	]);
	const staged2 = computeCandidateRevision({ cwd: repo.cwd, mode: "staged" });
	verifyStagedClean();
	assert.equal(staged2.artifactRevision, staged1.artifactRevision);

	repo.write("src/a.ts", "export const a = 3;\n");
	repo.git(["add", "src/a.ts"]);
	const staged3 = computeCandidateRevision({ cwd: repo.cwd, mode: "staged" });
	assert.notEqual(staged3.artifactRevision, staged2.artifactRevision);

	assert.throws(
		() => computeCandidateRevision({ cwd: repo.cwd, mode: "workspace" }),
		/mode/i,
	);
});

test("computeCandidateRevision excludes uppercase ODD/TASKS paths", (t) => {
	const repo = createRepo(t);
	repo.write("ODD/TASKS/note.md", "# note\n");
	repo.commitAll("only excluded");
	assert.throws(
		() => computeCandidateRevision({ cwd: repo.cwd, mode: "head" }),
		/no non-excluded files found/i,
	);

	repo.write("src/a.ts", "export const a = 1;\n");
	repo.commitAll("add source");
	const head = computeCandidateRevision({ cwd: repo.cwd, mode: "head" });
	assert.equal(head.includedCount, 1);
	assert.equal(head.excludedCount, 1);
	assert.match(head.artifactRevision, /^candidate:head:/);
});

test("computeCandidateRevision fails closed on dirty and untracked worktrees in both modes", (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("odd/tasks/note.md", "# note\n");
	repo.commitAll("base");

	repo.write("odd/tasks/untracked-note.md", "# untracked narrative\n");
	assert.match(
		computeCandidateRevision({ cwd: repo.cwd, mode: "head" }).artifactRevision,
		/^candidate:head:/,
	);
	assert.match(
		computeCandidateRevision({ cwd: repo.cwd, mode: "staged" })
			.artifactRevision,
		/^candidate:staged:/,
	);
	rmSync(join(repo.cwd, "odd/tasks/untracked-note.md"));

	repo.write("src/a.ts", "export const a = 2;\n");
	assert.throws(
		() => computeCandidateRevision({ cwd: repo.cwd, mode: "head" }),
		/dirty outside odd\/tasks/i,
	);
	assert.throws(
		() => computeCandidateRevision({ cwd: repo.cwd, mode: "staged" }),
		/Unstaged working tree edits/i,
	);

	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("src/untracked.ts", "export const u = 1;\n");
	assert.throws(
		() => computeCandidateRevision({ cwd: repo.cwd, mode: "head" }),
		/dirty outside odd\/tasks/i,
	);
	assert.throws(
		() => computeCandidateRevision({ cwd: repo.cwd, mode: "staged" }),
		/Untracked files/i,
	);
	rmSync(join(repo.cwd, "src/untracked.ts"));

	repo.write("src/a.ts", "export const a = 3;\n");
	repo.git(["add", "src/a.ts"]);
	assert.throws(
		() => computeCandidateRevision({ cwd: repo.cwd, mode: "head" }),
		/dirty outside odd\/tasks/i,
	);
	assert.match(
		computeCandidateRevision({ cwd: repo.cwd, mode: "staged" })
			.artifactRevision,
		/^candidate:staged:/,
	);
});

test("computeCandidateRevision staged mode allows staged-only add, modify, delete, and rename", (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("src/b.ts", "export const b = 1;\n");
	repo.write("src/c.ts", "export const c = 1;\n");
	repo.commitAll("base");

	const base = computeCandidateRevision({ cwd: repo.cwd, mode: "staged" });
	assert.equal(base.includedCount, 3);

	repo.write("src/new.ts", "export const n = 1;\n");
	repo.git(["add", "src/new.ts"]);
	const verifyAdd = repo.snapshotGuards(["src/new.ts"]);
	const added = computeCandidateRevision({ cwd: repo.cwd, mode: "staged" });
	verifyAdd();
	assert.notEqual(added.artifactRevision, base.artifactRevision);
	assert.equal(added.includedCount, 4);

	repo.write("src/a.ts", "export const a = 2;\n");
	repo.git(["add", "src/a.ts"]);
	const modified = computeCandidateRevision({ cwd: repo.cwd, mode: "staged" });
	assert.notEqual(modified.artifactRevision, added.artifactRevision);
	assert.equal(modified.includedCount, 4);

	repo.git(["rm", "--quiet", "src/b.ts"]);
	const deleted = computeCandidateRevision({ cwd: repo.cwd, mode: "staged" });
	assert.notEqual(deleted.artifactRevision, modified.artifactRevision);
	assert.equal(deleted.includedCount, 3);

	repo.git(["mv", "src/c.ts", "src/c-renamed.ts"]);
	const renamed = computeCandidateRevision({ cwd: repo.cwd, mode: "staged" });
	assert.notEqual(renamed.artifactRevision, deleted.artifactRevision);
	assert.equal(renamed.includedCount, 3);
});

test("computeCandidateRevision rejects unmerged conflict index entries", (t) => {
	const repo = createRepo(t);
	repo.write("conflict.txt", "base\n");
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.commitAll("base");
	const mainBranch = repo.git(["branch", "--show-current"]).trim();

	repo.git(["checkout", "-q", "-b", "feature"]);
	repo.write("conflict.txt", "feature\n");
	repo.commitAll("feature");
	repo.git(["checkout", "-q", mainBranch]);
	repo.write("conflict.txt", "main\n");
	repo.commitAll("main");

	const mergeResult = repo.gitResult(["merge", "feature"]);
	assert.notEqual(mergeResult.status, 0);
	const unmergedLines = repo.git(["ls-files", "-u"]).trim().split("\n");
	assert.ok(unmergedLines.length >= 3);

	assert.throws(
		() => computeCandidateRevision({ cwd: repo.cwd, mode: "staged" }),
		/Unmerged index entry/i,
	);
	assert.throws(
		() => computeCandidateRevision({ cwd: repo.cwd, mode: "head" }),
		/dirty outside odd\/tasks/i,
	);
});

test("computeCandidateRevision rejects intent-to-add index entries", (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.commitAll("base");
	repo.write("src/new.ts", "export const n = 1;\n");
	repo.git(["add", "-N", "src/new.ts"]);

	assert.throws(
		() => computeCandidateRevision({ cwd: repo.cwd, mode: "staged" }),
		/Intent-to-add index entry/i,
	);
});

test("computeCandidateRevision rejects empty and all-excluded trees", (t) => {
	const emptyRepo = createRepo(t);
	emptyRepo.git(["commit", "--quiet", "--allow-empty", "-m", "empty"]);
	assert.throws(
		() => computeCandidateRevision({ cwd: emptyRepo.cwd, mode: "head" }),
		/no non-excluded files found/i,
	);

	const excludedRepo = createRepo(t);
	excludedRepo.write("odd/tasks/note.md", "# note\n");
	excludedRepo.commitAll("only narrative");
	assert.throws(
		() => computeCandidateRevision({ cwd: excludedRepo.cwd, mode: "head" }),
		/no non-excluded files found/i,
	);
	assert.throws(
		() => computeCandidateRevision({ cwd: excludedRepo.cwd, mode: "staged" }),
		/no non-excluded files found/i,
	);

	const freshRepo = createRepo(t);
	assert.throws(
		() => computeCandidateRevision({ cwd: freshRepo.cwd, mode: "staged" }),
		/no non-excluded files found/i,
	);
});

test("computeCandidateRevision rejects unborn HEAD in head mode", (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");

	assert.throws(
		() => computeCandidateRevision({ cwd: repo.cwd, mode: "head" }),
		/unborn HEAD|Unable to resolve HEAD tree/i,
	);
});

test("computeCandidateRevision resolves repo root from a subdirectory and ignores poisoned git env", (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("odd/tasks/note.md", "# note\n");
	repo.commitAll("base");
	const subdir = join(repo.cwd, "packages", "nested");
	mkdirSync(subdir, { recursive: true });

	const rootHead = computeCandidateRevision({ cwd: repo.cwd, mode: "head" });
	const subHead = computeCandidateRevision({ cwd: subdir, mode: "head" });
	assert.equal(subHead.artifactRevision, rootHead.artifactRevision);
	assert.equal(subHead.headTree, rootHead.headTree);

	const rootStaged = computeCandidateRevision({
		cwd: repo.cwd,
		mode: "staged",
	});
	const subStaged = computeCandidateRevision({ cwd: subdir, mode: "staged" });
	assert.equal(subStaged.artifactRevision, rootStaged.artifactRevision);

	const savedGitDir = process.env.GIT_DIR;
	const savedWorkTree = process.env.GIT_WORK_TREE;
	const savedIndexFile = process.env.GIT_INDEX_FILE;
	process.env.GIT_DIR = join(repo.cwd, "missing.git");
	process.env.GIT_WORK_TREE = join(repo.cwd, "missing-worktree");
	process.env.GIT_INDEX_FILE = join(repo.cwd, "missing-index");
	try {
		assert.equal(
			computeCandidateRevision({ cwd: subdir, mode: "head" }).artifactRevision,
			rootHead.artifactRevision,
		);
		assert.equal(
			computeCandidateRevision({ cwd: subdir, mode: "staged" })
				.artifactRevision,
			rootStaged.artifactRevision,
		);
	} finally {
		restoreEnv("GIT_DIR", savedGitDir);
		restoreEnv("GIT_WORK_TREE", savedWorkTree);
		restoreEnv("GIT_INDEX_FILE", savedIndexFile);
	}
});

test("computeCandidateRevision skips non-UTF-8 filenames under odd/tasks", (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.commitAll("base");
	const blobOid = repo.git(["rev-parse", "HEAD:src/a.ts"]).trim();
	const badPath = Buffer.concat([
		Buffer.from("odd/tasks/bad-"),
		Buffer.from([0xff]),
		Buffer.from(".txt"),
	]);
	const record = Buffer.concat([
		Buffer.from(`100644 ${blobOid} 0\t`),
		badPath,
		Buffer.from([0x00]),
	]);
	repo.git(["update-index", "-z", "--index-info"], record);

	const staged = computeCandidateRevision({ cwd: repo.cwd, mode: "staged" });
	assert.equal(staged.includedCount, 1);
	assert.equal(staged.excludedCount, 1);
	assert.match(staged.artifactRevision, /^candidate:staged:/);

	const head = computeCandidateRevision({ cwd: repo.cwd, mode: "head" });
	assert.equal(head.includedCount, 1);
	assert.match(head.artifactRevision, /^candidate:head:/);
});

test("CLI criteria validates profiles, unknown and duplicate flags, and bare --", () => {
	const defaultOut = runCli(["criteria"]);
	assert.equal(defaultOut.status, 0, defaultOut.stderr);
	assert.equal(JSON.parse(defaultOut.stdout).length, 4);

	const minimalOut = runCli(["criteria", "--profile", "minimal"]);
	assert.equal(minimalOut.status, 0, minimalOut.stderr);
	assert.deepEqual(
		JSON.parse(minimalOut.stdout).map((c) => c.id),
		["check", "green"],
	);

	const strictOut = runCli(["criteria", "--profile=strict_tdd"]);
	assert.equal(strictOut.status, 0, strictOut.stderr);
	assert.equal(JSON.parse(strictOut.stdout).length, 4);

	const invalidOut = runCli(["criteria", "--profile", "bogus"]);
	assert.equal(invalidOut.status, 1);
	assert.equal(invalidOut.stdout, "");
	assert.match(invalidOut.stderr, /tdd-evidence error: Unknown profile/i);

	const unknownFlag = runCli(["criteria", "--proflie", "minimal"]);
	assert.equal(unknownFlag.status, 1);
	assert.equal(unknownFlag.stdout, "");
	assert.match(unknownFlag.stderr, /tdd-evidence error:/);
	assert.match(unknownFlag.stderr, /Unknown option|--proflie/i);

	const duplicate = runCli([
		"criteria",
		"--profile",
		"minimal",
		"--profile",
		"strict_tdd",
	]);
	assert.equal(duplicate.status, 1);
	assert.equal(duplicate.stdout, "");
	assert.match(duplicate.stderr, /Duplicate option: --profile/i);

	const bare = runCli(["criteria", "--"]);
	assert.equal(bare.status, 1);
	assert.equal(bare.stdout, "");
	assert.match(bare.stderr, /Unexpected argument: --/i);
});

test("CLI red-revision supports repeated and comma tests and rejects bad flags", (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("tests/a.test.ts", "test('a', () => {});\n");
	repo.write("tests/b.test.ts", "test('b', () => {});\n");
	repo.commitAll("init");

	const repeated = runCli(
		[
			"red-revision",
			"--base",
			"HEAD",
			"--tests",
			"tests/a.test.ts",
			"--tests",
			"tests/b.test.ts",
			"--cwd",
			repo.cwd,
		],
		{ env: repo.env },
	);
	assert.equal(repeated.status, 0, repeated.stderr);
	const repeatedOut = JSON.parse(repeated.stdout);
	assert.match(repeatedOut.artifactRevision, /^red:/);
	assert.deepEqual(repeatedOut.testPaths, [
		"tests/a.test.ts",
		"tests/b.test.ts",
	]);

	const comma = runCli(
		[
			"red-revision",
			"--tests",
			"tests/b.test.ts,tests/a.test.ts",
			"--cwd",
			repo.cwd,
		],
		{ env: repo.env },
	);
	assert.equal(comma.status, 0, comma.stderr);
	assert.equal(
		JSON.parse(comma.stdout).artifactRevision,
		repeatedOut.artifactRevision,
	);

	const missingTests = runCli(["red-revision", "--cwd", repo.cwd], {
		env: repo.env,
	});
	assert.equal(missingTests.status, 1);
	assert.equal(missingTests.stdout, "");
	assert.match(missingTests.stderr, /tdd-evidence error:/);
	assert.match(missingTests.stderr, /testPaths/i);

	const unknownFlag = runCli(
		["red-revision", "--test", "tests/a.test.ts", "--cwd", repo.cwd],
		{ env: repo.env },
	);
	assert.equal(unknownFlag.status, 1);
	assert.equal(unknownFlag.stdout, "");
	assert.match(unknownFlag.stderr, /Unknown option/i);

	const duplicateCwd = runCli(
		[
			"red-revision",
			"--cwd",
			repo.cwd,
			"--cwd",
			repo.cwd,
			"--tests",
			"tests/a.test.ts",
		],
		{ env: repo.env },
	);
	assert.equal(duplicateCwd.status, 1);
	assert.match(duplicateCwd.stderr, /Duplicate option: --cwd/i);

	const duplicateBase = runCli(
		[
			"red-revision",
			"--base",
			"HEAD",
			"--base",
			"HEAD",
			"--tests",
			"tests/a.test.ts",
			"--cwd",
			repo.cwd,
		],
		{ env: repo.env },
	);
	assert.equal(duplicateBase.status, 1);
	assert.match(duplicateBase.stderr, /Duplicate option: --base/i);
});

test("CLI candidate-revision supports head/staged and rejects unknown and duplicate flags", (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("odd/tasks/note.md", "# note\n");
	repo.commitAll("init");

	const headOut = runCli(
		["candidate-revision", "--mode", "head", "--cwd", repo.cwd],
		{
			env: repo.env,
		},
	);
	assert.equal(headOut.status, 0, headOut.stderr);
	assert.match(JSON.parse(headOut.stdout).artifactRevision, /^candidate:head:/);

	const headDefault = runCli(["candidate-revision", "--cwd", repo.cwd], {
		env: repo.env,
	});
	assert.equal(headDefault.status, 0, headDefault.stderr);
	assert.equal(
		JSON.parse(headDefault.stdout).artifactRevision,
		JSON.parse(headOut.stdout).artifactRevision,
	);

	const stagedOut = runCli(
		["candidate-revision", "--mode", "staged", "--cwd", repo.cwd],
		{
			env: repo.env,
		},
	);
	assert.equal(stagedOut.status, 0, stagedOut.stderr);
	assert.match(
		JSON.parse(stagedOut.stdout).artifactRevision,
		/^candidate:staged:/,
	);

	const excludeFlag = runCli(
		["candidate-revision", "--exclude", "src/", "--cwd", repo.cwd],
		{ env: repo.env },
	);
	assert.equal(excludeFlag.status, 1);
	assert.equal(excludeFlag.stdout, "");
	assert.match(excludeFlag.stderr, /Unknown option/i);
	assert.match(excludeFlag.stderr, /--exclude/);

	const unknownFlag = runCli(
		["candidate-revision", "--modee", "head", "--cwd", repo.cwd],
		{ env: repo.env },
	);
	assert.equal(unknownFlag.status, 1);
	assert.equal(unknownFlag.stdout, "");
	assert.match(unknownFlag.stderr, /Unknown option/i);

	const duplicateMode = runCli(
		[
			"candidate-revision",
			"--mode",
			"head",
			"--mode",
			"staged",
			"--cwd",
			repo.cwd,
		],
		{ env: repo.env },
	);
	assert.equal(duplicateMode.status, 1);
	assert.match(duplicateMode.stderr, /Duplicate option: --mode/i);

	const duplicateCwd = runCli(
		["candidate-revision", "--cwd", repo.cwd, "--cwd", repo.cwd],
		{ env: repo.env },
	);
	assert.equal(duplicateCwd.status, 1);
	assert.match(duplicateCwd.stderr, /Duplicate option: --cwd/i);

	const invalidMode = runCli(
		["candidate-revision", "--mode", "workspace", "--cwd", repo.cwd],
		{ env: repo.env },
	);
	assert.equal(invalidMode.status, 1);
	assert.match(invalidMode.stderr, /Unknown mode/i);
});

test("CLI rejects unknown and missing subcommands with status 1 and no stdout", () => {
	for (const args of [[], ["bogus"], ["project"]]) {
		const out = runCli(args);
		assert.equal(out.status, 1);
		assert.equal(out.stdout, "");
		assert.match(out.stderr, /^tdd-evidence error:/);
	}
});

test("computeRedRevision rejects staged production edits restored in the worktree", (t) => {
	const repo = createRepo(t);
	const baseContent = "export const x = 1;\n";
	repo.write("src/index.ts", baseContent);
	repo.write("tests/a.test.ts", "test('a', () => {});\n");
	repo.commitAll("base");

	repo.write("src/index.ts", "export const x = 2;\n");
	repo.git(["add", "src/index.ts"]);
	repo.write("src/index.ts", baseContent);
	assert.equal(repo.git(["diff", "HEAD"]), "");
	assert.notEqual(repo.git(["diff", "--cached", "HEAD"]), "");

	assert.throws(
		() => computeRedRevision({ cwd: repo.cwd, testPaths: ["tests/a.test.ts"] }),
		/Dirty non-test files/i,
	);
});

test("computeRedRevision detects production files moved under odd/tasks", (t) => {
	const stagedRepo = createRepo(t);
	stagedRepo.write("src/index.ts", "export const x = 1;\n");
	stagedRepo.write("tests/a.test.ts", "test('a', () => {});\n");
	stagedRepo.commitAll("base");
	mkdirSync(join(stagedRepo.cwd, "odd", "tasks"), { recursive: true });
	stagedRepo.git(["mv", "src/index.ts", "odd/tasks/index.ts"]);
	assert.throws(
		() =>
			computeRedRevision({
				cwd: stagedRepo.cwd,
				testPaths: ["tests/a.test.ts"],
			}),
		/Dirty non-test files/i,
	);

	const unstagedRepo = createRepo(t);
	unstagedRepo.write("src/index.ts", "export const x = 1;\n");
	unstagedRepo.write("tests/a.test.ts", "test('a', () => {});\n");
	unstagedRepo.commitAll("base");
	mkdirSync(join(unstagedRepo.cwd, "odd", "tasks"), { recursive: true });
	renameSync(
		join(unstagedRepo.cwd, "src", "index.ts"),
		join(unstagedRepo.cwd, "odd", "tasks", "index.ts"),
	);
	assert.throws(
		() =>
			computeRedRevision({
				cwd: unstagedRepo.cwd,
				testPaths: ["tests/a.test.ts"],
			}),
		/Dirty non-test files/i,
	);
});

test("computeRedRevision rejects non-UTF-8 dirty paths outside odd/tasks", (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("tests/a.test.ts", "test('a', () => {});\n");
	repo.commitAll("base");
	const blobOid = repo.git(["rev-parse", "HEAD:src/a.ts"]).trim();
	const badPath = Buffer.concat([
		Buffer.from("src/bad-"),
		Buffer.from([0xff]),
		Buffer.from(".ts"),
	]);
	const record = Buffer.concat([
		Buffer.from(`100644 ${blobOid} 0\t`),
		badPath,
		Buffer.from([0x00]),
	]);
	repo.git(["update-index", "-z", "--index-info"], record);
	assert.throws(
		() => computeRedRevision({ cwd: repo.cwd, testPaths: ["tests/a.test.ts"] }),
		/Non-UTF-8 dirty path outside odd\/tasks/i,
	);

	const ignoredRepo = createRepo(t);
	ignoredRepo.write("src/a.ts", "export const a = 1;\n");
	ignoredRepo.write("tests/a.test.ts", "test('a', () => {});\n");
	ignoredRepo.commitAll("base");
	const ignoredBlobOid = ignoredRepo.git(["rev-parse", "HEAD:src/a.ts"]).trim();
	const ignoredPath = Buffer.concat([
		Buffer.from("odd/tasks/bad-"),
		Buffer.from([0xff]),
		Buffer.from(".txt"),
	]);
	const ignoredRecord = Buffer.concat([
		Buffer.from(`100644 ${ignoredBlobOid} 0\t`),
		ignoredPath,
		Buffer.from([0x00]),
	]);
	ignoredRepo.git(["update-index", "-z", "--index-info"], ignoredRecord);
	const ignoredRed = computeRedRevision({
		cwd: ignoredRepo.cwd,
		testPaths: ["tests/a.test.ts"],
	});
	assert.match(ignoredRed.artifactRevision, /^red:/);
});

test("computeRedRevision enforces exact test path matching with filesystem identity checks", (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("tests/a.test.ts", "test('a', () => {});\n");
	repo.commitAll("base");

	const caseInsensitive = existsSync(join(repo.cwd, "tests", "A.test.ts"));
	if (caseInsensitive) {
		repo.write("tests/A.test.ts", "test('a updated', () => {});\n");
		const viaCaseAlias = computeRedRevision({
			cwd: repo.cwd,
			testPaths: ["tests/a.test.ts"],
		});
		assert.match(viaCaseAlias.artifactRevision, /^red:/);
	} else {
		repo.write("tests/A.test.ts", "test('A', () => {});\n");
		repo.commitAll("uppercase test");
		repo.write("tests/A.test.ts", "test('A updated', () => {});\n");
		assert.throws(
			() =>
				computeRedRevision({
					cwd: repo.cwd,
					testPaths: ["tests/a.test.ts"],
				}),
			/Dirty non-test files/i,
		);
	}

	const distinctRepo = createRepo(t);
	distinctRepo.write("src/a.ts", "export const a = 1;\n");
	distinctRepo.write("tests/a.test.ts", "test('a', () => {});\n");
	distinctRepo.commitAll("base");
	distinctRepo.write("tests/a2.test.ts", "test('a2', () => {});\n");
	assert.throws(
		() =>
			computeRedRevision({
				cwd: distinctRepo.cwd,
				testPaths: ["tests/a.test.ts"],
			}),
		/Dirty non-test files/i,
	);
	rmSync(join(distinctRepo.cwd, "tests", "a2.test.ts"));

	if (process.platform !== "win32") {
		symlinkSync("a.test.ts", join(distinctRepo.cwd, "tests", "alias.test.ts"));
		assert.throws(
			() =>
				computeRedRevision({
					cwd: distinctRepo.cwd,
					testPaths: ["tests/a.test.ts"],
				}),
			/Dirty non-test files/i,
		);
	}
});

test("computeRedRevision accepts reverse-cased declared test paths on case-insensitive filesystems", (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("tests/a.test.ts", "test('a', () => {});\n");
	repo.commitAll("base");
	const caseInsensitive = existsSync(join(repo.cwd, "tests", "A.test.ts"));

	repo.write("tests/a.test.ts", "test('a', () => { expect(1).toBe(1); });\n");

	const forward = computeRedRevision({
		cwd: repo.cwd,
		testPaths: ["tests/a.test.ts"],
	});
	assert.match(forward.artifactRevision, /^red:/);

	if (caseInsensitive) {
		const reverse = computeRedRevision({
			cwd: repo.cwd,
			testPaths: ["tests/A.test.ts"],
		});
		assert.match(reverse.artifactRevision, /^red:/);
		assert.deepEqual(reverse.testPaths, ["tests/A.test.ts"]);
	}
});

test("computeRedRevision rejects git index case-collision entries alongside a declared test", (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("tests/a.test.ts", "test('a', () => {});\n");
	repo.commitAll("base");
	const blobOid = repo.git(["rev-parse", "HEAD:tests/a.test.ts"]).trim();

	repo.git([
		"update-index",
		"--add",
		"--cacheinfo",
		`100644,${blobOid},tests/A.test.ts`,
	]);
	assert.throws(
		() =>
			computeRedRevision({
				cwd: repo.cwd,
				testPaths: ["tests/a.test.ts"],
			}),
		/Dirty non-test files/i,
	);

	repo.write("tests/a.test.ts", "test('a', () => { expect(1).toBe(1); });\n");
	assert.throws(
		() =>
			computeRedRevision({
				cwd: repo.cwd,
				testPaths: ["tests/a.test.ts"],
			}),
		/Dirty non-test files/i,
	);
});

test("computeRedRevision rejects case-only index aliases when the dirty path matches the uppercase on-disk entry", {
	skip: process.platform === "win32",
}, (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("tests/a.test.ts", "test('a', () => {});\n");
	repo.commitAll("base");
	const dirtyOid = repo
		.git(["hash-object", "-w", "--stdin"], "test('A dirty', () => {});\n")
		.trim();
	repo.git([
		"update-index",
		"--add",
		"--cacheinfo",
		`100644,${dirtyOid},tests/A.test.ts`,
	]);

	if (existsSync(join(repo.cwd, "tests", "A.test.ts"))) {
		renameSync(
			join(repo.cwd, "tests", "a.test.ts"),
			join(repo.cwd, "tests", "tmp.test.ts"),
		);
		renameSync(
			join(repo.cwd, "tests", "tmp.test.ts"),
			join(repo.cwd, "tests", "A.test.ts"),
		);
		assert.deepEqual(readdirSync(join(repo.cwd, "tests")), ["A.test.ts"]);
	} else {
		repo.write("tests/A.test.ts", "test('A dirty', () => {});\n");
		assert.deepEqual(readdirSync(join(repo.cwd, "tests")).sort(), [
			"A.test.ts",
			"a.test.ts",
		]);
	}

	assert.throws(
		() =>
			computeRedRevision({
				cwd: repo.cwd,
				testPaths: ["tests/a.test.ts"],
			}),
		/Dirty non-test files/i,
	);
});

test("computeRedRevision rejects case-distinct hardlinked test directory entries on case-sensitive filesystems", (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("tests/target.test.ts", "test('target', () => {});\n");
	repo.commitAll("base");

	const lowerPath = join(repo.cwd, "tests", "a.test.ts");
	const upperPath = join(repo.cwd, "tests", "A.test.ts");
	const caseInsensitive = existsSync(join(repo.cwd, "tests", "TARGET.test.ts"));
	if (caseInsensitive || process.platform === "win32") {
		t.skip("requires case-sensitive POSIX filesystem");
		return;
	}

	symlinkSync("target.test.ts", lowerPath);
	try {
		linkSync(lowerPath, upperPath);
	} catch {
		rmSync(lowerPath);
		writeFileSync(lowerPath, "test('target', () => {});\n");
		linkSync(lowerPath, upperPath);
	}
	repo.git(["add", "tests/a.test.ts"]);
	repo.git(["commit", "--quiet", "-m", "add test link"]);
	repo.git(["add", "tests/A.test.ts"]);

	assert.throws(
		() =>
			computeRedRevision({
				cwd: repo.cwd,
				testPaths: ["tests/a.test.ts"],
			}),
		/Dirty non-test files/i,
	);
});

test("computeRedRevision rejects tracked production files replaced by symlinks or hardlinks to tests", {
	skip: process.platform === "win32",
}, (t) => {
	const setupRepo = () => {
		const repo = createRepo(t);
		repo.write("src/a.ts", "export const a = 1;\n");
		repo.write("tests/a.test.ts", "test('a', () => {});\n");
		repo.commitAll("base");
		return repo;
	};

	const unstagedSymlink = setupRepo();
	rmSync(join(unstagedSymlink.cwd, "src", "a.ts"));
	symlinkSync("../tests/a.test.ts", join(unstagedSymlink.cwd, "src", "a.ts"));
	assert.throws(
		() =>
			computeRedRevision({
				cwd: unstagedSymlink.cwd,
				testPaths: ["tests/a.test.ts"],
			}),
		/Dirty non-test files/i,
	);

	const stagedSymlink = setupRepo();
	rmSync(join(stagedSymlink.cwd, "src", "a.ts"));
	symlinkSync("../tests/a.test.ts", join(stagedSymlink.cwd, "src", "a.ts"));
	stagedSymlink.git(["add", "src/a.ts"]);
	assert.throws(
		() =>
			computeRedRevision({
				cwd: stagedSymlink.cwd,
				testPaths: ["tests/a.test.ts"],
			}),
		/Dirty non-test files/i,
	);

	const unstagedHardlink = setupRepo();
	rmSync(join(unstagedHardlink.cwd, "src", "a.ts"));
	linkSync(
		join(unstagedHardlink.cwd, "tests", "a.test.ts"),
		join(unstagedHardlink.cwd, "src", "a.ts"),
	);
	assert.throws(
		() =>
			computeRedRevision({
				cwd: unstagedHardlink.cwd,
				testPaths: ["tests/a.test.ts"],
			}),
		/Dirty non-test files/i,
	);

	const stagedHardlink = setupRepo();
	rmSync(join(stagedHardlink.cwd, "src", "a.ts"));
	linkSync(
		join(stagedHardlink.cwd, "tests", "a.test.ts"),
		join(stagedHardlink.cwd, "src", "a.ts"),
	);
	stagedHardlink.git(["add", "src/a.ts"]);
	assert.throws(
		() =>
			computeRedRevision({
				cwd: stagedHardlink.cwd,
				testPaths: ["tests/a.test.ts"],
			}),
		/Dirty non-test files/i,
	);
});

test("computeRedRevision rejects modified production target of a declared symlinked test", {
	skip: process.platform === "win32",
}, (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("tests/a.test.ts", "test('a', () => {});\n");
	repo.commitAll("base");

	repo.write("src/a.ts", "export const a = 2;\n");
	symlinkSync("../src/a.ts", join(repo.cwd, "tests", "link.test.ts"));
	assert.throws(
		() =>
			computeRedRevision({
				cwd: repo.cwd,
				testPaths: ["tests/link.test.ts"],
			}),
		/Dirty non-test files/i,
	);
});

test("repository root resolution preserves trailing spaces in directory names", {
	skip: process.platform === "win32",
}, (t) => {
	const parent = mkdtempSync(join(tmpdir(), "orchestrator-tdd-space-"));
	t.after(() => rmSync(parent, { recursive: true, force: true }));
	const trailingDir = join(parent, "repo-space ");
	const plainDir = join(parent, "repo-space");
	mkdirSync(trailingDir, { recursive: true });
	mkdirSync(plainDir, { recursive: true });

	const trailingRepo = createRepo(t, trailingDir);
	trailingRepo.write("src/a.ts", "export const a = 1;\n");
	trailingRepo.write("odd/tasks/note.md", "# trailing\n");
	trailingRepo.write("tests/a.test.ts", "test('a', () => {});\n");
	trailingRepo.commitAll("trailing base");

	const plainRepo = createRepo(t, plainDir);
	plainRepo.write("src/a.ts", "export const a = 2;\n");
	plainRepo.write("odd/tasks/note.md", "# plain\n");
	plainRepo.write("tests/a.test.ts", "test('plain', () => {});\n");
	plainRepo.commitAll("plain base");

	const referenceRepo = createRepo(t);
	referenceRepo.write("src/a.ts", "export const a = 1;\n");
	referenceRepo.write("odd/tasks/note.md", "# trailing\n");
	referenceRepo.write("tests/a.test.ts", "test('a', () => {});\n");
	referenceRepo.commitAll("reference base");

	const referenceCandidate = computeCandidateRevision({
		cwd: referenceRepo.cwd,
		mode: "head",
	});
	const referenceRed = computeRedRevision({
		cwd: referenceRepo.cwd,
		testPaths: ["tests/a.test.ts"],
	});
	const trailingCandidate = computeCandidateRevision({
		cwd: trailingDir,
		mode: "head",
	});
	const trailingRed = computeRedRevision({
		cwd: trailingDir,
		testPaths: ["tests/a.test.ts"],
	});
	const plainCandidate = computeCandidateRevision({
		cwd: plainDir,
		mode: "head",
	});
	assert.equal(
		trailingCandidate.artifactRevision,
		referenceCandidate.artifactRevision,
	);
	assert.equal(trailingRed.artifactRevision, referenceRed.artifactRevision);
	assert.equal(trailingRed.baseTree, referenceRed.baseTree);
	assert.notEqual(
		trailingCandidate.artifactRevision,
		plainCandidate.artifactRevision,
	);
});

test("candidate revision parses porcelain y-column renames and validates ls-files records via fake git", {
	skip: process.platform === "win32",
}, (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("odd/tasks/note.md", "# note\n");
	repo.commitAll("base");

	const fakeRoot = mkdtempSync(join(tmpdir(), "orchestrator-tdd-fake-git-"));
	t.after(() => rmSync(fakeRoot, { recursive: true, force: true }));
	const binDir = join(fakeRoot, "bin");
	mkdirSync(binDir, { recursive: true });
	const fakeGitPath = join(binDir, "git");
	const fakeGitScript = [
		"#!/bin/sh",
		'case "$*" in',
		'  *"rev-parse --show-toplevel"*)',
		"    printf '%s\\n' \"$FAKE_REPO_ROOT\"",
		"    ;;",
		'  *"rev-parse --verify"*)',
		"    printf '%s\\n' \"$FAKE_TREE\"",
		"    ;;",
		'  *"ls-files -s -z"*)',
		'    cat "$FAKE_LS_FILES_FILE"',
		"    ;;",
		'  *"status --porcelain=v1 -z --untracked-files=all --ignore-submodules=none"*)',
		'    cat "$FAKE_STATUS_FILE"',
		"    ;;",
		"  *)",
		"    printf 'fake git: unsupported args: %s\\n' \"$*\" >&2",
		"    exit 1",
		"    ;;",
		"esac",
	].join("\n");
	writeFileSync(fakeGitPath, `${fakeGitScript}\n`, { mode: 0o755 });
	chmodSync(fakeGitPath, 0o755);
	const lsFilesFile = join(fakeRoot, "ls-files.bin");
	const statusFile = join(fakeRoot, "status.bin");
	const fakeEnv = {
		...repo.env,
		PATH: `${binDir}:${repo.env.PATH}`,
		FAKE_REPO_ROOT: repo.cwd,
		FAKE_TREE: "b".repeat(40),
		FAKE_LS_FILES_FILE: lsFilesFile,
		FAKE_STATUS_FILE: statusFile,
	};
	const runStaged = () =>
		runCli(["candidate-revision", "--mode", "staged", "--cwd", repo.cwd], {
			env: fakeEnv,
		});
	const oid = "a".repeat(40);
	const validLsFiles = Buffer.from(`100644 ${oid} 0\tsrc/a.ts\0`);

	writeFileSync(
		lsFilesFile,
		Buffer.from(`100644 ${"a".repeat(41)} 0\tsrc/a.ts\0`),
	);
	writeFileSync(statusFile, Buffer.from(""));
	const badOid = runStaged();
	assert.equal(badOid.status, 1);
	assert.equal(badOid.stdout, "");
	assert.match(badOid.stderr, /Malformed git ls-files record/i);

	writeFileSync(lsFilesFile, Buffer.from(`100644 ${oid} 0\t\0`));
	const badEmptyPath = runStaged();
	assert.equal(badEmptyPath.status, 1);
	assert.equal(badEmptyPath.stdout, "");
	assert.match(badEmptyPath.stderr, /Malformed git ls-files record/i);

	writeFileSync(lsFilesFile, validLsFiles);
	writeFileSync(statusFile, Buffer.from(" R odd/tasks/new.md\0src/old.ts\0"));
	const yRename = runStaged();
	assert.equal(yRename.status, 1);
	assert.equal(yRename.stdout, "");
	assert.doesNotMatch(yRename.stderr, /Malformed git status record/i);
	assert.match(yRename.stderr, /outside odd\/tasks/i);
	assert.match(yRename.stderr, /src\/old\.ts/);

	writeFileSync(statusFile, Buffer.from(" R odd/tasks/new.md\0"));
	const missingSource = runStaged();
	assert.equal(missingSource.status, 1);
	assert.equal(missingSource.stdout, "");
	assert.match(missingSource.stderr, /missing rename source path/i);

	writeFileSync(statusFile, Buffer.from(""));
	const clean = runStaged();
	assert.equal(clean.status, 0, clean.stderr);
	assert.match(JSON.parse(clean.stdout).artifactRevision, /^candidate:staged:/);
});

test("computeRedRevision rejects baseRef with surrounding whitespace", (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("tests/a.test.ts", "test('a', () => {});\n");
	repo.commitAll("base");

	assert.throws(
		() =>
			computeRedRevision({
				cwd: repo.cwd,
				baseRef: " HEAD ",
				testPaths: ["tests/a.test.ts"],
			}),
		/Invalid baseRef/i,
	);
});

test("CLI red-revision rejects empty comma-separated test path segments", (t) => {
	const repo = createRepo(t);
	repo.write("src/a.ts", "export const a = 1;\n");
	repo.write("tests/a.test.ts", "test('a', () => {});\n");
	repo.write("tests/b.test.ts", "test('b', () => {});\n");
	repo.commitAll("init");

	const emptySegment = runCli(
		[
			"red-revision",
			"--tests",
			"tests/a.test.ts,,tests/b.test.ts",
			"--cwd",
			repo.cwd,
		],
		{ env: repo.env },
	);
	assert.equal(emptySegment.status, 1);
	assert.equal(emptySegment.stdout, "");
	assert.match(emptySegment.stderr, /Invalid path/i);

	const emptyValue = runCli(
		["red-revision", "--tests", "", "--cwd", repo.cwd],
		{ env: repo.env },
	);
	assert.equal(emptyValue.status, 1);
	assert.equal(emptyValue.stdout, "");
	assert.match(emptyValue.stderr, /Invalid path/i);
});

test("computeRedRevision and computeCandidateRevision detect dirty and untracked ignored submodules", (t) => {
	const subRepo = createRepo(t);
	subRepo.write("lib.ts", "export const v = 1;\n");
	subRepo.commitAll("sub init");

	const superRepo = createRepo(t);
	superRepo.write("src/a.ts", "export const a = 1;\n");
	superRepo.write("tests/a.test.ts", "test('a', () => {});\n");
	superRepo.commitAll("super init");
	superRepo.git([
		"-c",
		"protocol.file.allow=always",
		"submodule",
		"add",
		"--quiet",
		subRepo.cwd,
		"deps/sub",
	]);
	superRepo.commitAll("add submodule");
	superRepo.git(["config", "submodule.deps/sub.ignore", "all"]);

	assert.match(
		computeCandidateRevision({ cwd: superRepo.cwd, mode: "head" })
			.artifactRevision,
		/^candidate:head:/,
	);
	assert.match(
		computeCandidateRevision({ cwd: superRepo.cwd, mode: "staged" })
			.artifactRevision,
		/^candidate:staged:/,
	);

	superRepo.write("deps/sub/lib.ts", "export const v = 2;\n");
	assert.throws(
		() => computeCandidateRevision({ cwd: superRepo.cwd, mode: "head" }),
		/dirty outside odd\/tasks.*deps\/sub/i,
	);
	assert.throws(
		() => computeCandidateRevision({ cwd: superRepo.cwd, mode: "staged" }),
		/outside odd\/tasks.*deps\/sub/i,
	);
	assert.throws(
		() =>
			computeRedRevision({
				cwd: superRepo.cwd,
				testPaths: ["tests/a.test.ts"],
			}),
		/Dirty non-test files.*deps\/sub/i,
	);

	superRepo.write("deps/sub/lib.ts", "export const v = 1;\n");
	superRepo.write("deps/sub/untracked.ts", "export const extra = 1;\n");
	assert.throws(
		() => computeCandidateRevision({ cwd: superRepo.cwd, mode: "head" }),
		/dirty outside odd\/tasks.*deps\/sub/i,
	);
	assert.throws(
		() => computeCandidateRevision({ cwd: superRepo.cwd, mode: "staged" }),
		/outside odd\/tasks.*deps\/sub/i,
	);
	assert.throws(
		() =>
			computeRedRevision({
				cwd: superRepo.cwd,
				testPaths: ["tests/a.test.ts"],
			}),
		/Dirty non-test files.*deps\/sub/i,
	);
});
