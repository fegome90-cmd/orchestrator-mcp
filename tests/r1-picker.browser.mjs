import { readFileSync } from "node:fs";

// Emit a standalone browser fixture. Exercise the shipped HTML without a DOM shim.
async function exercisePicker() {
	const el = (id) => document.getElementById(id);
	const choose = (id, value) => {
		el(id).value = value;
		el(id).dispatchEvent(new Event("change", { bubbles: true }));
	};
	const assert = (condition, message) => {
		if (!condition) throw new Error(message);
	};
	const catalog = [{
		id: "fixture",
		label: "Instancia de prueba",
		canDirect: true,
		canWork: true,
		modes: ["approval-required", "auto-accept-edits"],
		models: ["fixture/alpha", "fixture/beta"].map((id) => ({
			id,
			label: id,
			effort: { id: "thinking", values: ["low", "high"] },
		})),
	}];
	await new Promise((resolve, reject) => {
		const status = el("catalog-status");
		const observer = new MutationObserver(() => {
			observer.disconnect();
			clearTimeout(timer);
			resolve();
		});
		const timer = setTimeout(() => {
			observer.disconnect();
			reject(new Error("La importación no respondió"));
		}, 2000);
		observer.observe(status, { childList: true });
		const data = new DataTransfer();
		data.items.add(new File([JSON.stringify(catalog)], "fixture.json", { type: "application/json" }));
		el("catalog-file").files = data.files;
		el("catalog-file").dispatchEvent(new Event("change", { bubbles: true }));
	});
	assert(el("catalog-status").textContent.startsWith("Catálogo local cargado"), "No se importó el catálogo sintético");

	async function pick(role, modelId) {
		const browser = el(`${role}-browser`);
		const summary = el(`${role}-summary`);
		assert(!browser.open, `La lista de ${role} ya estaba abierta`);
		await new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error(`La lista de ${role} no abrió`)), 2000);
			browser.addEventListener("toggle", () => {
				clearTimeout(timer);
				resolve();
			}, { once: true });
			summary.click();
		});
		const button = el(`${role}-list`).querySelector(`[data-model-id="${modelId}"]`);
		assert(browser.open && button, `No se puede elegir ${modelId} para ${role}`);
		button.focus();
		button.click();
		return { closed: !browser.open, focused: document.activeElement === summary };
	}

	const alpha = "fixture/alpha", beta = "fixture/beta";
	const permissions = { d: "auto-accept-edits", a: "approval-required" };
	for (const role of ["d", "a"]) {
		choose(`${role}-provider`, "fixture");
		await pick(role, alpha);
		choose(`${role}-perm`, permissions[role]);
	}
	function prepare() {
		for (const role of ["d", "a"]) choose(`${role}-effort`, "high");
		el("form").requestSubmit();
		const message = el("out").value;
		assert(!el("result").hidden && message.includes('"value": "high"'), "No se preparó el mensaje de prueba");
		return message;
	}
	const cases = [];
	for (const role of ["d", "a"]) {
		for (const modelId of [alpha, beta]) {
			const message = prepare();
			const navigation = await pick(role, modelId);
			const same = modelId === alpha;
			const state = {
				model: el(`${role}-model`).value,
				effort: el(`${role}-effort`).value,
				permissionsUnchanged: Object.entries(permissions).every(([id, value]) => el(`${id}-perm`).value === value),
				visible: !el("result").hidden,
				messageUnchanged: message === el("out").value,
				...navigation,
			};
			const ok = state.model === modelId && state.effort === (same ? "high" : "") &&
				state.visible === same && (!same || state.messageUnchanged) &&
				state.permissionsUnchanged && state.closed && state.focused;
			cases.push({ role, selection: same ? "same" : "different", ok, state });
		}
		await pick(role, alpha);
	}
	return { status: cases.every(({ ok }) => ok) ? "PASS" : "FAIL", cases };
}

function report(result) {
	const output = document.createElement("pre");
	output.textContent = `R1 picker regression: ${result.status}\n${JSON.stringify(result, null, 2)}`;
	document.body.append(output);
	console.log(`R1_PICKER_REGRESSION ${JSON.stringify({ status: result.status, message: result.message })}`);
	for (const item of result.cases ?? []) console.log(`R1_PICKER_CASE ${JSON.stringify(item)}`);
}

const html = readFileSync(new URL("../examples/t3/r1-picker.html", import.meta.url), "utf8");
if (!html.includes("</body>")) throw new Error("No se puede montar la prueba en la ficha");
const harness = `<script>(${exercisePicker})().then(${report}, error => (${report})({ status: 'ERROR', message: error.message }));</script>`;
process.stdout.write(html.replace("</body>", () => `${harness}</body>`));
