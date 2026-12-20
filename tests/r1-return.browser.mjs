import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { chromium } from "playwright";

const MAX_PRESETS_BYTES = 262_144;
const MAX_CATALOG_BYTES = 1_000_000;
const pickerServerModuleUrl = new URL("../examples/t3/picker-server.mjs", import.meta.url).href;

function makePresetFixtures(count, { idLength = 200, start = 1, workerCount = 12 } = {}) {
	const providerId = "p".repeat(idLength);
	const modelId = "m".repeat(idLength);
	return Array.from({ length: count }, (_, index) => ({
		name: `Preset ${String(start + index).padStart(2, "0")}`,
		updatedAt: "2026-01-01T00:00:00.000Z",
		profile: {
			schemaVersion: 2,
			director: {
				providerInstanceId: "fixture",
				model: "fixture/alpha",
				runtimeMode: "full-access",
				interactionMode: "default",
				options: [{ id: "thinking", value: "high" }],
				orchestratorPhases: null,
			},
			workers: Array.from({ length: workerCount }, (_, workerIndex) => ({
				id: `w${workerIndex + 1}`,
				name: `Worker ${workerIndex + 1}`,
				channel: "delegate_task",
				role: "implementation",
				nativeType: null,
				providerInstanceId: providerId,
				model: modelId,
				runtimeMode: "approval-required",
				isolation: "shared",
				options: [{ id: "thinking", value: "high" }],
			})),
			policies: { interactionMode: "default", maxRepairs: 2, permissionCeiling: "full-access" },
		},
	}));
}

function spawnSavePreset(script, presetsPath, name, profile) {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
			env: {
				...process.env,
				R1_CONCURRENT_PATH: presetsPath,
				R1_CONCURRENT_NAME: name,
				R1_CONCURRENT_PROFILE: JSON.stringify(profile),
			},
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("error", reject);
		child.on("close", (code) => {
			if (code !== 0) {
				reject(new Error(`Concurrent save process exited with ${code}: ${stderr}`));
				return;
			}
			try {
				resolve(JSON.parse(stdout));
			} catch (error) {
				reject(new Error(`Concurrent save returned invalid JSON: ${stdout} (${error})`));
			}
		});
	});
}

function cleanupChild(child) {
	return new Promise((resolve) => {
		if (child.exitCode !== null || child.signalCode !== null) {
			child.stdin?.destroy();
			child.stdout?.destroy();
			child.stderr?.destroy();
			resolve();
			return;
		}
		let settled = false;
		let timer;
		const finish = () => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			child.stdin?.destroy();
			child.stdout?.destroy();
			child.stderr?.destroy();
			resolve();
		};
		timer = setTimeout(finish, 1000);
		child.once("close", finish);
		child.once("error", finish);
		if (process.platform !== "win32") {
			try {
				child.kill("SIGCONT");
			} catch {}
		}
		try {
			child.kill("SIGKILL");
		} catch {}
	});
}

function waitForLine(child, expected, timeoutMs = 5000) {
	return new Promise((resolve, reject) => {
		let buffer = "";
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			cleanupListeners();
			reject(new Error(`Timed out waiting for ${JSON.stringify(expected)}; received ${JSON.stringify(buffer)}`));
		}, timeoutMs);
		const cleanupListeners = () => {
			clearTimeout(timer);
			child.stdout.off("data", onData);
			child.off("close", onClose);
			child.off("error", onError);
		};
		const onData = (chunk) => {
			if (settled) return;
			buffer += chunk;
			if (buffer.includes(expected)) {
				settled = true;
				cleanupListeners();
				resolve(buffer);
			}
		};
		const onClose = (code, signal) => {
			if (settled) return;
			settled = true;
			cleanupListeners();
			reject(
				new Error(
					`Child exited before ${JSON.stringify(expected)} (code ${code}, signal ${signal}); received ${JSON.stringify(buffer)}`,
				),
			);
		};
		const onError = (error) => {
			if (settled) return;
			settled = true;
			cleanupListeners();
			reject(error);
		};
		child.stdout.on("data", onData);
		child.once("close", onClose);
		child.once("error", onError);
	});
}

