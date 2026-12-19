import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const PROFILES = Object.assign(Object.create(null), {
	minimal: [
		{ id: "check", check: "Run npm run check with zero warnings or errors" },
		{
			id: "green",
			check: "Run focused tests for the changed behavior and observe pass",
		},
	],
	strict_tdd: [
		{
			id: "tdd_red",
			check:
				"Capture failing test execution on base-tree + test OIDs before editing production code",
		},
		{
			id: "tdd_green",
			check:
				"Write minimal production code and confirm test passes by execution",
		},
		{
			id: "tdd_triangulate",
			check:
				"Cover happy path + edge cases (or record explicit single-scenario reason) and refactor green",
		},
		{
			id: "tdd_verify",
			check:
				"Independent host observation (spot-check or fresh probes) matches candidate revision",
		},
	],
});

const EXCLUDED_NARRATIVE_PREFIX = "odd/tasks/";
const NARRATIVE_PREFIX_BYTES = Buffer.from("odd/tasks");
const GIT_ENV_VARS_TO_DELETE = [
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_INDEX_FILE",
	"GIT_COMMON_DIR",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_PREFIX",
];
const LS_FILES_META_PATTERN = /^[0-7]{6} ([0-9a-f]{40}|[0-9a-f]{64}) ([0-3])$/;

function sha256(input) {
	return createHash("sha256").update(input).digest("hex");
}

function compareLex(a, b) {
	return a < b ? -1 : a > b ? 1 : 0;
}

function runGit(cwd, args) {
	const env = { ...process.env };
	for (const key of GIT_ENV_VARS_TO_DELETE) {
		delete env[key];
	}
	env.GIT_OPTIONAL_LOCKS = "0";
	env.GIT_NO_LAZY_FETCH = "1";
	return execFileSync(
		"git",
		["--no-replace-objects", "-c", "core.fsmonitor=false", ...args],
		{
			cwd,
			env,
			maxBuffer: 64 * 1024 * 1024,
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
}

function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}

function decodeUtf8Strict(buffer) {
	return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
		buffer,
	);
}

function realpathNative(path) {
	return typeof realpathSync.native === "function"
		? realpathSync.native(path)
		: realpathSync(path);
}

function resolveRepoRoot(cwd) {
	let toplevel;
	try {
		toplevel = decodeUtf8Strict(
			runGit(cwd, ["rev-parse", "--show-toplevel"]),
		).replace(/\r?\n$/, "");
	} catch (error) {
		throw new Error(
			`Unable to resolve git repository root from ${cwd}: ${errorMessage(error)}`,
		);
	}
	if (!toplevel) {
		throw new Error(
			`Unable to resolve git repository root from ${cwd}: empty toplevel path`,
		);
	}
	return realpathNative(toplevel);
}

function isExcludedNarrativePath(relPath) {
	const lower = relPath.toLowerCase();
	return lower === "odd/tasks" || lower.startsWith(EXCLUDED_NARRATIVE_PREFIX);
}

function isReservedOrExcludedPath(relPath) {
	const lower = relPath.toLowerCase();
	return (
		isExcludedNarrativePath(relPath) ||
		lower === ".git" ||
		lower.startsWith(".git/")
	);
}

function normalizeRelativePath(rawPath) {
	if (typeof rawPath !== "string") {
		throw new Error("Invalid path: expected string");
	}
	const trimmed = rawPath.trim();
	if (!trimmed || trimmed !== rawPath || trimmed.includes("\0")) {
		throw new Error(`Invalid path: ${JSON.stringify(rawPath)}`);
	}
	if (
		isAbsolute(trimmed) ||
		trimmed.startsWith("/") ||
		trimmed.includes("\\") ||
		trimmed.includes(":")
	) {
		throw new Error(
			`Invalid path: must be a clean relative POSIX path (${trimmed})`,
		);
	}
	const segments = trimmed.split("/");
	if (segments.some((part) => !part || part === "." || part === "..")) {
		throw new Error(`Invalid path segment in ${trimmed}`);
	}
	if (isReservedOrExcludedPath(trimmed)) {
		throw new Error(
			`Invalid path: testPaths cannot reside under odd/tasks/ or .git/ (${trimmed})`,
		);
	}
	return trimmed;
}

