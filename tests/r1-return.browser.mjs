import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { chromium } from "playwright";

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
} else {
	const { pickerServer, validateSelectionAgainstCatalog } = await import("../examples/t3/picker-server.mjs");
	const tempDir = mkdtempSync(join(tmpdir(), "r1-picker-test-"));
	const presetsPath = join(tempDir, "presets.json");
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
		assert.equal(statSync(presetsPath).mode & 0o777, 0o600);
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

		const baseline = validateSelectionAgainstCatalog(expectedSelection, catalog);
		assert.equal(baseline.ok, true, `Baseline selection should validate: ${baseline.error ?? ""}`);

		const unlistedModel = structuredClone(expectedSelection);
		unlistedModel.workers[0].model = "fixture/unlisted";
		const unlistedResult = validateSelectionAgainstCatalog(unlistedModel, catalog);
		assert.equal(unlistedResult.ok, false);
		assert.match(unlistedResult.error, /not in the catalog/);

		const aboveCeiling = structuredClone(expectedSelection);
		aboveCeiling.director.runtimeMode = "approval-required";
		aboveCeiling.policies.permissionCeiling = "approval-required";
		aboveCeiling.workers[0].runtimeMode = "full-access";
		const aboveCeilingResult = validateSelectionAgainstCatalog(aboveCeiling, catalog);
		assert.equal(aboveCeilingResult.ok, false);
		assert.match(aboveCeilingResult.error, /cannot exceed the director's permissions/);

		const unsupportedNative = structuredClone(expectedSelection);
		unsupportedNative.workers[1].providerInstanceId = "fixture-partial";
		unsupportedNative.workers[1].model = "fixture-partial/known";
		unsupportedNative.workers[1].options = [{ id: "variant", value: "high" }];
		const unsupportedNativeResult = validateSelectionAgainstCatalog(unsupportedNative, catalog);
		assert.equal(unsupportedNativeResult.ok, false);
		assert.match(unsupportedNativeResult.error, /native subagents/);

		const unsupportedPhases = structuredClone(expectedSelection);
		unsupportedPhases.director.orchestratorPhases = {
			planner: { model: "fixture/alpha", effort: "high" },
			executor: { model: "fixture/alpha", effort: "low" },
		};
		const unsupportedPhasesResult = validateSelectionAgainstCatalog(unsupportedPhases, catalog);
		assert.equal(unsupportedPhasesResult.ok, false);
		assert.match(unsupportedPhasesResult.error, /does not support orchestrator phases/);

		console.log("MCP picker: revalidation");
	} finally {
		await client.close().catch(() => {});
		rmSync(tempDir, { recursive: true, force: true });
	}
}
