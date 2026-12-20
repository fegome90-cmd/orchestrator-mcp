import { spawnSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { devNull } from "node:os";
import { isAbsolute, resolve } from "node:path";

export const GIT_MAX_BUFFER = 1024 * 1024;
export const GIT_TIMEOUT_MS = 15_000;
export const BASE_DIFF_ARGS = [
	"diff",
	"--no-ext-diff",
	"--no-textconv",
	"--no-color",
	"--ignore-submodules=none",
	"--no-relative",
	"--no-renames",
	`-O${devNull}`,
] as const;

export type Git = (args: string[], error?: string, input?: string) => Buffer;

export class GitOperationError extends Error {
	constructor(
		readonly status: "ERROR" | "FUERA_DE_ALCANCE" | "SIN_DIFF",
		reason: string,
	) {
		super(reason);
	}
}

export type RawDiffEntry = {
	oldMode: string;
	newMode: string;
	oldOid: string;
	newOid: string;
	change: "A" | "M" | "D";
	path: string;
};

export function hasControlChar(value: string): boolean {
	for (let i = 0; i < value.length; i += 1) {
		const code = value.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
}

export function validPath(path: string): boolean {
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

export function decodeUtf8Strict(bytes: Buffer): string {
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			bytes,
		);
	} catch {
		throw new GitOperationError("FUERA_DE_ALCANCE", "ARCHIVO_NO_ADMITIDO");
	}
}

export function gitReader(
	root: string,
	head: string,
	options?: { maxBuffer?: number },
): { cwd: string; git: Git } {
	if (!isAbsolute(root)) throw new GitOperationError("ERROR", "REPO_INVALIDO");
	let cwd: string;
	try {
		cwd = realpathSync(root);
		if (!statSync(cwd).isDirectory()) throw new Error("not a directory");
	} catch {
		throw new GitOperationError("ERROR", "REPO_INVALIDO");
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
	const maxBuffer = options?.maxBuffer ?? GIT_MAX_BUFFER;
	function git(args: string[], error = "GIT_ERROR", input?: string): Buffer {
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
				maxBuffer,
				timeout: GIT_TIMEOUT_MS,
				killSignal: "SIGKILL",
			},
		);
		if ((r.error as NodeJS.ErrnoException | undefined)?.code === "ENOBUFS")
			throw new GitOperationError("FUERA_DE_ALCANCE", "LIMITE_EXCEDIDO");
		if (r.error || r.status === null)
			throw new GitOperationError("ERROR", "GIT_ERROR");
		if (r.status === 1 && args[0] === "merge-base")
			throw new GitOperationError("FUERA_DE_ALCANCE", "REVISION_NO_ADMITIDA");
		if (r.status !== 0) throw new GitOperationError("ERROR", error);
		return r.stdout;
	}
	const top = git(["rev-parse", "--show-toplevel"], "REPO_INVALIDO")
		.toString()
		.replace(/\n$/, "");
	if (top !== cwd) throw new GitOperationError("ERROR", "REPO_INVALIDO");
	return { cwd, git };
}

export function checkCommits(
	git: Git,
	base: string,
	head: string,
	finalizing: boolean,
): void {
	const types = git(
		["cat-file", "--batch-check=%(objecttype)"],
		"GIT_ERROR",
		`${base}\n${head}\n`,
	).toString();
	if (types !== "commit\ncommit\n") {
		if (finalizing)
			throw new GitOperationError("ERROR", "OBJETO_NO_DISPONIBLE");
		throw new GitOperationError("FUERA_DE_ALCANCE", "REVISION_NO_ADMITIDA");
	}
}

export function assertNoLocalAttributes(cwd: string, git: Git): void {
	const attr = git(["rev-parse", "--git-path", "info/attributes"])
		.toString()
		.replace(/\n$/, "");
	let size: number | undefined;
	try {
		size = statSync(resolve(cwd, attr), { throwIfNoEntry: false })?.size;
	} catch {
		throw new GitOperationError("ERROR", "GIT_ERROR");
	}
	if (size)
		throw new GitOperationError(
			"FUERA_DE_ALCANCE",
			"ATRIBUTOS_LOCALES_NO_ADMITIDOS",
		);
}

export function parseRawDiff(
	raw: Buffer,
	options: {
		maxPaths: number;
		maxPathLimit: number;
		pathLimitUnit: "utf16" | "utf8";
		allowEmpty: boolean;
	},
): RawDiffEntry[] {
	if (!raw.length) {
		if (options.allowEmpty) return [];
		throw new GitOperationError("SIN_DIFF", "DIFF_VACIO");
	}
	const fields = decodeUtf8Strict(raw).split("\0");
	if (fields.pop() !== "" || fields.length % 2)
		throw new GitOperationError("ERROR", "GIT_ERROR");
	if (fields.length / 2 > options.maxPaths)
		throw new GitOperationError("FUERA_DE_ALCANCE", "LIMITE_EXCEDIDO");
	const entries: RawDiffEntry[] = [];
	for (let i = 0; i < fields.length; i += 2) {
		const path = fields[i + 1];
		const entry =
			/^:(\d{6}) (\d{6}) ([a-f0-9]{40}) ([a-f0-9]{40}) ([AMD])$/.exec(
				fields[i],
			);
		if (!entry)
			throw new GitOperationError("FUERA_DE_ALCANCE", "ARCHIVO_NO_ADMITIDO");
		const oldMode = entry[1];
		const newMode = entry[2];
		const oldOid = entry[3];
		const newOid = entry[4];
		const change = entry[5] as "A" | "M" | "D";
		for (const mode of [oldMode, newMode]) {
			if (mode === "000000") continue;
			if (!["100644", "100755"].includes(mode))
				throw new GitOperationError("FUERA_DE_ALCANCE", "ARCHIVO_NO_ADMITIDO");
		}
		if (!validPath(path))
			throw new GitOperationError("FUERA_DE_ALCANCE", "RUTA_NO_ADMITIDA");
		const pathLen =
			options.pathLimitUnit === "utf16"
				? path.length
				: Buffer.byteLength(path, "utf8");
		if (pathLen > options.maxPathLimit)
			throw new GitOperationError("FUERA_DE_ALCANCE", "LIMITE_EXCEDIDO");
		entries.push({ oldMode, newMode, oldOid, newOid, change, path });
	}
	return entries;
}