function resolveCanonicalTestFile(repoRootReal, relPath) {
	const candidate = resolve(repoRootReal, relPath);
	const prefix = repoRootReal.endsWith(sep)
		? repoRootReal
		: `${repoRootReal}${sep}`;
	let targetReal;
	try {
		targetReal = realpathNative(candidate);
	} catch (error) {
		throw new Error(
			`Unable to resolve test file (missing file or broken symlink): ${relPath}: ${errorMessage(error)}`,
		);
	}
	if (targetReal !== repoRootReal && !targetReal.startsWith(prefix)) {
		throw new Error(`Path escapes repository root: ${relPath}`);
	}
	const stats = statSync(targetReal);
	if (!stats.isFile()) {
		throw new Error(`Path is not a regular file: ${relPath}`);
	}
	const canonicalRel = relative(repoRootReal, targetReal).split(sep).join("/");
	if (isReservedOrExcludedPath(canonicalRel)) {
		throw new Error(
			`Invalid path: testPaths cannot resolve into odd/tasks/ or .git/ (${relPath})`,
		);
	}
	return { targetReal, canonicalRel };
}

function isSameSingleDirectoryEntry(
	repoRootReal,
	declaredRelPath,
	dirtyRelPath,
) {
	if (declaredRelPath.toLowerCase() !== dirtyRelPath.toLowerCase()) {
		return false;
	}
	const partsA = declaredRelPath.split("/");
	const partsB = dirtyRelPath.split("/");
	if (partsA.length !== partsB.length || partsA.length === 0) {
		return false;
	}
	try {
		let currentDir = repoRootReal;
		for (let i = 0; i < partsA.length; i++) {
			const targetLower = partsA[i].toLowerCase();
			const entries = readdirSync(currentDir);
			const matching = entries.filter(
				(name) => name.toLowerCase() === targetLower,
			);
			if (matching.length !== 1 || matching[0] !== partsB[i]) {
				return false;
			}
			const statA = lstatSync(join(currentDir, partsA[i]));
			const statB = lstatSync(join(currentDir, partsB[i]));
			if (
				statA.isSymbolicLink() !== statB.isSymbolicLink() ||
				statA.dev !== statB.dev ||
				statA.ino !== statB.ino
			) {
				return false;
			}
			currentDir = join(currentDir, matching[0]);
		}
		const declaredReal = realpathNative(resolve(repoRootReal, declaredRelPath));
		const dirtyReal = realpathNative(resolve(repoRootReal, dirtyRelPath));
		if (declaredReal !== dirtyReal) {
			return false;
		}
		const declaredStats = statSync(declaredReal);
		const dirtyStats = statSync(dirtyReal);
		return (
			declaredStats.dev === dirtyStats.dev &&
			declaredStats.ino === dirtyStats.ino
		);
	} catch {
		return false;
	}
}

function startsWithAsciiLowercase(buffer, asciiLowercasePrefix) {
	if (buffer.length < asciiLowercasePrefix.length) return false;
	for (let i = 0; i < asciiLowercasePrefix.length; i++) {
		let byte = buffer[i];
		if (byte >= 0x41 && byte <= 0x5a) byte += 0x20;
		if (byte !== asciiLowercasePrefix[i]) return false;
	}
	return true;
}

function bufferPathIsExcludedNarrative(pathBuf) {
	if (!startsWithAsciiLowercase(pathBuf, NARRATIVE_PREFIX_BYTES)) return false;
	if (pathBuf.length === NARRATIVE_PREFIX_BYTES.length) return true;
	return pathBuf[NARRATIVE_PREFIX_BYTES.length] === 0x2f;
}

function splitNulBuffer(buffer) {
	const records = [];
	let start = 0;
	for (let i = 0; i < buffer.length; i++) {
		if (buffer[i] === 0x00) {
			records.push(buffer.subarray(start, i));
			start = i + 1;
		}
	}
	if (start < buffer.length) {
		records.push(buffer.subarray(start));
	}
	return records;
}

function parseNulTabRecords(buffer, label) {
	const records = splitNulBuffer(buffer);
	return records.map((record) => {
		const tabIndex = record.indexOf(0x09);
		if (tabIndex <= 0 || tabIndex >= record.length - 1) {
			throw new Error(`Malformed git ${label} record`);
		}
		const metaBuf = record.subarray(0, tabIndex);
		const pathBuf = record.subarray(tabIndex + 1);
		if (bufferPathIsExcludedNarrative(pathBuf)) {
			return { excluded: true };
		}
		return {
			excluded: false,
			meta: decodeUtf8Strict(metaBuf),
			path: decodeUtf8Strict(pathBuf),
		};
	});
}

