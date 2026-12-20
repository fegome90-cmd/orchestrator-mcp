import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const widths = [320, 390, 728];
const caseIds = ["ceiling:cascade", "channel:native", "d:different", "d:same", "impl:different", "impl:same", "policies:r1", "worker:dynamic"];
const reportPrefix = "R1 picker regression: ";
const timeout = 10_000;
const usage = "Usage: node tests/run-r1-picker.browser.mjs [--with-return] [generated-fixture.html]";

let withReturn = false;
let fixture;
for (const arg of process.argv.slice(2)) {
	if (arg === "--with-return") {
		withReturn = true;
	} else if (arg.startsWith("-")) {
		throw new Error(`Unknown option: ${arg}\n${usage}`);
	} else if (fixture === undefined) {
		fixture = arg;
	} else {
		throw new Error(`Too many fixture arguments.\n${usage}`);
	}
}
const html = fixture
	? readFileSync(fixture, "utf8")
	: execFileSync(process.execPath, [fileURLToPath(new URL("./r1-picker.browser.mjs", import.meta.url))], {
		encoding: "utf8",
		timeout,
	});

function checkReport(text) {
	const separator = text.indexOf("\n");
	if (separator < 0) throw new Error("Incomplete fixture report");
	const result = JSON.parse(text.slice(separator + 1));
	if (text.slice(0, separator) !== `${reportPrefix}${result?.status}`) {
		throw new Error("Inconsistent fixture status");
	}
	if (!Array.isArray(result.cases)) {
		throw new Error(`${result.status}: ${result.message ?? "missing cases"}`);
	}
	const ids = result.cases.map((item) => `${item?.role}:${item?.selection}`).sort();
	const failures = result.cases.filter((item) => item?.ok !== true);
	const passed = result.cases.length - failures.length;
	if (result.status !== "PASS" || ids.length !== caseIds.length || ids.some((id, i) => id !== caseIds[i]) || failures.length) {
		const failedIds = failures.map((item) => `${item?.role}:${item?.selection}`).join(", ");
		throw new Error(`${result.status}, ${passed}/${caseIds.length} passed; cases: ${ids.join(", ")}; failed: ${failedIds || "none"}`);
	}
	return passed;
}

async function testViewport(browser, width) {
	const page = await browser.newPage({
		viewport: { width, height: 900 },
		offline: true,
		serviceWorkers: "block",
	});
	try {
		await page.setContent(html, { waitUntil: "domcontentloaded", timeout });
		const report = page.locator("body > pre").filter({ hasText: /^R1 picker regression: / });
		const text = await report.textContent({ timeout });
		const passed = checkReport(text ?? "");
		console.log(`${width}px: PASS ${passed}/${caseIds.length}`);
	} finally {
		await page.close();
	}
}

const browser = await chromium.launch({ headless: true, timeout, channel: process.env.PICKER_TEST_CHANNEL || undefined });
console.log(`Chromium ${browser.version()}`);
let failed = false;
try {
	for (const width of widths) {
		try {
			await testViewport(browser, width);
		} catch (error) {
			failed = true;
			process.exitCode = 1;
			console.error(`${width}px: ${error instanceof Error ? error.message : error}`);
		}
	}
} finally {
	await browser.close();
}
if (withReturn && !failed) {
	const result = spawnSync(
		process.execPath,
		[fileURLToPath(new URL("./r1-return.browser.mjs", import.meta.url))],
		{ stdio: "inherit" },
	);
	if (result.error) {
		console.error(result.error);
		process.exitCode = 1;
	} else if (result.status !== 0) {
		process.exitCode = result.status ?? 1;
	}
}