const catalog = [
	{
		id: "fixture",
		label: "Synthetic",
		canDirect: true,
		canWork: true,
		canNativeSubagent: true,
		modes: ["approval-required", "full-access"],
		models: [{ id: "fixture/alpha", label: "Alpha", effort: { id: "thinking", values: ["high", "low"] } }],
	},
	{
		id: "fixture-partial",
		label: "Synthetic Partial",
		canDirect: false,
		canWork: true,
		canNativeSubagent: false,
		partial: true,
		modes: ["approval-required", "full-access"],
		models: [{ id: "fixture-partial/known", label: "Known", effort: { id: "variant", values: ["low", "high"] } }],
	},
];

const expectedDirector = {
	providerInstanceId: "fixture",
	model: "fixture/alpha",
	runtimeMode: "full-access",
	interactionMode: "plan",
	options: [{ id: "thinking", value: "high" }],
	orchestratorPhases: null,
};

const expectedWorkers = [
	{
		id: "impl",
		name: "Implementador",
		channel: "delegate_task",
		role: "implementation",
		nativeType: null,
		providerInstanceId: "fixture",
		model: "fixture/alpha",
		runtimeMode: "approval-required",
		isolation: "worktree",
		options: [{ id: "thinking", value: "high" }],
	},
	{
		id: "review",
		name: "Revisor",
		channel: "invoke_subagent",
		role: null,
		nativeType: "research",
		providerInstanceId: "fixture",
		model: "fixture/alpha",
		runtimeMode: "inherit",
		isolation: "share",
		options: [{ id: "thinking", value: "high" }],
	},
];

const expectedPolicies = {
	interactionMode: "plan",
	maxRepairs: 3,
	permissionCeiling: "full-access",
};

const expectedSelection = {
	schemaVersion: 2,
	presetName: "Synthetic Save",
	director: expectedDirector,
	workers: expectedWorkers,
	policies: expectedPolicies,
};

const partialProfile = {
	schemaVersion: 2,
	director: {
		providerInstanceId: "fixture",
		model: "fixture/alpha",
		runtimeMode: "full-access",
		interactionMode: "default",
		options: [{ id: "thinking", value: "high" }],
		orchestratorPhases: null,
	},
	workers: [
		{
			id: "impl",
			name: "Implementador",
			channel: "delegate_task",
			role: "implementation",
			nativeType: null,
			providerInstanceId: "fixture-partial",
			model: "fixture-partial/unlisted",
			runtimeMode: "approval-required",
			isolation: "shared",
			options: [{ id: "variant", value: "high" }],
		},
	],
	policies: {
		interactionMode: "default",
		maxRepairs: 2,
		permissionCeiling: "full-access",
	},
};

async function setText(page, id, value) {
	await page.evaluate(
		({ id, value }) => {
			const node = document.getElementById(id);
			if (!node) throw new Error(`Missing #${id}`);
			node.value = value;
			node.dispatchEvent(new Event("input", { bubbles: true }));
			node.dispatchEvent(new Event("change", { bubbles: true }));
		},
		{ id, value },
	);
}

async function pickModel(page, role, modelId) {
	const prefix = role === "d" ? "d" : `w-${role}`;
	await page.locator(`#${prefix}-summary`).click();
	const option = page.locator(`#${prefix}-list [data-model-id="${modelId}"]`);
	await option.waitFor({ state: "visible" });
	await option.click();
	await page.waitForFunction(
		({ prefix, modelId }) => {
			const selected = document.getElementById(`${prefix}-model`);
			const browser = document.getElementById(`${prefix}-browser`);
			return selected?.value === modelId && browser?.open === false;
		},
		{ prefix, modelId },
	);
}

async function findPresetValue(page, name) {
	await page.waitForFunction((presetName) => {
		const options = [...document.querySelectorAll("#preset-select option")];
		return options.some((option) => option.value === presetName || option.textContent.includes(presetName));
	}, name);
	const value = await page.evaluate((presetName) => {
		const options = [...document.querySelectorAll("#preset-select option")];
		const match =
			options.find((option) => option.value === presetName) ??
			options.find((option) => option.textContent.trim() === presetName) ??
			options.find((option) => option.textContent.includes(presetName));
		return match?.value ?? null;
	}, name);
	assert.ok(value !== null, `Preset ${name} not available in #preset-select`);
	return value;
}

async function prepare(page) {
	await page.click("#prepare");
	await page.waitForFunction(
		() => !document.getElementById("result").hidden && document.getElementById("out").value.trim().length > 0,
	);
}