function decodeUtf8Loose(buffer) {
	return new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(
		buffer,
	);
}

function parsePorcelainZ(buffer) {
	const records = splitNulBuffer(buffer);
	const entries = [];
	for (let i = 0; i < records.length; i++) {
		const record = records[i];
		if (record.length < 4 || record[2] !== 0x20) {
			throw new Error("Malformed git status record");
		}
		const x = String.fromCharCode(record[0]);
		const y = String.fromCharCode(record[1]);
		const pathBuf = record.subarray(3);
		let originalPathBuf;
		if (x === "R" || x === "C" || y === "R" || y === "C") {
			if (i + 1 >= records.length) {
				throw new Error(
					"Malformed git status record: missing rename source path",
				);
			}
			originalPathBuf = records[i + 1];
			if (originalPathBuf.length === 0) {
				throw new Error(
					"Malformed git status record: empty rename source path",
				);
			}
			i++;
		}
		entries.push({ x, y, pathBuf, originalPathBuf });
	}
	return entries;
}

function statusEntryIsExcluded(entry) {
	if (!bufferPathIsExcludedNarrative(entry.pathBuf)) return false;
	if (
		entry.originalPathBuf &&
		!bufferPathIsExcludedNarrative(entry.originalPathBuf)
	) {
		return false;
	}
	return true;
}

function statusEntryOffendingPathBuf(entry) {
	if (
		entry.originalPathBuf &&
		!bufferPathIsExcludedNarrative(entry.originalPathBuf)
	) {
		return entry.originalPathBuf;
	}
	return entry.pathBuf;
}

function formatPathList(paths) {
	return [...new Set(paths)].sort(compareLex).join(", ");
}

function assertHeadStatusClean(statusEntries) {
	const offending = [];
	for (const entry of statusEntries) {
		if (statusEntryIsExcluded(entry)) continue;
		offending.push(decodeUtf8Loose(statusEntryOffendingPathBuf(entry)));
	}
	if (offending.length > 0) {
		throw new Error(
			`Worktree or index is dirty outside odd/tasks/; commit changes before computing candidate:head revision: ${formatPathList(offending)}`,
		);
	}
}

function assertStagedStatusClean(statusEntries) {
	const unmerged = [];
	const untracked = [];
	const intentToAdd = [];
	const unstaged = [];
	for (const entry of statusEntries) {
		if (statusEntryIsExcluded(entry)) continue;
		const { x, y } = entry;
		const path = decodeUtf8Loose(statusEntryOffendingPathBuf(entry));
		if (
			x === "U" ||
			y === "U" ||
			(x === "A" && y === "A") ||
			(x === "D" && y === "D")
		) {
			unmerged.push(path);
			continue;
		}
		if (x === "?" && y === "?") {
			untracked.push(path);
			continue;
		}
		if (x === " " && y === "A") {
			intentToAdd.push(path);
			continue;
		}
		if (y !== " ") {
			unstaged.push(path);
		}
	}
	if (unmerged.length > 0) {
		throw new Error(
			`Unmerged working tree entries outside odd/tasks/; resolve conflicts before computing candidate:staged revision: ${formatPathList(unmerged)}`,
		);
	}
	if (untracked.length > 0) {
		throw new Error(
			`Untracked files outside odd/tasks/; stage or remove before computing candidate:staged revision: ${formatPathList(untracked)}`,
		);
	}
	if (intentToAdd.length > 0) {
		throw new Error(
			`Intent-to-add index entry outside odd/tasks/: ${formatPathList(intentToAdd)}`,
		);
	}
	if (unstaged.length > 0) {
		throw new Error(
			`Unstaged working tree edits outside odd/tasks/; stage changes before computing candidate:staged revision: ${formatPathList(unstaged)}`,
		);
	}
}

/**
 * Return typed acceptance criteria for the named evidence profile (`minimal` or `strict_tdd`).
 * Each returned object matches orchestrator-mcp's `{ id, check }` criterion schema.
 */
export function buildTddCriteria(profile = "strict_tdd") {
	const criteria = Object.hasOwn(PROFILES, profile)
		? PROFILES[profile]
		: undefined;
	if (!criteria) {
		throw new Error(
			`Unknown profile: ${String(profile)} (expected "minimal" or "strict_tdd")`,
		);
	}
	return criteria.map((item) => ({ ...item }));
}

