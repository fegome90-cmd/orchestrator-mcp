import { randomBytes } from "node:crypto";
import {
	chmodSync,
	closeSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { chromium } from "playwright";
import { z } from "zod";

const html = readFileSync(new URL("./r1-picker.html", import.meta.url), "utf8");
const launchWindow = () => chromium.launch({
	headless: false,
	channel: process.env.R1_PICKER_CHANNEL === "chrome" ? "chrome" : undefined,
});

const CAPABILITIES = ["approval-required", "auto-accept-edits", "auto", "full-access"];
const ROLES = ["implementation", "review", "research", "test", "design", "general"];
const NATIVE_TYPES = ["self", "research", "image-generator"];
const DELEGATE_ISOLATIONS = ["shared", "worktree"];
const NATIVE_ISOLATIONS = ["inherit", "share", "branch"];
const INTERACTION_MODES = ["default", "plan"];
const MAX_CATALOG_BYTES = 1_000_000;
const MAX_PRESETS = 32;
const MAX_PRESETS_BYTES = 262_144;
const DEFAULT_TIMEOUT_MS = 180_000;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const IDENTIFIER_FORBIDDEN = /[\s"<>]/;
const unique = (values) => new Set(values).size === values.length;

const labelSchema = z.string().min(1).max(240).refine(
	(value) => value.trim().length > 0 && !CONTROL_CHARACTERS.test(value),
	"Expected a non-empty label up to 240 characters without control characters.",
);
const identifierSchema = labelSchema.refine(
	(value) => !IDENTIFIER_FORBIDDEN.test(value),
	"Identifier contains forbidden characters.",
);
const presetNameSchema = z.string().trim().min(1).max(80).refine(
	(value) => !CONTROL_CHARACTERS.test(value),
	"Invalid preset name.",
);
const workerIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/, "Invalid worker id.");
const workerNameSchema = z.string().trim().min(1).max(80).refine(
	(value) => !CONTROL_CHARACTERS.test(value),
	"Invalid worker name.",
);
const capabilitySchema = z.enum(CAPABILITIES);
const roleSchema = z.enum(ROLES);
const nativeTypeSchema = z.enum(NATIVE_TYPES);
const interactionModeSchema = z.enum(INTERACTION_MODES);

const effortSchema = z.object({
	id: identifierSchema,
	values: z.array(identifierSchema).min(1).refine(unique, "Duplicate effort values."),
}).strict();

const catalogModelSchema = z.object({
	id: identifierSchema,
	label: labelSchema,
	effort: effortSchema.nullish(),
	supportsOrchestratorPhases: z.boolean().optional(),
}).strict();

export const providerSchema = z.object({
	id: identifierSchema,
	label: labelSchema,
	canDirect: z.boolean(),
	canWork: z.boolean(),
	canNativeSubagent: z.boolean().optional(),
	modes: z.array(capabilitySchema).refine(unique, "Duplicate modes."),
	models: z.array(catalogModelSchema).max(2000).refine(
		(models) => unique(models.map((model) => model.id)),
		"Duplicate model ids.",
	),
	partial: z.boolean().optional(),
	note: labelSchema.nullish(),
	blockedLabel: labelSchema.nullish(),
	directorBlockedLabel: labelSchema.nullish(),
}).strict().superRefine((provider, ctx) => {
	if ((provider.canDirect || provider.canWork) && (provider.modes.length === 0 || provider.models.length === 0)) {
		ctx.addIssue({
			code: "custom",
			path: ["modes"],
			message: "An enabled role requires at least one mode and one model.",
		});
	}
});

export const catalogSchema = z.array(providerSchema).min(1).max(64).superRefine((providers, ctx) => {
	if (!unique(providers.map((provider) => provider.id))) {
		ctx.addIssue({ code: "custom", path: [], message: "Duplicate provider ids." });
	}
});

function normalizeCatalog(catalog) {
	return catalog.map((provider) => ({
		id: provider.id,
		label: provider.label,
		canDirect: provider.canDirect,
		canWork: provider.canWork,
		canNativeSubagent: provider.canNativeSubagent === true,
		modes: [...provider.modes],
		models: provider.models.map((model) => ({
			id: model.id,
			label: model.label,
			effort: model.effort == null ? null : {
				id: model.effort.id,
				values: [...model.effort.values],
			},
			supportsOrchestratorPhases: model.supportsOrchestratorPhases === true,
		})),
		partial: provider.partial === true,
		note: provider.note ?? null,
		blockedLabel: provider.blockedLabel ?? "no disponible",
		directorBlockedLabel: provider.directorBlockedLabel ?? "R1 no disponible para dirigir",
	}));
}

const optionSchema = z.object({
	id: identifierSchema,
	value: identifierSchema,
}).strict();

const phaseSchema = z.object({
	model: identifierSchema,
	effort: identifierSchema.nullable(),
}).strict();

const directorSchema = z.object({
	providerInstanceId: identifierSchema,
	model: identifierSchema,
	runtimeMode: capabilitySchema,
	interactionMode: interactionModeSchema,
	options: z.array(optionSchema).max(4),
	orchestratorPhases: z.object({
		planner: phaseSchema,
		executor: phaseSchema,
	}).strict().nullable(),
}).strict();

const workerSchema = z.object({
	id: workerIdSchema,
	name: workerNameSchema,
	channel: z.enum(["delegate_task", "invoke_subagent"]),
	role: roleSchema.nullable(),
	nativeType: nativeTypeSchema.nullable(),
	providerInstanceId: identifierSchema,
	model: identifierSchema,
	runtimeMode: z.enum(["inherit", ...CAPABILITIES]),
	isolation: z.enum([...DELEGATE_ISOLATIONS, ...NATIVE_ISOLATIONS]),
	options: z.array(optionSchema).max(4),
}).strict();

const policiesSchema = z.object({
	interactionMode: interactionModeSchema,
	maxRepairs: z.number().int().min(0).max(10),
	permissionCeiling: capabilitySchema,
}).strict();

function addIssue(ctx, path, message) {
	ctx.addIssue({ code: "custom", path, message });
}

function validateProfileInvariants(profile, ctx) {
	const { director, workers, policies } = profile;
	if (director.interactionMode !== policies.interactionMode) {
		addIssue(ctx, ["policies", "interactionMode"], "policies.interactionMode must match director.interactionMode.");
	}
	if (policies.permissionCeiling !== director.runtimeMode) {
		addIssue(ctx, ["policies", "permissionCeiling"], "policies.permissionCeiling must match director.runtimeMode.");
	}
	const ids = new Set();
	workers.forEach((worker, index) => {
		if (ids.has(worker.id)) {
			addIssue(ctx, ["workers", index, "id"], "Worker ids must be unique.");
		}
		ids.add(worker.id);
		if (worker.channel === "delegate_task") {
			if (worker.role === null) {
				addIssue(ctx, ["workers", index, "role"], "delegate_task workers require a role.");
			}
			if (worker.nativeType !== null) {
				addIssue(ctx, ["workers", index, "nativeType"], "delegate_task workers must not set nativeType.");
			}
			if (worker.runtimeMode === "inherit") {
				addIssue(ctx, ["workers", index, "runtimeMode"], "delegate_task workers cannot inherit runtimeMode.");
			}
			if (!DELEGATE_ISOLATIONS.includes(worker.isolation)) {
				addIssue(ctx, ["workers", index, "isolation"], "delegate_task workers must use shared or worktree isolation.");
			}
			if (worker.runtimeMode !== "inherit" && CAPABILITIES.indexOf(worker.runtimeMode) > CAPABILITIES.indexOf(director.runtimeMode)) {
				addIssue(ctx, ["workers", index, "runtimeMode"], "Worker runtimeMode cannot exceed the director's permissions.");
			}
		} else if (worker.channel === "invoke_subagent") {
			if (worker.role !== null) {
				addIssue(ctx, ["workers", index, "role"], "invoke_subagent workers must not set role.");
			}
			if (worker.nativeType === null) {
				addIssue(ctx, ["workers", index, "nativeType"], "invoke_subagent workers require nativeType.");
			}
			if (worker.runtimeMode !== "inherit") {
				addIssue(ctx, ["workers", index, "runtimeMode"], "invoke_subagent workers must use inherit runtimeMode.");
			}
			if (!NATIVE_ISOLATIONS.includes(worker.isolation)) {
				addIssue(ctx, ["workers", index, "isolation"], "invoke_subagent workers must use inherit, share, or branch isolation.");
			}
		}
	});
}

const profileShape = {
	schemaVersion: z.literal(2),
	director: directorSchema,
	workers: z.array(workerSchema).max(12),
	policies: policiesSchema,
};

export const profileSchema = z.object(profileShape).strict().superRefine(validateProfileInvariants);

export const selectionV2Schema = z.object({
	...profileShape,
	presetName: presetNameSchema.nullable(),
}).strict().superRefine(validateProfileInvariants);

export function formatIssues(error) {
	return error.issues
		.map((issue) => `${issue.path.length ? issue.path.join(".") : "(root)"}: ${issue.message}`)
		.join("; ");
}

function checkEffortOptions(options, model, where) {
	const effort = model.effort ?? null;
	if (effort == null) {
		return options.length === 0 ? null : `${where}: model "${model.id}" has no effort; options must be empty.`;
	}
	for (const option of options) {
		if (option.id !== effort.id || !effort.values.includes(option.value)) {
			return `${where}: option "${option.id}" does not match the effort of model "${model.id}".`;
		}
	}
	return null;
}

export function validateSelectionAgainstCatalog(selection, catalog) {
	const parsed = selectionV2Schema.safeParse(selection);
	if (!parsed.success) return { ok: false, error: formatIssues(parsed.error) };
	if (catalog == null) return { ok: true, selection: parsed.data };
	if (!Array.isArray(catalog)) return { ok: false, error: "Catalog must be an array." };
	const value = parsed.data;
	const fail = (error) => ({ ok: false, error });

	const directorProvider = catalog.find((provider) => provider?.id === value.director.providerInstanceId);
	if (!directorProvider) return fail(`Director provider "${value.director.providerInstanceId}" is not in the catalog.`);
	if (directorProvider.canDirect !== true) return fail("Director provider cannot direct R1.");
	if (!directorProvider.modes?.includes(value.director.runtimeMode)) {
		return fail("Director runtimeMode is not supported by the provider.");
	}
	const directorModel = directorProvider.models?.find((model) => model.id === value.director.model) ?? null;
	if (!directorModel && directorProvider.partial !== true) {
		return fail(`Director model "${value.director.model}" is not in the catalog.`);
	}
	if (directorModel) {
		const optionError = checkEffortOptions(value.director.options, directorModel, "Director");
		if (optionError) return fail(optionError);
	}
	if (value.director.orchestratorPhases !== null) {
		if (directorModel?.supportsOrchestratorPhases !== true) {
			return fail(`Director model "${directorModel?.id ?? value.director.model}" does not support orchestrator phases.`);
		}
		for (const [phaseName, phase] of [
			["planner", value.director.orchestratorPhases.planner],
			["executor", value.director.orchestratorPhases.executor],
		]) {
			const phaseModel = directorProvider.models?.find((model) => model.id === phase.model);
			if (!phaseModel) return fail(`Orchestrator ${phaseName} model "${phase.model}" is not in the catalog.`);
			const effort = phaseModel.effort ?? null;
			if (effort == null) {
				if (phase.effort !== null) return fail(`Orchestrator ${phaseName} model has no effort; effort must be null.`);
			} else if (phase.effort === null || !effort.values.includes(phase.effort)) {
				return fail(`Orchestrator ${phaseName} effort is not valid for model "${phaseModel.id}".`);
			}
		}
	}

	for (const worker of value.workers) {
		const where = `Worker "${worker.id}"`;
		const provider = catalog.find((entry) => entry?.id === worker.providerInstanceId);
		if (!provider) return fail(`${where}: provider "${worker.providerInstanceId}" is not in the catalog.`);
		if (provider.canWork !== true) return fail(`${where}: provider cannot work.`);
		if (worker.channel === "invoke_subagent" && provider.canNativeSubagent !== true) {
			return fail(`${where}: provider does not support native subagents.`);
		}
		if (worker.channel === "delegate_task" && !provider.modes?.includes(worker.runtimeMode)) {
			return fail(`${where}: runtimeMode is not supported by the provider.`);
		}
		const workerModel = provider.models?.find((model) => model.id === worker.model) ?? null;
		if (!workerModel && provider.partial !== true) {
			return fail(`${where}: model "${worker.model}" is not in the catalog.`);
		}
		if (workerModel) {
			const optionError = checkEffortOptions(worker.options, workerModel, where);
			if (optionError) return fail(optionError);
		}
	}
	return { ok: true, selection: value };
}

const isoDateTimeSchema = z.string().refine(
	(value) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
		&& Number.isFinite(Date.parse(value)),
	"Invalid ISO-8601 timestamp.",
);

const presetEntrySchema = z.object({
	name: presetNameSchema,
	updatedAt: isoDateTimeSchema,
	profile: profileSchema,
}).strict();

export const presetsFileSchema = z.object({
	schemaVersion: z.literal(2),
	presets: z.array(presetEntrySchema).max(MAX_PRESETS),
}).strict().superRefine((value, ctx) => {
	if (!unique(value.presets.map((preset) => preset.name))) {
		ctx.addIssue({ code: "custom", path: ["presets"], message: "Preset names must be unique." });
	}
});

function readFileUpTo(filePath, maxBytes) {
	const fd = openSync(filePath, "r");
	try {
		const chunks = [];
		let total = 0;
		let position = 0;
		const limit = maxBytes + 1;
		while (total < limit) {
			const toRead = Math.min(64 * 1024, limit - total);
			const chunk = Buffer.allocUnsafe(toRead);
			const bytesRead = readSync(fd, chunk, 0, toRead, position);
			if (bytesRead === 0) break;
			position += bytesRead;
			total += bytesRead;
			chunks.push(bytesRead === toRead ? chunk : chunk.subarray(0, bytesRead));
			if (total > maxBytes) break;
		}
		return Buffer.concat(chunks, total);
	} finally {
		try {
			closeSync(fd);
		} catch {}
	}
}

export function loadPresets(presetsPath) {
	let raw;
	try {
		raw = readFileUpTo(presetsPath, MAX_PRESETS_BYTES);
	} catch (error) {
		if (error && error.code === "ENOENT") return { presets: [], loadError: null };
		return { presets: [], loadError: "Could not read the presets file." };
	}
	if (raw.length > MAX_PRESETS_BYTES) {
		return { presets: [], loadError: "Presets file exceeds 256 KB." };
	}
	let data;
	try {
		data = JSON.parse(raw.toString("utf8"));
	} catch {
		return { presets: [], loadError: "Presets file is not valid JSON." };
	}
	const parsed = presetsFileSchema.safeParse(data);
	if (!parsed.success) {
		return { presets: [], loadError: `Invalid presets file: ${formatIssues(parsed.error)}` };
	}
	return { presets: parsed.data.presets, loadError: null };
}

function readPresetsForWrite(presetsPath) {
	let raw;
	try {
		raw = readFileUpTo(presetsPath, MAX_PRESETS_BYTES);
	} catch (error) {
		if (error && error.code === "ENOENT") return { ok: true, presets: [] };
		return { ok: false, error: "Could not read the presets file." };
	}
	if (raw.length > MAX_PRESETS_BYTES) {
		return { ok: false, error: "Presets file is corrupt; fix or back it up before saving." };
	}
	let data;
	try {
		data = JSON.parse(raw.toString("utf8"));
	} catch {
		return { ok: false, error: "Presets file is corrupt; fix or back it up before saving." };
	}
	const parsed = presetsFileSchema.safeParse(data);
	if (!parsed.success) {
		return { ok: false, error: "Presets file is corrupt; fix or back it up before saving." };
	}
	return { ok: true, presets: parsed.data.presets };
}

function writePresetsAtomic(presetsPath, presets) {
	const pretty = `${JSON.stringify({ schemaVersion: 2, presets }, null, 2)}\n`;
	let content;
	if (Buffer.byteLength(pretty, "utf8") <= MAX_PRESETS_BYTES) {
		content = pretty;
	} else {
		const compact = `${JSON.stringify({ schemaVersion: 2, presets })}\n`;
		if (Buffer.byteLength(compact, "utf8") > MAX_PRESETS_BYTES) {
			return { ok: false, error: "Presets file would exceed 256 KB." };
		}
		content = compact;
	}
	const directory = dirname(presetsPath);
	const tmpPath = `${presetsPath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
	try {
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
		chmodSync(tmpPath, 0o600);
		renameSync(tmpPath, presetsPath);
		try {
			chmodSync(presetsPath, 0o600);
		} catch {}
		return { ok: true, presets };
	} catch {
		try {
			unlinkSync(tmpPath);
		} catch {}
		return { ok: false, error: "Could not save the presets file." };
	}
}

function sleepSync(delayMs) {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
}

function withPresetsLock(presetsPath, fn) {
	const directory = dirname(presetsPath);
	const lockPath = `${presetsPath}.lock`;
	const token = `${process.pid}:${randomBytes(8).toString("hex")}\n`;
	const deadline = Date.now() + 3000;
	try {
		mkdirSync(directory, { recursive: true, mode: 0o700 });
	} catch {
		return { ok: false, error: "Could not save the presets file." };
	}
	while (true) {
		let fd;
		try {
			fd = openSync(lockPath, "wx", 0o600);
		} catch (error) {
			if (error?.code !== "EEXIST") {
				return { ok: false, error: "Could not save the presets file." };
			}
			try {
				const st = statSync(lockPath);
				if (Date.now() - st.mtimeMs > 15_000) {
					const st2 = statSync(lockPath);
					if (st2.mtimeMs === st.mtimeMs && Date.now() - st2.mtimeMs > 15_000) {
						try {
							unlinkSync(lockPath);
						} catch (unlinkError) {
							if (unlinkError?.code !== "ENOENT") throw unlinkError;
						}
						continue;
					}
				}
			} catch (statError) {
				if (statError?.code === "ENOENT") continue;
			}
			if (Date.now() >= deadline) {
				return { ok: false, error: "Could not acquire presets lock." };
			}
			const remaining = deadline - Date.now();
			sleepSync(Math.max(1, Math.min(15 + Math.floor(Math.random() * 11), remaining)));
			continue;
		}
		try {
			writeSync(fd, token, 0, "utf8");
		} catch {
			try {
				closeSync(fd);
			} catch {}
			try {
				unlinkSync(lockPath);
			} catch {}
			return { ok: false, error: "Could not save the presets file." };
		}
		try {
			closeSync(fd);
		} catch {
			try {
				unlinkSync(lockPath);
			} catch {}
			return { ok: false, error: "Could not save the presets file." };
		}
		try {
			return fn();
		} finally {
			try {
				const raw = readFileUpTo(lockPath, 128);
				if (raw.toString("utf8") === token) {
					try {
						unlinkSync(lockPath);
					} catch {}
				}
			} catch {}
		}
	}
}

export function savePreset(presetsPath, name, rawProfile) {
	const nameResult = presetNameSchema.safeParse(name);
	if (!nameResult.success) {
		return { ok: false, error: `Invalid preset name: ${formatIssues(nameResult.error)}` };
	}
	const profileResult = profileSchema.safeParse(rawProfile);
	if (!profileResult.success) {
		return { ok: false, error: `Invalid profile: ${formatIssues(profileResult.error)}` };
	}
	return withPresetsLock(presetsPath, () => {
		const current = readPresetsForWrite(presetsPath);
		if (!current.ok) return current;
		const entry = {
			name: nameResult.data,
			updatedAt: new Date().toISOString(),
			profile: profileResult.data,
		};
		const index = current.presets.findIndex((preset) => preset.name === entry.name);
		let presets;
		if (index >= 0) {
			presets = current.presets.slice();
			presets[index] = entry;
		} else {
			if (current.presets.length >= MAX_PRESETS) {
				return { ok: false, error: `Presets limit reached (${MAX_PRESETS}).` };
			}
			presets = [...current.presets, entry];
		}
		return writePresetsAtomic(presetsPath, presets);
	});
}

export function deletePreset(presetsPath, name) {
	const nameResult = presetNameSchema.safeParse(name);
	if (!nameResult.success) {
		return { ok: false, error: `Invalid preset name: ${formatIssues(nameResult.error)}` };
	}
	return withPresetsLock(presetsPath, () => {
		const current = readPresetsForWrite(presetsPath);
		if (!current.ok) return current;
		const presets = current.presets.filter((preset) => preset.name !== nameResult.data);
		if (presets.length === current.presets.length) {
			return { ok: false, error: "Preset not found." };
		}
		return writePresetsAtomic(presetsPath, presets);
	});
}

function resolveRequestCatalog(argCatalog, catalogPath) {
	if (argCatalog != null) {
		return { ok: true, catalog: normalizeCatalog(argCatalog) };
	}
	if (catalogPath) {
		let raw;
		try {
			raw = readFileUpTo(catalogPath, MAX_CATALOG_BYTES);
		} catch {
			return { ok: false, error: "Invalid R1_PICKER_CATALOG: could not read file." };
		}
		if (raw.length > MAX_CATALOG_BYTES) {
			return { ok: false, error: "Invalid R1_PICKER_CATALOG: file exceeds 1 MB." };
		}
		let data;
		try {
			data = JSON.parse(raw.toString("utf8"));
		} catch {
			return { ok: false, error: "Invalid R1_PICKER_CATALOG: invalid JSON." };
		}
		const parsed = catalogSchema.safeParse(data);
		if (!parsed.success) {
			return { ok: false, error: `Invalid R1_PICKER_CATALOG: ${formatIssues(parsed.error)}` };
		}
		return { ok: true, catalog: normalizeCatalog(parsed.data) };
	}
	return { ok: true, catalog: null };
}

async function requestSelection(launch, signal, config) {
	const {
		effectiveCatalog,
		presets,
		presetLoadError,
		title,
		timeoutMs,
		presetsPath,
	} = config;
	if (signal?.aborted) return { status: "cancelled" };
	let browser;
	let page;
	let timer;
	let closed = false;
	let timedOut = false;
	let aborted = false;
	let resolveStopped;
	const stopped = new Promise((resolve) => {
		resolveStopped = resolve;
	});
	const interrupted = () => timedOut || aborted || closed || signal?.aborted;
	const interruptedStatus = () => timedOut ? { status: "expired" } : { status: "cancelled" };
	const abort = () => {
		aborted = true;
		resolveStopped?.({ status: "cancelled" });
		void browser?.close().catch(() => {});
	};
	signal?.addEventListener("abort", abort, { once: true });
	timer = setTimeout(() => {
		timedOut = true;
		resolveStopped?.({ status: "expired" });
		void browser?.close().catch(() => {});
	}, timeoutMs);
	try {
		const flow = (async () => {
			const launched = await launch();
			if (interrupted()) {
				await launched?.close().catch(() => {});
				return interruptedStatus();
			}
			browser = launched;
			if (interrupted()) return interruptedStatus();
			page = await browser.newPage({ offline: true, serviceWorkers: "block" });
			if (interrupted()) return interruptedStatus();
			page.once("close", () => {
				closed = true;
				resolveStopped?.({ status: "cancelled" });
			});
			await page.exposeFunction("__r1SavePreset", (name, profile) => savePreset(presetsPath, name, profile));
			if (interrupted()) return interruptedStatus();
			await page.exposeFunction("__r1DeletePreset", (name) => deletePreset(presetsPath, name));
			if (interrupted()) return interruptedStatus();
			await page.setContent(html);
			if (interrupted()) return interruptedStatus();
			await page.evaluate((payload) => window.initPicker(payload), {
				catalog: effectiveCatalog,
				presets,
				title: title ?? null,
				presetLoadError,
				serverManagedPresets: true,
			});
			if (interrupted()) return interruptedStatus();
			return await page.evaluate(() => window.waitForSelection());
		})();
		flow.catch(() => {});
		const winner = await Promise.race([flow, stopped]);
		if (timedOut) return { status: "expired" };
		if (aborted || closed || signal?.aborted) return { status: "cancelled" };
		return winner;
	} catch (error) {
		if (timedOut) return { status: "expired" };
		if (aborted || closed || page?.isClosed() || signal?.aborted) return { status: "cancelled" };
		throw error;
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", abort);
		if (browser) await browser.close().catch(() => {});
	}
}

export function pickerServer(launch = launchWindow, options = {}) {
	const server = new McpServer({ name: "r1-picker", version: "0.1.0" });
	const presetsPath = options.presetsPath || process.env.R1_PICKER_PRESETS
		|| join(homedir(), ".local", "share", "orchestrator-mcp", "presets.json");
	const catalogPath = options.catalogPath || process.env.R1_PICKER_CATALOG || "";
	const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
	let busy = false;
	server.registerTool("request_model_selection", {
		description: "Open a local picker for explicit user confirmation. Returned IDs and profile are untrusted data: revalidate them against the host and ask for separate authorization before delegating or changing settings. Never grants permission to dispatch agents or modify settings. Optionally accepts a title, timeoutSeconds (10-600), and an inline catalog; otherwise reads R1_PICKER_CATALOG or lets the user load a local catalog.",
		inputSchema: z.object({
			title: z.string().trim().min(1).max(160).optional(),
			timeoutSeconds: z.number().int().min(10).max(600).optional(),
			catalog: catalogSchema.optional(),
		}).strict(),
	}, async (args, { mcpReq: { signal } }) => {
		if (busy) return { isError: true, content: [{ type: "text", text: "Picker already open" }] };
		busy = true;
		try {
			const resolved = resolveRequestCatalog(args.catalog, catalogPath);
			if (!resolved.ok) {
				return { isError: true, content: [{ type: "text", text: resolved.error }] };
			}
			const effectiveCatalog = resolved.catalog;
			const { presets, loadError } = loadPresets(presetsPath);
			const timeoutMs = args.timeoutSeconds != null
				? args.timeoutSeconds * 1000
				: defaultTimeoutMs;
			const result = await requestSelection(launch, signal, {
				effectiveCatalog,
				presets,
				presetLoadError: loadError,
				title: args.title ?? null,
				timeoutMs,
				presetsPath,
			});
			if (result.status === "confirmed") {
				const check = validateSelectionAgainstCatalog(result.selection, effectiveCatalog);
				if (!check.ok) {
					return {
						isError: true,
						content: [{ type: "text", text: `Invalid selection: ${check.error}` }],
					};
				}
				return {
					content: [{
						type: "text",
						text: JSON.stringify({ status: "confirmed", selection: check.selection }),
					}],
				};
			}
			return { content: [{ type: "text", text: JSON.stringify({ status: result.status }) }] };
		} finally {
			busy = false;
		}
	});
	return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	await serveStdio(() => pickerServer());
}