async function exercise(page, action) {
	page.setDefaultTimeout(8000);
	page.on("dialog", (dialog) => dialog.accept().catch(() => {}));
	await page.locator("#cancel").waitFor({ state: "visible" });
	if (action === "confirm") {
		await page.waitForFunction(
			() =>
				document.getElementById("picker-title")?.textContent.trim() === "Synthetic v2 Test" &&
				document.getElementById("catalog-status")?.textContent.startsWith("Catálogo inyectado"),
		);
		assert.equal((await page.textContent("#picker-title")).trim(), "Synthetic v2 Test");
		assert.ok((await page.textContent("#catalog-status")).trim().startsWith("Catálogo inyectado"));
		assert.equal(await page.isVisible("#preset-io"), false);
		assert.equal(await page.isDisabled("#catalog-file"), true);
		assert.equal(await page.evaluate(() => document.getElementById("catalog-upload-label")?.hidden === true), true);

		await page.selectOption("#d-provider", "fixture");
		await pickModel(page, "d", "fixture/alpha");
		await page.selectOption("#d-effort", "high");
		await page.selectOption("#d-perm", "full-access");

		await setText(page, "w-impl-name", "Implementador");
		await page.selectOption("#w-impl-channel", "delegate_task");
		await page.selectOption("#w-impl-role", "implementation");
		await page.selectOption("#w-impl-provider", "fixture");
		await pickModel(page, "impl", "fixture/alpha");
		await page.selectOption("#w-impl-effort", "high");
		await page.selectOption("#w-impl-perm", "approval-required");
		await page.selectOption("#w-impl-isolation", "worktree");

		await setText(page, "w-review-name", "Revisor");
		await page.selectOption("#w-review-channel", "invoke_subagent");
		await page.waitForFunction(
			() =>
				document.getElementById("w-review-role-wrap").hidden === true &&
				document.getElementById("w-review-native-type-wrap").hidden === false,
		);
		await page.selectOption("#w-review-native-type", "research");
		await page.selectOption("#w-review-provider", "fixture");
		await pickModel(page, "review", "fixture/alpha");
		await page.selectOption("#w-review-effort", "high");
		await page.selectOption("#w-review-isolation", "share");
		assert.equal(await page.inputValue("#w-review-perm"), "inherit");
		assert.equal(await page.isDisabled("#w-review-perm"), true);

		await page.selectOption("#policy-interaction", "plan");
		await setText(page, "policy-max-repairs", "3");

		await setText(page, "preset-name", "Synthetic Save");
		await page.click("#preset-save");
		await page.waitForFunction(() => {
			const status = document.getElementById("preset-status");
			const options = [...document.querySelectorAll("#preset-select option")];
			return (
				status.textContent.trim().length > 0 &&
				options.some((option) => option.value === "Synthetic Save" || option.textContent.includes("Synthetic Save"))
			);
		});

		await prepare(page);
		assert.equal(await page.isVisible("#confirm"), true);
		assert.equal(await page.isVisible("#copy"), false);

		await page.selectOption("#d-effort", "low");
		await page.waitForFunction(
			() => document.getElementById("result").hidden === true && document.getElementById("confirm").hidden === true,
		);
		assert.equal(await page.isVisible("#confirm"), false);

		const presetValue = await findPresetValue(page, "Synthetic Save");
		await page.selectOption("#preset-select", presetValue);
		await page.click("#preset-load");
		await page.waitForFunction(
			() =>
				document.getElementById("d-effort").value === "high" &&
				document.getElementById("w-impl-model").value === "fixture/alpha" &&
				document.getElementById("w-review-channel").value === "invoke_subagent" &&
				document.getElementById("w-review-native-type").value === "research",
		);

		await prepare(page);
		assert.equal(await page.isVisible("#confirm"), true);
		assert.equal(await page.isVisible("#copy"), false);

		await page.evaluate(() => {
			document.querySelector("#confirm").click();
			document.querySelector("#cancel").click();
		});
		return;
	}
	if (action === "partial") {
		const presetValue = await findPresetValue(page, "Partial Preset");
		await page.selectOption("#preset-select", presetValue);
		await page.click("#preset-load");
		await page.waitForFunction(() => {
			const summary = document.getElementById("w-impl-summary");
			const model = document.getElementById("w-impl-model");
			return summary.textContent.includes("fixture-partial/unlisted") && model.value === "fixture-partial/unlisted";
		});
		assert.ok((await page.textContent("#w-impl-summary")).includes("fixture-partial/unlisted"));
		await prepare(page);
		await page.waitForFunction(() => !document.getElementById("confirm").hidden);
		await page.click("#confirm");
		return;
	}
	if (action === "delete-cancel") {
		const presetValue = await findPresetValue(page, "Partial Preset");
		await page.selectOption("#preset-select", presetValue);
		const before = await page.textContent("#preset-status");
		await page.click("#preset-delete");
		await page.waitForFunction(
			(previous) => {
				const status = document.getElementById("preset-status");
				const text = (status?.textContent ?? "").trim();
				return text.length > 0 && text !== previous.trim();
			},
			before,
		);
		await page.click("#cancel");
		return;
	}
	if (action === "close") {
		await page.close();
		return;
	}
	throw new Error(`Unknown picker scenario: ${action}`);
}