/**
 * Derive an immutable RED-phase artifact revision binding a base Git tree and sorted test file bytes.
 * Never mutates the Git index or working tree. Rejects paths inside `odd/tasks/` or `.git/`,
 * paths escaping the repository root (including via symlinks), and dirty production files
 * relative to `baseRef`.
 */
export function computeRedRevision({
	cwd = process.cwd(),
	baseRef = "HEAD",
	testPaths,
} = {}) {
	if (
		typeof baseRef !== "string" ||
		!baseRef ||
		baseRef !== baseRef.trim() ||
		baseRef.startsWith("-")
	) {
		throw new Error(`Invalid baseRef: ${JSON.stringify(baseRef)}`);
	}
	if (!Array.isArray(testPaths) || testPaths.length === 0) {
		throw new Error("Invalid testPaths: non-empty array is required");
	}
	const uniqueSorted = [...new Set(testPaths.map(normalizeRelativePath))].sort(
		compareLex,
	);
	const repoRootReal = resolveRepoRoot(cwd);
	let baseTree;
	try {
		baseTree = runGit(repoRootReal, [
			"rev-parse",
			"--verify",
			`${baseRef}^{tree}`,
		])
			.toString("utf8")
			.trim();
	} catch (error) {
		throw new Error(
			`Unable to resolve baseRef "${baseRef}" tree (unborn HEAD or unknown ref): ${errorMessage(error)}`,
		);
	}

	const seenTargets = new Set();
	const seenIdentities = new Set();
	const resolvedEntries = uniqueSorted.map((relPath) => {
		const resolvedEntry = resolveCanonicalTestFile(repoRootReal, relPath);
		const { targetReal } = resolvedEntry;
		const stats = statSync(targetReal);
		const identity = `${stats.dev}:${stats.ino}`;
		if (seenTargets.has(targetReal) || seenIdentities.has(identity)) {
			throw new Error(
				`Duplicate canonical test target: ${relPath} resolves to the same file as another test path`,
			);
		}
		seenTargets.add(targetReal);
		seenIdentities.add(identity);
		const declaredLstat = lstatSync(resolve(repoRootReal, relPath));
		return {
			relPath,
			...resolvedEntry,
			identity,
			lstatDev: declaredLstat.dev,
			lstatIno: declaredLstat.ino,
			lstatIsSymlink: declaredLstat.isSymbolicLink(),
		};
	});

	const allowedExactPaths = new Set(
		resolvedEntries.map((entry) => entry.relPath),
	);
	const entriesByLowerPath = new Map();
	for (const entry of resolvedEntries) {
		const lower = entry.relPath.toLowerCase();
		const existing = entriesByLowerPath.get(lower);
		if (existing) {
			existing.push(entry);
		} else {
			entriesByLowerPath.set(lower, [entry]);
		}
	}

	const workingDiff = splitNulBuffer(
		runGit(repoRootReal, [
			"diff",
			"--no-renames",
			"--ignore-submodules=none",
			"--name-only",
			"-z",
			baseRef,
		]),
	);
	const stagedDiff = splitNulBuffer(
		runGit(repoRootReal, [
			"diff",
			"--cached",
			"--no-renames",
			"--ignore-submodules=none",
			"--name-only",
			"-z",
			baseRef,
		]),
	);
	const untracked = splitNulBuffer(
		runGit(repoRootReal, ["ls-files", "--others", "--exclude-standard", "-z"]),
	);
	const dirtyPaths = [];
	for (const pathBuf of [...workingDiff, ...stagedDiff, ...untracked]) {
		if (pathBuf.length === 0) continue;
		if (bufferPathIsExcludedNarrative(pathBuf)) continue;
		let path;
		try {
			path = decodeUtf8Strict(pathBuf);
		} catch {
			throw new Error(
				"Non-UTF-8 dirty path outside odd/tasks/ cannot be verified for RED revision",
			);
		}
		dirtyPaths.push(path);
	}
	const dirtyByLower = new Map();
	for (const path of dirtyPaths) {
		const lower = path.toLowerCase();
		const spellings = dirtyByLower.get(lower);
		if (spellings) {
			spellings.add(path);
		} else {
			dirtyByLower.set(lower, new Set([path]));
		}
	}
	let gitSpellingsByLower;
	const getGitSpellingsByLower = (targetLower) => {
		if (!gitSpellingsByLower) {
			gitSpellingsByLower = new Map();
			const addSpelling = (path) => {
				const lower = path.toLowerCase();
				const spellings = gitSpellingsByLower.get(lower);
				if (spellings) {
					spellings.add(path);
				} else {
					gitSpellingsByLower.set(lower, new Set([path]));
				}
			};
			const rawEntries = [
				...splitNulBuffer(runGit(repoRootReal, ["ls-files", "-z"])),
				...splitNulBuffer(
					runGit(repoRootReal, ["ls-tree", "-r", "--name-only", "-z", baseRef]),
				),
			];
			for (const buf of rawEntries) {
				if (buf.length === 0) continue;
				if (bufferPathIsExcludedNarrative(buf)) continue;
				let decoded;
				try {
					decoded = decodeUtf8Strict(buf);
				} catch {
					continue;
				}
				addSpelling(decoded);
			}
			for (const spellings of dirtyByLower.values()) {
				for (const spelling of spellings) {
					addSpelling(spelling);
				}
			}
		}
		return gitSpellingsByLower.get(targetLower);
	};
	const offending = [];
	for (const path of new Set(dirtyPaths)) {
		if (allowedExactPaths.has(path)) continue;
		const lower = path.toLowerCase();
		const matches = entriesByLowerPath.get(lower);
		if (matches?.length !== 1 || (dirtyByLower.get(lower)?.size ?? 0) > 1) {
			offending.push(path);
			continue;
		}
		if ((getGitSpellingsByLower(lower)?.size ?? 0) !== 1) {
			offending.push(path);
			continue;
		}
		const lowerMatch = matches[0];
		const dirtyFull = resolve(repoRootReal, path);
		let sameEntry = isSameSingleDirectoryEntry(
			repoRootReal,
			lowerMatch.relPath,
			path,
		);
		if (sameEntry) {
			try {
				const dirtyLstat = lstatSync(dirtyFull);
				const dirtyReal = realpathNative(dirtyFull);
				const dirtyStats = statSync(dirtyReal);
				sameEntry =
					dirtyLstat.isSymbolicLink() === lowerMatch.lstatIsSymlink &&
					dirtyLstat.dev === lowerMatch.lstatDev &&
					dirtyLstat.ino === lowerMatch.lstatIno &&
					dirtyReal === lowerMatch.targetReal &&
					`${dirtyStats.dev}:${dirtyStats.ino}` === lowerMatch.identity;
			} catch {
				sameEntry = false;
			}
		}
		if (!sameEntry) {
			offending.push(path);
		}
	}
	if (offending.length > 0) {
		throw new Error(
			`Dirty non-test files relative to ${baseRef}: ${formatPathList(offending)}; capture RED revision before modifying production code`,
		);
	}

	const manifestLines = resolvedEntries.map(({ relPath, targetReal }) => {
		const fileDigest = sha256(readFileSync(targetReal));
		return `${relPath}\0${fileDigest}\n`;
	});
	const testsDigest = sha256(manifestLines.join(""));
	const artifactRevision = `red:${baseTree.slice(0, 12)}:${testsDigest.slice(0, 16)}`;

	return {
		artifactRevision,
		baseRef,
		baseTree,
		testsDigest,
		testPaths: uniqueSorted,
		note: "Informational RED revision over base tree and test bytes; not tamper-proof against local same-user writes.",
	};
}

