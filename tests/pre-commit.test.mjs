import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/check-staged.mjs", import.meta.url));
const nodeModules = fileURLToPath(new URL("../node_modules", import.meta.url));
const good = "export const example = 1;\n";
const formatError = "export const example=1\n";
const lintWarning = "export function example(value: any): unknown {\n\treturn value;\n}\n";

function fixture(t) {
	const cwd = mkdtempSync(join(tmpdir(), "orchestrator-pre-commit-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const env = {
		PATH: process.env.PATH,
		SystemRoot: process.env.SystemRoot,
		HOME: cwd,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: join(cwd, "empty-git-config"),
	};
	function git(args, input) {
		const result = spawnSync("git", args, { cwd, env, input, encoding: "utf8" });
		assert.ifError(result.error);
		assert.equal(result.status, 0, result.stderr);
		return result.stdout;
	}
	git(["init", "--quiet", "--template="]);
	copyFileSync(new URL("../biome.json", import.meta.url), join(cwd, "biome.json"));
	symlinkSync(nodeModules, join(cwd, "node_modules"), "junction");

	return {
		verify(path, staged, unstaged, expectedStatus, expectedError = "", otherFiles = {}) {
			const oid = git(["hash-object", "-w", "--stdin"], staged).trim();
			git(["update-index", "-z", "--index-info"], `100644 ${oid}\t${path}\0`);
			const files = { ...otherFiles, [path]: unstaged };
			for (const [name, contents] of Object.entries(files)) {
				const dest = join(cwd, name);
				mkdirSync(dirname(dest), { recursive: true });
				writeFileSync(dest, contents);
			}
			const index = join(cwd, git(["rev-parse", "--git-path", "index"]).trim());
			const indexHash = () => createHash("sha256").update(readFileSync(index)).digest("hex");
			const before = indexHash();
			const result = spawnSync(process.execPath, [script], { cwd, env, encoding: "utf8" });

			assert.equal(indexHash(), before, "index bytes changed");
			for (const [name, contents] of Object.entries(files)) {
				assert.equal(readFileSync(join(cwd, name), "utf8"), contents, "worktree bytes changed");
			}
			assert.equal(existsSync(join(cwd, "HOOK_RAN")), false, "a filename ran as shell code");
			assert.ifError(result.error);
			assert.equal(result.signal, null);
			assert.equal(result.status, expectedStatus, result.stderr);
			assert.equal(result.stdout, "");
			assert.equal(result.stderr, expectedError);
		},
	};
}

function rejected(path) {
	return `Pre-commit: Biome rechazó el contenido staged. Revisa lint, formato e imports en: ${JSON.stringify(path)}.\n`;
}

test("pre-commit rejects staged formatting problems even when the worktree fixes them", (t) => {
	const path = "src/example.ts";
	fixture(t).verify(path, formatError, good, 1, rejected(path));
});

test("pre-commit accepts good staged content even when the worktree breaks it", (t) => {
	fixture(t).verify("src/example.ts", good, formatError, 0);
});

test("pre-commit rejects a lint warning in a formatted staged test", (t) => {
	const path = "tests/example.test.ts";
	fixture(t).verify(path, lintWarning, lintWarning, 1, rejected(path));
});

test("pre-commit does nothing when only non-TypeScript changes are staged", (t) => {
	fixture(t).verify("README.md", "# Docs\n", "# Docs\n", 0, "", { "src/unstaged.ts": formatError });
});

test("pre-commit checks a hostile filename without interpreting it", (t) => {
	const newline = process.platform === "win32" ? " " : "\n";
	const path = `src/- space '$(touch HOOK_RAN);${newline}file.ts`;
	fixture(t).verify(path, formatError, good, 1, rejected(path));
});

test("pre-commit rejects staged formatting problems in the TDD evidence helper when the worktree fixes them", (t) => {
	const path = "examples/tdd/tdd-evidence.mjs";
	fixture(t).verify(path, formatError, good, 1, rejected(path));
});

test("pre-commit accepts good staged content in the TDD evidence helper even when the worktree breaks it", (t) => {
	fixture(t).verify("examples/tdd/tdd-evidence.mjs", good, formatError, 0);
});