if (process.argv[2] === "child") {
	const { pickerServer } = await import("../examples/t3/picker-server.mjs");
	const presetsPath = process.env.R1_PICKER_PRESETS;
	assert.ok(presetsPath, "R1_PICKER_PRESETS is required");
	const actions = ["confirm", "partial", "delete-cancel", "close"];
	const launch = async () => {
		const action = actions.shift();
		const browser = await chromium.launch({ channel: process.env.PICKER_TEST_CHANNEL || undefined });
		browser.on("context", (context) =>
			context.on("page", (page) => {
				exercise(page, action).catch((error) => {
					console.error(error);
					process.exit(1);
				});
			}),
		);
		return browser;
	};
	await serveStdio(() => pickerServer(launch, { presetsPath }));
} else if (process.argv[2] === "slow-launch") {
	const { pickerServer } = await import("../examples/t3/picker-server.mjs");
	const presetsPath = process.env.R1_PICKER_PRESETS;
	const sentinelPath = process.env.R1_PICKER_SENTINEL;
	assert.ok(presetsPath, "R1_PICKER_PRESETS is required");
	assert.ok(sentinelPath, "R1_PICKER_SENTINEL is required");
	let pageOpened = false;
	const launch = async () => {
		await new Promise((resolve) => setTimeout(resolve, 450));
		return {
			newPage: () => {
				pageOpened = true;
				throw new Error("should not open page");
			},
			close: async () => {
				writeFileSync(sentinelPath, pageOpened ? "page-opened" : "late-closed");
			},
		};
	};
	await serveStdio(() => pickerServer(launch, { presetsPath, defaultTimeoutMs: 120 }));
} else if (process.argv[2] === "hold-lock") {
	const { withPresetsLock } = await import("../examples/t3/picker-server.mjs");
	const holdPath = process.env.R1_HOLD_PATH;
	const holdProfile = JSON.parse(process.env.R1_HOLD_PROFILE);
	const result = withPresetsLock(holdPath, () => {
		writeSync(1, "HELD\n");
		const byte = Buffer.alloc(1);
		const pause = new Int32Array(new SharedArrayBuffer(4));
		while (true) {
			let read = 0;
			try {
				read = readSync(0, byte, 0, 1, null);
			} catch (error) {
				if (error?.code === "EAGAIN") {
					Atomics.wait(pause, 0, 0, 1);
					continue;
				}
				process.exit(2);
			}
			if (read === 0) process.exit(3);
			if (byte[0] === 0x0a) break;
		}
		writeFileSync(
			holdPath,
			JSON.stringify(
				{
					schemaVersion: 2,
					presets: [
						{
							name: "Holder Preset",
							updatedAt: "2026-01-01T00:00:00.000Z",
							profile: holdProfile,
						},
					],
				},
				null,
				2,
			) + "\n",
			{ mode: 0o600 },
		);
		return { ok: true };
	});
	if (result?.ok !== true) {
		try {
			writeSync(2, `${result?.error ?? "Could not hold presets lock."}\n`);
		} catch {}
		process.exit(1);
	}
} else {
	const { deletePreset, loadPresets, pickerServer, savePreset, validateSelectionAgainstCatalog } = await import(
		"../examples/t3/picker-server.mjs"
	);
	const tempDir = mkdtempSync(join(tmpdir(), "r1-picker-test-"));
	const presetsPath = join(tempDir, "presets.json");
	const trackedChildren = [];
	const client = new Client({ name: "picker-test", version: "1" });
	const callArgs = { title: "Synthetic v2 Test", timeoutSeconds: 60, catalog };
	async function callPicker(args) {
		const result = await client.callTool({ name: "request_model_selection", arguments: args });
		assert.ok(!result.isError, result.content?.[0]?.text ?? "request_model_selection failed");
		return JSON.parse(result.content[0].text);
	}
	try {
		const env = Object.fromEntries(
			["PICKER_TEST_CHANNEL", "PLAYWRIGHT_BROWSERS_PATH", "R1_PICKER_PRESETS", "R1_PICKER_CATALOG"]
				.filter((key) => process.env[key] !== undefined)
				.map((key) => [key, process.env[key]]),
		);
		env.R1_PICKER_PRESETS = presetsPath;
		await client.connect(
			new StdioClientTransport({
				command: process.execPath,
				args: [fileURLToPath(import.meta.url), "child"],
				env,
			}),
		);

		assert.deepEqual(await callPicker(callArgs), { status: "confirmed", selection: expectedSelection });
		console.log("MCP picker: confirmed");
		console.log("MCP picker: catalog-upload-lock");
		if (process.platform !== "win32") {
			assert.equal(statSync(presetsPath).mode & 0o777, 0o600);
		}
		const saved = JSON.parse(readFileSync(presetsPath, "utf8"));
		assert.equal(saved.schemaVersion, 2);
		assert.ok(Array.isArray(saved.presets));
		assert.equal(saved.presets.length, 1);
		const [savedPreset] = saved.presets;
		assert.equal(savedPreset.name, "Synthetic Save");
		assert.ok(savedPreset.updatedAt !== undefined && savedPreset.updatedAt !== null && savedPreset.updatedAt !== "");
		assert.equal("presetName" in savedPreset.profile, false);
		const { presetName: _omitted, ...expectedProfile } = expectedSelection;
		assert.deepEqual(savedPreset.profile, expectedProfile);

		writeFileSync(
			presetsPath,
			JSON.stringify(
				{
					schemaVersion: 2,
					presets: [{ name: "Partial Preset", updatedAt: "2026-01-01T00:00:00.000Z", profile: partialProfile }],
				},
				null,
				2,
			),
			{ mode: 0o600 },
		);
		assert.deepEqual(await callPicker(callArgs), {
			status: "confirmed",
			selection: {
				schemaVersion: 2,
				presetName: "Partial Preset",
				director: partialProfile.director,
				workers: partialProfile.workers,
				policies: partialProfile.policies,
			},
		});
		console.log("MCP picker: partial");

		assert.deepEqual(await callPicker(callArgs), { status: "cancelled" });
		console.log("MCP picker: cancelled");
		const afterDelete = JSON.parse(readFileSync(presetsPath, "utf8"));
		assert.equal(afterDelete.schemaVersion, 2);
		assert.equal(afterDelete.presets.length, 0);

		assert.deepEqual(await callPicker(callArgs), { status: "cancelled" });
		console.log("MCP picker: closed");

		const invalid = await client.callTool({
			name: "request_model_selection",
			arguments: { timeoutSeconds: 9999, extra: true },
		});
		assert.equal(invalid.isError, true);
		assert.ok(Array.isArray(invalid.content) && invalid.content.length > 0);
		assert.equal(typeof invalid.content[0].text, "string");
		console.log("MCP picker: zod-error");

		const partialDirectorProvider = {
			id: "fixture-partial-dir",
			label: "Synthetic Partial Director",
			canDirect: true,
			canWork: false,
			canNativeSubagent: false,
			partial: true,
			modes: ["approval-required"],
			models: [{ id: "fixture-partial-dir/known", label: "Known", effort: null }],
		};
		const revalidationCatalog = [...catalog, partialDirectorProvider];

		const baseline = validateSelectionAgainstCatalog(expectedSelection, revalidationCatalog);
		assert.equal(baseline.ok, true, `Baseline selection should validate: ${baseline.error ?? ""}`);

		const unlistedModel = structuredClone(expectedSelection);
		unlistedModel.workers[0].model = "fixture/unlisted";
		const unlistedResult = validateSelectionAgainstCatalog(unlistedModel, revalidationCatalog);
		assert.equal(unlistedResult.ok, false);
		assert.match(unlistedResult.error, /not in the catalog/);

		const aboveCeiling = structuredClone(expectedSelection);
		aboveCeiling.director.runtimeMode = "approval-required";
		aboveCeiling.policies.permissionCeiling = "approval-required";
		aboveCeiling.workers[0].runtimeMode = "full-access";
		const aboveCeilingResult = validateSelectionAgainstCatalog(aboveCeiling, revalidationCatalog);
		assert.equal(aboveCeilingResult.ok, false);
		assert.match(aboveCeilingResult.error, /cannot exceed the director's permissions/);

		const unsupportedNative = structuredClone(expectedSelection);
		unsupportedNative.workers[1].providerInstanceId = "fixture-partial";
		unsupportedNative.workers[1].model = "fixture-partial/known";
		unsupportedNative.workers[1].options = [{ id: "variant", value: "high" }];
		const unsupportedNativeResult = validateSelectionAgainstCatalog(unsupportedNative, revalidationCatalog);
		assert.equal(unsupportedNativeResult.ok, false);
		assert.match(unsupportedNativeResult.error, /native subagents/);

		const unsupportedPhases = structuredClone(expectedSelection);
		unsupportedPhases.director.orchestratorPhases = {
			planner: { model: "fixture/alpha", effort: "high" },
			executor: { model: "fixture/alpha", effort: "low" },
		};
		const unsupportedPhasesResult = validateSelectionAgainstCatalog(unsupportedPhases, revalidationCatalog);
		assert.equal(unsupportedPhasesResult.ok, false);
		assert.match(unsupportedPhasesResult.error, /does not support orchestrator phases/);

		const partialDirectorSelection = {
			schemaVersion: 2,
			presetName: null,
			director: {
				providerInstanceId: "fixture-partial-dir",
				model: "fixture-partial-dir/unlisted",
				runtimeMode: "approval-required",
				interactionMode: "default",
				options: [],
				orchestratorPhases: null,
			},
			workers: [],
			policies: { interactionMode: "default", maxRepairs: 2, permissionCeiling: "approval-required" },
		};
		const partialUnlistedResult = validateSelectionAgainstCatalog(partialDirectorSelection, revalidationCatalog);
		assert.equal(partialUnlistedResult.ok, true, `Unlisted partial director should validate: ${partialUnlistedResult.error ?? ""}`);

		const partialDirectorWithPhases = structuredClone(partialDirectorSelection);
		partialDirectorWithPhases.director.orchestratorPhases = {
			planner: { model: "fixture-partial-dir/known", effort: null },
			executor: { model: "fixture-partial-dir/known", effort: null },
		};
		const partialPhasesResult = validateSelectionAgainstCatalog(partialDirectorWithPhases, revalidationCatalog);
		assert.equal(partialPhasesResult.ok, false);
		assert.match(partialPhasesResult.error, /fixture-partial-dir\/unlisted/);
		assert.match(partialPhasesResult.error, /does not support orchestrator phases/);
		assert.equal(partialPhasesResult.error.includes("undefined"), false);

		console.log("MCP picker: revalidation");
		console.log("MCP picker: partial-director-phases");

		const compactPresets = makePresetFixtures(29, { idLength: 200 });
		const removedName = "Preset 01";
		const compactContent = `${JSON.stringify({ schemaVersion: 2, presets: compactPresets })}\n`;
		const prettyAfterDelete = `${JSON.stringify({ schemaVersion: 2, presets: compactPresets.slice(1) }, null, 2)}\n`;
		assert.ok(Buffer.byteLength(compactContent) <= MAX_PRESETS_BYTES, "Compact fixture exceeds 256 KB");
		assert.ok(Buffer.byteLength(prettyAfterDelete) > MAX_PRESETS_BYTES, "Pretty fixture after delete must exceed 256 KB");
		const compactPath = join(tempDir, "compact-presets.json");
		writeFileSync(compactPath, compactContent, { mode: 0o600 });
		const deleteResult = deletePreset(compactPath, removedName);
		assert.equal(deleteResult.ok, true, deleteResult.error);
		const compactAfter = readFileSync(compactPath);
		assert.ok(compactAfter.length <= MAX_PRESETS_BYTES, `Compact fallback file is ${compactAfter.length} bytes`);
		const compactAfterData = JSON.parse(compactAfter.toString("utf8"));
		assert.equal(compactAfterData.schemaVersion, 2);
		assert.equal(compactAfterData.presets.length, 28);
		assert.ok(compactAfterData.presets.every((preset) => preset.name !== removedName));
		assert.ok(compactAfterData.presets.some((preset) => preset.name === "Preset 29"));
		console.log("MCP picker: compact-delete");

		const oversizePresetsPath = join(tempDir, "oversize-presets.json");
		writeFileSync(oversizePresetsPath, Buffer.alloc(MAX_PRESETS_BYTES + 1024, 0x20), { mode: 0o600 });
		const oversizeLoad = loadPresets(oversizePresetsPath);
		assert.deepEqual(oversizeLoad.presets, []);
		assert.match(oversizeLoad.loadError ?? "", /256 KB/);
		console.log("MCP picker: oversize-presets");

		const oversizeCatalogPath = join(tempDir, "oversize-catalog.json");
		writeFileSync(oversizeCatalogPath, Buffer.alloc(MAX_CATALOG_BYTES + 1024, 0x20), { mode: 0o600 });
		const oversizeCatalogClient = new Client({ name: "picker-oversize-test", version: "1" });
		try {
			await oversizeCatalogClient.connect(
				new StdioClientTransport({
					command: process.execPath,
					args: [fileURLToPath(import.meta.url), "child"],
					env: { ...env, R1_PICKER_PRESETS: presetsPath, R1_PICKER_CATALOG: oversizeCatalogPath },
				}),
			);
			const oversizeCatalogResult = await oversizeCatalogClient.callTool({
				name: "request_model_selection",
				arguments: {},
			});
			assert.equal(oversizeCatalogResult.isError, true);
			assert.match(oversizeCatalogResult.content?.[0]?.text ?? "", /exceeds 1 MB/);
			console.log("MCP picker: oversize-catalog");
		} finally {
			await oversizeCatalogClient.close().catch(() => {});
		}

		const concurrentScript = `import { savePreset } from ${JSON.stringify(pickerServerModuleUrl)};
const result = savePreset(
  process.env.R1_CONCURRENT_PATH,
  process.env.R1_CONCURRENT_NAME,
  JSON.parse(process.env.R1_CONCURRENT_PROFILE),
);
process.stdout.write(JSON.stringify(result));`;
		const concurrentPath = join(tempDir, "concurrent-presets.json");
		const concurrentNames = [];
		for (let round = 1; round <= 5; round += 1) {
			const nameA = `Preset A ${round}`;
			const nameB = `Preset B ${round}`;
			const results = await Promise.all([
				spawnSavePreset(concurrentScript, concurrentPath, nameA, expectedProfile),
				spawnSavePreset(concurrentScript, concurrentPath, nameB, expectedProfile),
			]);
			for (const result of results) assert.equal(result.ok, true, result.error);
			concurrentNames.push(nameA, nameB);
		}
		const concurrentLoad = loadPresets(concurrentPath);
		assert.equal(concurrentLoad.loadError, null);
		const concurrentLoadedNames = concurrentLoad.presets.map((preset) => preset.name);
		for (const name of concurrentNames) {
			assert.ok(concurrentLoadedNames.includes(name), `Missing concurrent preset ${name}`);
		}
		assert.equal(concurrentLoadedNames.length, concurrentNames.length);
		console.log("MCP picker: concurrent-save");

		const sentinelPath = join(tempDir, "slow-launch-sentinel.txt");
		const slowClient = new Client({ name: "picker-slow-test", version: "1" });
		try {
			await slowClient.connect(
				new StdioClientTransport({
					command: process.execPath,
					args: [fileURLToPath(import.meta.url), "slow-launch"],
					env: {
						...env,
						R1_PICKER_PRESETS: join(tempDir, "slow-presets.json"),
						R1_PICKER_SENTINEL: sentinelPath,
					},
				}),
			);
			const started = Date.now();
			const slowResult = await slowClient.callTool({ name: "request_model_selection", arguments: {} });
			const elapsed = Date.now() - started;
			assert.ok(!slowResult.isError, slowResult.content?.[0]?.text ?? "Slow launch request failed");
			assert.deepEqual(JSON.parse(slowResult.content?.[0]?.text ?? ""), { status: "expired" });
			assert.ok(elapsed < 420, `Slow launch timeout took ${elapsed} ms`);
			const deadline = Date.now() + 1500;
			while (!existsSync(sentinelPath)) {
				if (Date.now() > deadline) throw new Error("Late browser was not closed after timeout");
				await new Promise((resolve) => setTimeout(resolve, 25));
			}
			assert.equal(readFileSync(sentinelPath, "utf8"), "late-closed");
			console.log("MCP picker: slow-launch-timeout");
		} finally {
			await slowClient.close().catch(() => {});
		}

		const pausedPath = join(tempDir, "paused-presets.json");
		const holder = spawn(process.execPath, [fileURLToPath(import.meta.url), "hold-lock"], {
			env: { ...env, R1_HOLD_PATH: pausedPath, R1_HOLD_PROFILE: JSON.stringify(expectedProfile) },
			stdio: ["pipe", "pipe", "pipe"],
		});
		trackedChildren.push(holder);
		await waitForLine(holder, "HELD\n");
		if (process.platform !== "win32") {
			holder.kill("SIGSTOP");
		}
		await new Promise((resolve) => setTimeout(resolve, 250));
		const blocked = savePreset(pausedPath, "Contender Early", expectedProfile, 200);
		assert.deepEqual(blocked, { ok: false, error: "Could not acquire presets lock." });
		assert.equal(existsSync(pausedPath), false);
		if (process.platform !== "win32") {
			holder.kill("SIGCONT");
		}
		holder.stdin.end("go\n");
		const holderClose = await new Promise((resolve, reject) => {
			holder.once("error", reject);
			holder.once("close", (code, signal) => resolve({ code, signal }));
		});
		assert.equal(holderClose.code, 0);
		assert.equal(holderClose.signal, null);
		const after = savePreset(pausedPath, "Contender After", expectedProfile, 3000);
		assert.equal(after.ok, true, after.error);
		const pausedLoaded = loadPresets(pausedPath);
		assert.equal(pausedLoaded.loadError, null);
		const pausedNames = pausedLoaded.presets.map((preset) => preset.name);
		assert.equal(pausedNames.length, 2);
		assert.ok(pausedNames.includes("Holder Preset"));
		assert.ok(pausedNames.includes("Contender After"));
		assert.equal(existsSync(`${pausedPath}.lock.sqlite-journal`), false);
		console.log("MCP picker: paused-holder-lock");

		const crashPath = join(tempDir, "crash-presets.json");
		const crashed = spawn(process.execPath, [fileURLToPath(import.meta.url), "hold-lock"], {
			env: { ...env, R1_HOLD_PATH: crashPath, R1_HOLD_PROFILE: JSON.stringify(expectedProfile) },
			stdio: ["pipe", "pipe", "pipe"],
		});
		trackedChildren.push(crashed);
		await waitForLine(crashed, "HELD\n");
		crashed.kill("SIGKILL");
		await new Promise((resolve, reject) => {
			crashed.once("error", reject);
			crashed.once("close", resolve);
		});
		const crashResults = await Promise.all([
			spawnSavePreset(concurrentScript, crashPath, "After Crash A", expectedProfile),
			spawnSavePreset(concurrentScript, crashPath, "After Crash B", expectedProfile),
		]);
		for (const result of crashResults) assert.equal(result.ok, true, result.error);
		const crashLoaded = loadPresets(crashPath);
		assert.equal(crashLoaded.loadError, null);
		const crashNames = crashLoaded.presets.map((preset) => preset.name);
		assert.equal(crashNames.length, 2);
		assert.ok(crashNames.includes("After Crash A"));
		assert.ok(crashNames.includes("After Crash B"));
		assert.equal(existsSync(`${crashPath}.lock.sqlite-journal`), false);
		console.log("MCP picker: crash-recovery-lock");

		if (process.platform !== "win32") {
			assert.equal(statSync(`${presetsPath}.lock.sqlite`).mode & 0o777, 0o600);
		}
		const badPath = join(tempDir, "bad-presets.json");
		mkdirSync(`${badPath}.lock.sqlite`, { recursive: true });
		assert.deepEqual(savePreset(badPath, "Fail Closed", expectedProfile, 150), {
			ok: false,
			error: "Could not save the presets file.",
		});
		assert.equal(existsSync(badPath), false);
		console.log("MCP picker: lock-permissions-and-failclosed");
	} finally {
		await client.close().catch(() => {});
		for (const child of trackedChildren) {
			await cleanupChild(child);
		}
		rmSync(tempDir, { recursive: true, force: true });
	}
}