/**
 * Derive a candidate artifact revision from `HEAD` (`mode: "head"`) or staged index (`mode: "staged"`),
 * excluding narrative task directories under `odd/tasks/` (fixed; case-insensitive) so updating task
 * notes does not stale code evidence. Fails closed on dirty/untracked worktrees, unstaged edits,
 * unmerged index entries, and intent-to-add entries outside `odd/tasks/`.
 */
export function computeCandidateRevision({
	cwd = process.cwd(),
	mode = "head",
} = {}) {
	if (mode !== "head" && mode !== "staged") {
		throw new Error(`Unknown mode: ${mode} (expected "head" or "staged")`);
	}
	const repoRootReal = resolveRepoRoot(cwd);
	let headTree;
	let records;
	if (mode === "head") {
		try {
			headTree = runGit(repoRootReal, ["rev-parse", "--verify", "HEAD^{tree}"])
				.toString("utf8")
				.trim();
		} catch (error) {
			throw new Error(
				`Unable to resolve HEAD tree (unborn HEAD or missing HEAD tree): ${errorMessage(error)}`,
			);
		}
		records = parseNulTabRecords(
			runGit(repoRootReal, ["ls-tree", "-r", "-z", "HEAD"]),
			"ls-tree",
		);
	} else {
		records = parseNulTabRecords(
			runGit(repoRootReal, ["ls-files", "-s", "-z"]),
			"ls-files",
		);
	}

	const included = [];
	let excludedCount = 0;
	for (const entry of records) {
		if (entry.excluded) {
			excludedCount++;
			continue;
		}
		if (mode === "staged") {
			const match = LS_FILES_META_PATTERN.exec(entry.meta);
			if (!match) {
				throw new Error(`Malformed git ls-files record for ${entry.path}`);
			}
			const oid = match[1];
			const stage = match[2];
			if (stage !== "0") {
				throw new Error(`Unmerged index entry: ${entry.path} (stage ${stage})`);
			}
			if (/^0+$/.test(oid)) {
				throw new Error(`Intent-to-add index entry: ${entry.path}`);
			}
		}
		included.push(`${entry.meta}\t${entry.path}\0`);
	}

	const statusEntries = parsePorcelainZ(
		runGit(repoRootReal, [
			"status",
			"--porcelain=v1",
			"-z",
			"--untracked-files=all",
			"--ignore-submodules=none",
		]),
	);
	if (mode === "head") {
		assertHeadStatusClean(statusEntries);
	} else {
		assertStagedStatusClean(statusEntries);
	}

	if (included.length === 0) {
		throw new Error(
			"Cannot compute candidate revision: no non-excluded files found",
		);
	}
	included.sort(compareLex);

	const filteredDigest = sha256(included.join(""));
	const artifactRevision = `candidate:${mode}:${filteredDigest.slice(0, 24)}`;

	return {
		mode,
		artifactRevision,
		...(headTree ? { headTree } : {}),
		filteredDigest,
		includedCount: included.length,
		excludedCount,
		excludePrefixes: [EXCLUDED_NARRATIVE_PREFIX],
		excludedPrefix: EXCLUDED_NARRATIVE_PREFIX,
	};
}

