import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" };
const lefthookVersion = "2.2.2";

function runLefthook() {
	const version = spawnSync("lefthook", ["version"], { env, encoding: "utf8" });
	if (version.status !== 0 || version.stdout.trim() !== lefthookVersion) {
		console.error(`Pre-commit: se requiere Lefthook ${lefthookVersion} en PATH. Consulta README.es.md.`);
		return 1;
	}

	// In v2.2.2, stage_fixed: false alone does not disable hiding unstaged changes.
	const result = spawnSync("lefthook", ["run", "--no-stage-fixed", "--no-auto-install", "--skip-lfs", "pre-commit"], {
		env,
		stdio: "inherit",
	});
	return result.status ?? 1;
}

function git(args) {
	return execFileSync("git", ["--no-replace-objects", "-c", "core.fsmonitor=false", ...args], {
		env,
		maxBuffer: 64 * 1024 * 1024,
		stdio: ["ignore", "pipe", "pipe"],
	});
}

function stagedFiles() {
	// --raw -z gives NUL-delimited header/path pairs, with the exact destination blob ID.
	const diff = git([
		"diff", "--cached", "--raw", "-z", "--no-abbrev", "--no-renames", "--no-ext-diff",
		"--no-textconv", "--ignore-submodules=none", "--diff-filter=AMT", "--",
		":(top,glob)src/**/*.ts", ":(top,glob)tests/**/*.ts", ":(top,glob)examples/tdd/*.mjs",
		":(top,glob)tests/tdd-helper.test.mjs",
	]);
	const records = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(diff).split("\0");
	const files = [];
	for (let i = 0; i < records.length - 1; i += 2) {
		const [, oid] = /^:[0-7]{6} 100(?:644|755) [0-9a-f]+ ([0-9a-f]+) [AMT]$/.exec(records[i]) ?? [];
		const path = records[i + 1];
		if (!oid || !path || path.split("/").some((part) => !part || part === "." || part === "..") ||
			(process.platform === "win32" && /[\\:]/.test(path))) {
			throw new Error("unsupported index entry");
		}
		files.push({ path, oid });
	}
	return files;
}

function checkStaged() {
	const files = stagedFiles();
	if (files.length === 0) return 0;

	const root = process.cwd();
	const biome = join(root, "node_modules", "@biomejs", "biome", "bin", "biome");
	if (!existsSync(biome)) {
		console.error("Pre-commit: falta Biome en este worktree. Ejecuta npm ci.");
		return 1;
	}

	// Biome checks real files in a private snapshot, never the worktree versions.
	const snapshot = mkdtempSync(join(tmpdir(), "orchestrator-staged-"));
	try {
		copyFileSync(join(root, "biome.json"), join(snapshot, "biome.json"));
		const roots = new Set();
		for (const { path, oid } of files) {
			const dest = join(snapshot, path);
			mkdirSync(dirname(dest), { recursive: true });
			writeFileSync(dest, git(["cat-file", "blob", oid]), { flag: "wx" });
			roots.add(path.split("/", 1)[0]);
		}

		const result = spawnSync(process.execPath, [biome, "check", "--error-on-warnings", ...roots], {
			cwd: snapshot,
			stdio: "ignore",
		});
		if (result.status === 0) return 0;

		// Do not log snippets of staged content or raw filenames to hook output.
		const paths = files.map(({ path }) => JSON.stringify(path)).join(", ");
		console.error(`Pre-commit: Biome rechazó el contenido staged. Revisa lint, formato e imports en: ${paths}.`);
		return 1;
	} finally {
		rmSync(snapshot, { recursive: true, force: true });
	}
}

try {
	process.exitCode = process.argv[2] === "--lefthook" ? runLefthook() : checkStaged();
} catch {
	console.error("Pre-commit: no se pudo comprobar el índice de forma segura. Revisa Git y la configuración local de Biome.");
	process.exitCode = 1;
}
