import { readFileSync } from "node:fs";

// Emit a standalone browser fixture. Exercise the shipped HTML without a DOM shim.
async function exercisePicker() {
	const el = (id) => document.getElementById(id);
	const assert = (condition, message) => {
		if (!condition) throw new Error(message);
	};
	const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
	async function waitFor(predicate, message, timeout = 3000) {
		const deadline = performance.now() + timeout;
		while (!predicate()) {
			if (performance.now() > deadline) throw new Error(message);
			await nextFrame();
		}
	}
	const setValue = (id, value) => {
		const node = el(id);
		assert(node, `Falta #${id}`);
		node.value = value;
		node.dispatchEvent(new Event("input", { bubbles: true }));
		node.dispatchEvent(new Event("change", { bubbles: true }));
	};
	const optionValues = (id) => [...el(id).options].map((option) => option.value).filter(Boolean);
	const optionStates = (id) => [...el(id).options].map((option) => ({ value: option.value, disabled: option.disabled }));
	const isPlainObject = (v) => v && typeof v === "object" && !Array.isArray(v);
	const hasExactKeys = (value, expectedKeys) => {
		if (!isPlainObject(value)) return false;
		const keys = Object.keys(value).sort();
		const expected = [...expectedKeys].sort();
		return keys.length === expected.length && keys.every((key, index) => key === expected[index]);
	};
	const prefix = (role) => (role === "d" ? "d" : `w-${role}`);
	const idFor = (role, suffix) => `${prefix(role)}-${suffix}`;

	const catalog = [
		{
			id: "fixture",
			label: "Instancia de prueba",
			canDirect: true,
			canWork: true,
			canNativeSubagent: true,
			modes: ["approval-required", "auto-accept-edits", "full-access"],
			models: [
				{
					id: "fixture/alpha",
					label: "Alpha",
					effort: { id: "thinking", values: ["low", "high"] },
					supportsOrchestratorPhases: true,
				},
				{
					id: "fixture/beta",
					label: "Beta",
					effort: { id: "thinking", values: ["low", "high"] },
					supportsOrchestratorPhases: false,
				},
			],
		},
		{
			id: "fixture-ext",
			label: "Instancia externa",
			canDirect: false,
			canWork: true,
			canNativeSubagent: false,
			modes: ["approval-required", "full-access"],
			models: [{ id: "fixture-ext/gamma", label: "Gamma", effort: null }],
		},
	];

	const initialWorkers = ["impl", "review", "explore"];
	await waitFor(() => typeof window.initPicker === "function", "La ficha no expone initPicker");
	await window.initPicker({
		catalog,
		presets: [],
		title: "Prueba sintética R1",
		serverManagedPresets: false,
	});
	await waitFor(() => (el("catalog-status")?.textContent ?? "").startsWith("Catálogo inyectado"), "No se inyectó el catálogo sintético");
	await waitFor(() => el("workers")?.querySelectorAll(".worker-card").length === 3, "No se crearon las 3 tarjetas iniciales");

	const cardIds = () => [...document.querySelectorAll("#workers .worker-card")].map((card) => card.dataset.workerId);

	async function resetAll() {
		setValue("policy-interaction", "default");
		setValue("policy-max-repairs", "2");
		const phases = el("d-phases-enabled");
		if (phases?.checked && !phases.disabled) phases.click();
		for (const id of initialWorkers) setValue(`w-${id}-channel`, "delegate_task");
		await nextFrame();
		for (const id of initialWorkers) setValue(`w-${id}-provider`, "");
		setValue("d-provider", "");
		await nextFrame();
	}

	async function configureRole(role, { provider, model, effort, perm } = {}) {
		if (provider !== undefined) {
			setValue(idFor(role, "provider"), provider);
			if (provider) await waitFor(() => !el(idFor(role, "browser")).hidden, `No se habilitó el selector de modelos de ${role}`);
		}
		if (model !== undefined) await pick(role, model);
		if (effort !== undefined) setValue(idFor(role, "effort"), effort);
		if (perm !== undefined) setValue(idFor(role, "perm"), perm);
	}

	async function pick(role, modelId) {
		const pre = prefix(role);
		const browser = el(`${pre}-browser`);
		const summary = el(`${pre}-summary`);
		const list = el(`${pre}-list`);
		assert(!browser.open, `La lista de ${role} ya estaba abierta`);
		await waitFor(() => !browser.hidden, `La lista de ${role} está oculta`);
		await new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				browser.removeEventListener("toggle", onToggle);
				reject(new Error(`La lista de ${role} no abrió`));
			}, 3000);
			const onToggle = () => {
				clearTimeout(timer);
				resolve();
			};
			browser.addEventListener("toggle", onToggle, { once: true });
			summary.click();
		});
		assert(browser.open, `La lista de ${role} no abrió`);
		const button = [...list.querySelectorAll("[data-model-id]")].find((node) => node.dataset.modelId === modelId);
		assert(button, `No existe el modelo ${modelId} para ${role}`);
		button.focus();
		button.click();
		await waitFor(() => !browser.open, `La lista de ${role} no se cerró`);
		await nextFrame();
		return { closed: !browser.open, focused: document.activeElement === summary };
	}

	async function prepare() {
		el("form").requestSubmit();
		await waitFor(() => !el("result").hidden && el("out").value.trim().length > 0, "No se preparó la selección");
		return el("out").value;
	}

	function parseOut() {
		const text = el("out").value.trim();
		try {
			return JSON.parse(text);
		} catch {
			// Fall back to an embedded JSON document when the field includes prose.
		}
		const start = text.indexOf("{");
		const end = text.lastIndexOf("}");
		assert(start >= 0 && end > start, "El mensaje preparado no contiene JSON");
		return JSON.parse(text.slice(start, end + 1));
	}

	const permissionIds = ["d-perm", "w-impl-perm", "w-review-perm", "w-explore-perm", "policy-ceiling"];
	const snapshotPermissions = () => JSON.stringify(Object.fromEntries(permissionIds.map((id) => [id, el(id).value])));

	const cases = [];
	async function runCase(role, selection, fn) {
		try {
			const { ok = false, ...state } = await fn();
			cases.push({ role, selection, ok: Boolean(ok), state });
		} catch (error) {
			cases.push({
				role,
				selection,
				ok: false,
				state: { error: error instanceof Error ? error.message : String(error) },
			});
		}
	}

	await runCase("ceiling", "cascade", async () => {
		await resetAll();
		await configureRole("d", { provider: "fixture", model: "fixture/alpha", effort: "high", perm: "full-access" });
		await configureRole("impl", { provider: "fixture", model: "fixture/alpha", effort: "high", perm: "full-access" });
		setValue("w-review-channel", "invoke_subagent");
		await waitFor(() => !el("w-review-native-type-wrap").hidden, "review no cambió a invoke_subagent");
		setValue("w-review-provider", "fixture");
		await waitFor(() => !el("w-review-browser").hidden, "No se habilitó el selector de review");
		setValue("w-review-native-type", "self");
		await pick("review", "fixture/alpha");
		setValue("w-review-effort", "high");
		setValue("w-review-isolation", "share");
		await nextFrame();
		const before = {
			policyCeiling: el("policy-ceiling").value,
			policyCeilingDisabled: el("policy-ceiling").disabled,
			implPerm: el("w-impl-perm").value,
			reviewChannel: el("w-review-channel").value,
			reviewModel: el("w-review-model").value,
			reviewPerm: el("w-review-perm").value,
			reviewPermDisabled: el("w-review-perm").disabled,
		};
		setValue("d-perm", "approval-required");
		await waitFor(() => el("policy-ceiling").value === "approval-required", "policy-ceiling no reflejó el cambio del director");
		await nextFrame();
		const after = {
			policyCeiling: el("policy-ceiling").value,
			policyCeilingDisabled: el("policy-ceiling").disabled,
			implPerm: el("w-impl-perm").value,
			status: (el("status").textContent ?? "").trim(),
			statusHidden: el("status").hidden,
			reviewChannel: el("w-review-channel").value,
			reviewModel: el("w-review-model").value,
			reviewPerm: el("w-review-perm").value,
			reviewPermDisabled: el("w-review-perm").disabled,
		};
		const ok =
			before.policyCeiling === "full-access" &&
			before.policyCeilingDisabled === true &&
			before.implPerm === "full-access" &&
			before.reviewChannel === "invoke_subagent" &&
			before.reviewPerm === "inherit" &&
			before.reviewPermDisabled === true &&
			after.policyCeiling === "approval-required" &&
			after.policyCeilingDisabled === true &&
			after.implPerm === "" &&
			after.status.length > 0 &&
			after.statusHidden === false &&
			after.reviewChannel === "invoke_subagent" &&
			after.reviewModel === "fixture/alpha" &&
			after.reviewPerm === "inherit" &&
			after.reviewPermDisabled === true;
		return { ok, before, after };
	});

	await runCase("channel", "native", async () => {
		await resetAll();
		await configureRole("d", { provider: "fixture", model: "fixture/alpha", effort: "high", perm: "approval-required" });
		const initialChannel = el("w-review-channel").value;
		setValue("w-review-channel", "invoke_subagent");
		await waitFor(() => el("w-review-role-wrap").hidden && !el("w-review-native-type-wrap").hidden, "review no cambió a invoke_subagent");
		const providerOptions = optionStates("w-review-provider");
		const fixtureOption = providerOptions.find((option) => option.value === "fixture");
		const extOption = providerOptions.find((option) => option.value === "fixture-ext");
		const nativeEligible = Boolean(fixtureOption && !fixtureOption.disabled) && Boolean(extOption) && extOption.disabled === true;
		setValue("w-review-provider", "fixture");
		await waitFor(() => !el("w-review-browser").hidden, "No se habilitó el selector de review");
		const nativeState = {
			roleWrapHidden: el("w-review-role-wrap").hidden,
			nativeTypeWrapVisible: !el("w-review-native-type-wrap").hidden,
			providerOptions,
			permLocked: el("w-review-perm").disabled === true && el("w-review-perm").value === "inherit",
		};
		const isolationOptions = optionValues("w-review-isolation");
		const nativeIsolation =
			["inherit", "share", "branch"].every((value) => isolationOptions.includes(value)) &&
			!isolationOptions.includes("shared") &&
			!isolationOptions.includes("worktree");
		setValue("w-review-native-type", "self");
		setValue("w-review-isolation", "share");
		await pick("review", "fixture/alpha");
		setValue("w-review-effort", "high");
		await nextFrame();
		await prepare();
		const selection = parseOut();
		const review = (selection.workers ?? []).find((worker) => worker.id === "review");
		const reviewOptions = review?.options ?? [];
		const nativeJson =
			Boolean(review) &&
			selection.schemaVersion === 2 &&
			review.channel === "invoke_subagent" &&
			review.role === null &&
			review.nativeType === "self" &&
			review.runtimeMode === "inherit" &&
			review.isolation === "share" &&
			review.providerInstanceId === "fixture" &&
			review.model === "fixture/alpha" &&
			reviewOptions.length === 1 &&
			reviewOptions[0].id === "thinking" &&
			reviewOptions[0].value === "high";
		setValue("w-review-channel", "delegate_task");
		await waitFor(() => !el("w-review-role-wrap").hidden && el("w-review-native-type-wrap").hidden, "review no volvió a delegate_task");
		await waitFor(() => el("result").hidden, "Restaurar delegate_task no ocultó el resultado");
		await nextFrame();
		const restored = {
			channel: el("w-review-channel").value,
			roleVisible: !el("w-review-role-wrap").hidden,
			nativeTypeHidden: el("w-review-native-type-wrap").hidden,
			providerReset: el("w-review-provider").value === "",
			permDisabled: el("w-review-perm").disabled,
			permValue: el("w-review-perm").value,
			isolationOptions: optionValues("w-review-isolation"),
			resultHidden: el("result").hidden,
		};
		setValue("w-review-provider", "fixture");
		await waitFor(() => !el("w-review-perm").disabled, "Re-elegir proveedor en delegate_task no rehabilitó permisos");
		const reenabledPermOptions = optionValues("w-review-perm");
		const restoredClean =
			restored.channel === "delegate_task" &&
			restored.roleVisible &&
			restored.nativeTypeHidden &&
			restored.providerReset &&
			restored.permDisabled === true &&
			restored.permValue === "" &&
			["shared", "worktree"].every((value) => restored.isolationOptions.includes(value)) &&
			!restored.isolationOptions.includes("inherit") &&
			!reenabledPermOptions.includes("inherit") &&
			restored.resultHidden;
		return {
			ok: initialChannel === "delegate_task" && nativeEligible && nativeState.permLocked && nativeIsolation && nativeJson && restoredClean,
			initialChannel,
			nativeEligible,
			...nativeState,
			isolationOptions,
			nativeIsolation,
			review: review ?? null,
			nativeJson,
			restored,
			restoredClean,
		};
	});

	async function testDirectorReselection(selection, targetModel) {
		await runCase("d", selection, async () => {
			await resetAll();
			await configureRole("d", { provider: "fixture", model: "fixture/alpha", effort: "high", perm: "auto-accept-edits" });
			const preparedMessage = await prepare();
			const permissions = snapshotPermissions();
			const navigation = await pick("d", targetModel);
			await nextFrame();
			const same = targetModel === "fixture/alpha";
			const state = {
				...navigation,
				model: el("d-model").value,
				effort: el("d-effort").value,
				visible: !el("result").hidden,
				messageUnchanged: preparedMessage === el("out").value,
				permissionsUnchanged: permissions === snapshotPermissions(),
				closed: !el("d-browser").open,
				focused: document.activeElement === el("d-summary"),
			};
			const ok =
				state.model === targetModel &&
				state.effort === (same ? "high" : "") &&
				state.visible === same &&
				(!same || state.messageUnchanged) &&
				state.permissionsUnchanged &&
				state.closed &&
				state.focused;
			return { ok, ...state };
		});
	}

	async function testWorkerReselection(selection, targetModel) {
		await runCase("impl", selection, async () => {
			await resetAll();
			await configureRole("d", { provider: "fixture", model: "fixture/alpha", effort: "high", perm: "auto-accept-edits" });
			await configureRole("impl", { provider: "fixture", model: "fixture/alpha", effort: "high", perm: "approval-required" });
			setValue("w-impl-role", "implementation");
			setValue("w-impl-isolation", "shared");
			const preparedMessage = await prepare();
			const permissions = snapshotPermissions();
			const navigation = await pick("impl", targetModel);
			await nextFrame();
			const same = targetModel === "fixture/alpha";
			const state = {
				...navigation,
				model: el("w-impl-model").value,
				effort: el("w-impl-effort").value,
				visible: !el("result").hidden,
				messageUnchanged: preparedMessage === el("out").value,
				permissionsUnchanged: permissions === snapshotPermissions(),
				closed: !el("w-impl-browser").open,
				focused: document.activeElement === el("w-impl-summary"),
			};
			const ok =
				state.model === targetModel &&
				state.effort === (same ? "high" : "") &&
				state.visible === same &&
				(!same || state.messageUnchanged) &&
				state.permissionsUnchanged &&
				state.closed &&
				state.focused;
			return { ok, ...state };
		});
	}

	await testDirectorReselection("different", "fixture/beta");
	await testDirectorReselection("same", "fixture/alpha");
	await testWorkerReselection("different", "fixture/beta");
	await testWorkerReselection("same", "fixture/alpha");

	await runCase("policies", "r1", async () => {
		await resetAll();
		setValue("policy-interaction", "plan");
		setValue("policy-max-repairs", "4");
		await configureRole("d", { provider: "fixture", model: "fixture/alpha", effort: "high", perm: "auto-accept-edits" });
		const phases = el("d-phases-enabled");
		await waitFor(() => phases.disabled === false, "Las fases no se habilitaron con el modelo compatible");
		if (!phases.checked) phases.click();
		await waitFor(
			() => phases.checked === true && !el("d-planner-model").disabled && optionValues("d-planner-model").length > 0,
			"No se activaron los controles de fases",
		);
		const plannerChoices = optionValues("d-planner-model");
		const plannerModel = plannerChoices.includes("fixture/alpha") ? "fixture/alpha" : plannerChoices[0];
		setValue("d-planner-model", plannerModel);
		await waitFor(() => optionValues("d-planner-effort").length > 0, "Sin esfuerzo para el planificador");
		const plannerEffortChoices = optionValues("d-planner-effort");
		const plannerEffort = plannerEffortChoices.includes("high") ? "high" : plannerEffortChoices[0];
		setValue("d-planner-effort", plannerEffort);
		await waitFor(() => optionValues("d-executor-model").length > 0, "Sin modelos para el ejecutor");
		const executorChoices = optionValues("d-executor-model");
		const executorModel = executorChoices.includes("fixture/beta")
			? "fixture/beta"
			: executorChoices.find((value) => value !== plannerModel) ?? executorChoices[0];
		setValue("d-executor-model", executorModel);
		await waitFor(() => optionValues("d-executor-effort").length > 0, "Sin esfuerzo para el ejecutor");
		const executorEffortChoices = optionValues("d-executor-effort");
		const executorEffort = executorEffortChoices.includes("low") ? "low" : executorEffortChoices[0];
		setValue("d-executor-effort", executorEffort);
		await nextFrame();
		await prepare();
		const selection = parseOut();
		const phasesValue = selection.director?.orchestratorPhases ?? null;
		const phasesMatch =
			isPlainObject(phasesValue) &&
			hasExactKeys(phasesValue, ["executor", "planner"]) &&
			isPlainObject(phasesValue.planner) &&
			hasExactKeys(phasesValue.planner, ["effort", "model"]) &&
			phasesValue.planner.model === plannerModel &&
			phasesValue.planner.effort === plannerEffort &&
			isPlainObject(phasesValue.executor) &&
			hasExactKeys(phasesValue.executor, ["effort", "model"]) &&
			phasesValue.executor.model === executorModel &&
			phasesValue.executor.effort === executorEffort;
		const parsedOk =
			selection.schemaVersion === 2 &&
			selection.director?.interactionMode === "plan" &&
			selection.policies?.interactionMode === "plan" &&
			selection.policies?.maxRepairs === 4 &&
			selection.policies?.permissionCeiling === selection.director?.runtimeMode &&
			phasesMatch;
		setValue("policy-max-repairs", "5");
		await waitFor(() => el("result").hidden, "Cambiar max-repairs no ocultó el resultado");
		const hiddenByRepairs = el("result").hidden;
		setValue("policy-max-repairs", "4");
		await prepare();
		setValue("policy-interaction", "default");
		await waitFor(() => el("result").hidden, "Cambiar interaction no ocultó el resultado");
		const hiddenByInteraction = el("result").hidden;
		setValue("policy-interaction", "plan");
		await waitFor(() => phases.disabled === false, "El modelo compatible no rehabilitó las fases");
		if (!phases.checked) phases.click();
		await waitFor(() => phases.checked === true, "No se pudo reactivar la casilla de fases");
		await pick("d", "fixture/beta");
		await waitFor(() => phases.disabled === true && phases.checked === false, "El modelo sin fases no deshabilitó y desmarcó las fases");
		const state = {
			plannerModel,
			plannerEffort,
			executorModel,
			executorEffort,
			phasesMatch,
			parsedOk,
			hiddenByRepairs,
			hiddenByInteraction,
			phasesUnsupported: phases.disabled === true && phases.checked === false,
			phasesDisabled: phases.disabled,
			phasesChecked: phases.checked,
			schemaVersion: selection.schemaVersion,
			directorInteractionMode: selection.director?.interactionMode,
			policyInteractionMode: selection.policies?.interactionMode,
			maxRepairs: selection.policies?.maxRepairs,
			permissionCeiling: selection.policies?.permissionCeiling,
			directorRuntimeMode: selection.director?.runtimeMode,
			orchestratorPhases: phasesValue,
		};
		const ok = parsedOk && hiddenByRepairs && hiddenByInteraction && state.phasesUnsupported;
		return { ok, ...state };
	});

	await runCase("worker", "dynamic", async () => {
		await resetAll();
		await waitFor(() => cardIds().length === 3, "No hay 3 tarjetas iniciales");
		const startIds = cardIds();
		const startsWithThree = startIds.length === 3 && initialWorkers.every((id) => startIds.includes(id));
		let capReached = false;
		while (cardIds().length < 12) {
			assert(el("add-worker").disabled === false, "add-worker deshabilitado antes de llegar a 12");
			const before = cardIds().length;
			el("add-worker").click();
			await waitFor(() => cardIds().length === before + 1, "No se agregó una tarjeta de worker");
		}
		const fullIds = cardIds();
		capReached = fullIds.length === 12 && new Set(fullIds).size === 12 && el("add-worker").disabled === true && fullIds.includes("w4");
		assert(el("w-w4-remove"), "Falta el botón para quitar la tarjeta w4");
		el("w-w4-remove").click();
		await waitFor(() => cardIds().length === 11, "No se quitó la tarjeta w4");
		const afterRemoveIds = cardIds();
		const removeWorks = afterRemoveIds.length === 11 && !afterRemoveIds.includes("w4") && el("add-worker").disabled === false;
		el("add-worker").click();
		await waitFor(() => cardIds().length === 12, "No se agregó una tarjeta tras quitar w4");
		const refilledIds = cardIds();
		const noDuplicates = refilledIds.length === 12 && new Set(refilledIds).size === 12 && el("add-worker").disabled === true;
		while (true) {
			const extra = cardIds().filter((id) => !initialWorkers.includes(id));
			if (!extra.length) break;
			const before = cardIds().length;
			el(`w-${extra[extra.length - 1]}-remove`).click();
			await waitFor(() => cardIds().length === before - 1, "No se quitó una tarjeta dinámica");
		}
		const resetIds = cardIds();
		const resetClean =
			resetIds.length === 3 && initialWorkers.every((id) => resetIds.includes(id)) && el("add-worker").disabled === false;
		await configureRole("d", { provider: "fixture", model: "fixture/alpha", effort: "high", perm: "approval-required" });
		await prepare();
		const selection = parseOut();
		const emptyOmitted =
			Array.isArray(selection.workers) && selection.workers.length === 0 && selection.director?.model === "fixture/alpha";
		const state = {
			startsWithThree,
			startIds,
			fullIds,
			capReached,
			afterRemoveIds,
			removeWorks,
			refilledIds,
			noDuplicates,
			resetIds,
			resetClean,
			emptyOmitted,
			finalWorkers: selection.workers,
		};
		return { ok: startsWithThree && capReached && removeWorks && noDuplicates && resetClean && emptyOmitted, ...state };
	});

	await nextFrame();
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