function parseSubcommandArgs(args, options) {
	const { values, tokens } = parseArgs({
		args,
		options,
		strict: true,
		allowPositionals: false,
		tokens: true,
	});
	if (tokens.some((token) => token.kind === "option-terminator")) {
		throw new Error("Unexpected argument: --");
	}
	const counts = new Map();
	for (const token of tokens) {
		if (token.kind !== "option") continue;
		const count = (counts.get(token.name) ?? 0) + 1;
		if (count > 1 && options[token.name]?.multiple !== true) {
			throw new Error(`Duplicate option: --${token.name}`);
		}
		counts.set(token.name, count);
	}
	return values;
}

function runCli(argv) {
	const [subcommand, ...rest] = argv;
	switch (subcommand) {
		case "criteria": {
			const values = parseSubcommandArgs(rest, {
				profile: { type: "string" },
			});
			return buildTddCriteria(values.profile ?? "strict_tdd");
		}
		case "red-revision": {
			const values = parseSubcommandArgs(rest, {
				cwd: { type: "string" },
				base: { type: "string" },
				tests: { type: "string", multiple: true },
			});
			const cwd = values.cwd ?? process.cwd();
			const baseRef = values.base ?? "HEAD";
			const rawTests = values.tests ?? [];
			const testPaths = rawTests.flatMap((value) => value.split(","));
			return computeRedRevision({ cwd, baseRef, testPaths });
		}
		case "candidate-revision": {
			const values = parseSubcommandArgs(rest, {
				cwd: { type: "string" },
				mode: { type: "string" },
			});
			const cwd = values.cwd ?? process.cwd();
			const mode = values.mode ?? "head";
			return computeCandidateRevision({ cwd, mode });
		}
		default:
			throw new Error(
				`Unknown subcommand: ${subcommand ?? "(none)"}. Expected: criteria | red-revision | candidate-revision`,
			);
	}
}

const isEntrypoint =
	typeof process.argv[1] === "string" &&
	existsSync(process.argv[1]) &&
	realpathSync(process.argv[1]) ===
		realpathSync(fileURLToPath(import.meta.url));

if (isEntrypoint) {
	try {
		const output = runCli(process.argv.slice(2));
		process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		process.stderr.write(`tdd-evidence error: ${message}\n`);
		process.exitCode = 1;
	}
}
