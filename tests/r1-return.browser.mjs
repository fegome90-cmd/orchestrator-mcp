import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

const role = {
	providerInstanceId: "fixture",
	model: "fixture/alpha",
	runtimeMode: "approval-required",
	options: [{ id: "thinking", value: "high" }],
};

async function exercise(page, action) {
	page.setDefaultTimeout(5000);
	await page.locator("#cancel").waitFor();
	if (action === "cancel") return page.click("#cancel");
	if (action === "close") return page.close();
	const catalog = [{
		id: "fixture", label: "Synthetic", canDirect: true, canWork: true,
		modes: [role.runtimeMode],
		models: [{ id: role.model, label: "Alpha", effort: { id: "thinking", values: ["high", "low"] } }],
	}];
	await page.setInputFiles("#catalog-file", {
		name: "fixture.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(catalog)),
	});
	for (const id of ["d", "a"]) {
		await page.selectOption("#" + id + "-provider", "fixture");
		await page.click("#" + id + "-summary");
		await page.click("#" + id + "-list [data-model-id]");
		await page.selectOption("#" + id + "-perm", role.runtimeMode);
		await page.selectOption("#" + id + "-effort", "low");
	}
	await page.click("#prepare");
	await page.selectOption("#d-effort", "high");
	assert.equal(await page.isVisible("#confirm"), false);
	await page.selectOption("#a-effort", "high");
	await page.click("#prepare");
	assert.equal(await page.isVisible("#copy"), false);
	await page.evaluate(() => {
		document.querySelector("#confirm").click();
		document.querySelector("#cancel").click();
	});
}

if (process.argv[2] === "child") {
	const { pickerServer } = await import("../examples/t3/picker-server.mjs");
	const actions = ["confirm", "cancel", "close"];
	await serveStdio(() => pickerServer(async () => {
		const browser = await chromium.launch({ channel: process.env.PICKER_TEST_CHANNEL || undefined });
		browser.on("context", context => context.on("page", page => {
			exercise(page, actions.shift()).catch(error => {
				console.error(error);
				process.exit(1);
			});
		}));
		return browser;
	}));
} else {
	const client = new Client({ name: "picker-test", version: "1" });
	await client.connect(new StdioClientTransport({
		command: process.execPath, args: [fileURLToPath(import.meta.url), "child"],
		env: Object.fromEntries(["PICKER_TEST_CHANNEL", "PLAYWRIGHT_BROWSERS_PATH"]
			.filter(key => process.env[key])
			.map(key => [key, process.env[key]])),
	}));
	try {
		for (const expected of [
			{ status: "confirmed", selection: { director: role, workerA: role, workerB: null } },
			{ status: "cancelled" }, { status: "cancelled" },
		]) {
			const result = await client.callTool({ name: "request_model_selection", arguments: {} });
			assert.ok(!result.isError, result.content[0].text);
			assert.deepEqual(JSON.parse(result.content[0].text), expected);
			console.log("MCP picker:", expected.status);
		}
	} finally {
		await client.close();
	}
}
