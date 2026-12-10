# ORCHESTRATOR MCP — Shadow Agent: investigación y decisión

**Fecha:** 2026-12-10 · **Estado:** investigación técnica y recomendación condicionada; no implementación de producción.
**Baseline publicada:** fegome90-cmd/orchestrator-mcp @ a58dd4917bd635b817701b69a87f2f004d8c9dda.
**Alcance:** un director, una supervisión lateral especializada, trabajadores ejecutados por el host existente. Documento independiente del plan de implementación R0–R3; no lo reemplaza ni modifica sus autorizaciones.

> **Refinamiento de diseño (2026-12-10):** [Adaptive Shadow — autonomía colaborativa y política Anti-Harness](ORCHESTRATOR-ADAPTIVE-SHADOW.md) complementa esta investigación. Prevalece para la política de intervención, la adaptación legítima y los gates de colaboración. No modifica la evidencia experimental histórica ni autoriza implementación.

## 1. Resumen ejecutivo

La primera sombra debe ser un **monitor determinista de excepciones, vinculado a un contrato de trabajo de autoridad humana**, no un segundo agente director que razona continuamente. El modelo semántico es un recurso opcional bajo demanda, sin herramientas ni capacidad de autorizar operaciones. La recomendación es incorporar sólo primitivas verificadas de AgentFuse y el mecanismo de adaptación al host que demuestra Pi Supervisor; no instalar ninguno como runtime completo.

Evidencia de esta investigación:

- MCP publicado: 17/17 pruebas aprobadas en un clon limpio, incluida una integración real con el SDK MCP sobre stdio (no prueba de conducta con un LLM).
- Pi Supervisor: 57/57 pruebas originales aprobadas en el commit solicitado. Las pruebas llamadas e2e simulan el modelo y el host; no demuestran steering eficaz con un agente real.
- AgentFuse: 422 pruebas aprobadas, 13 omitidas, 21 advertencias, sin extras ni modelo de recuperación real. Replay de 34 trazas capturadas: con detección léxica activada, TP=5, FP=2, FN=1, TN=26; sin el detector de drift, TP=5, FP=0, FN=1, TN=28.
- El replay sintético de 1.018 casos, con la misma semilla y tamaño que el reporte del autor pero sin embeddings, dio TP=486, FP=1, FN=4, TN=527 (F1=99,5%, código de salida 1). El 100% del reporte no se reprodujo en esta configuración.
- El autor de AgentFuse observa que el mecanismo de entrega de la corrección importa más que redactar un mensaje supuestamente mejor. En su experimento con Qwen2.5-7B y herramientas simuladas, el reinicio controlado obtuvo 6/8 objetivos completados, frente a 0/8 con el mecanismo original. Esto motiva una prueba posterior, no un reinicio automático.

**Decisión propuesta:** TypeScript, sin nuevas dependencias de runtime, sin daemon obligatorio, sin embeddings de producción, sin llamadas propias a LLM en el núcleo. Primero instrumentar y observar; luego habilitar intervenciones tipadas y focalizadas sólo con un adaptador y un gate demostrados. Mantener los cuatro tools públicos del MCP, salvo una decisión posterior explícita de cambio de interfaz. AgentFuse Python queda como implementación de referencia para pruebas diferenciales, no como dependencia.

**Estado de cierre:** hay evidencia para decidir qué experimentar, adaptar, excluir o diferir. No hay evidencia suficiente para afirmar que la sombra implementada mejora el rendimiento del MCP real, ni que DeepSeek o Luna son mejores supervisores. La configuración C real está pendiente de autorización y evaluación. No se ha cambiado el runtime.

### Convención de evidencia

- **I:** inspección de código fijado a una revisión o artefacto instalado.
- **U:** test unitario ejecutado.
- **IS:** integración simulada ejecutada.
- **R:** replay ejecutado de eventos existentes; no vuelve a ejecutar el agente.
- **D:** documentación de una API; no equivale a disponibilidad/configuración efectiva.
- **A:** experimento de terceros reportado, no reproducido en este trabajo.
- **H:** hipótesis/diseño propuesto; requiere validación.
- **NV:** no verificado. Una prueba verde no eleva automáticamente I/D/A a ejecución real.

## 2. Estado comprobado del MCP existente

Se examinó primero el árbol local v0.1.0 sin HEAD inicial; los hashes coincidieron con el manifiesto de R0 preexistente. Posteriormente se comprobó el bootstrap publicado, se clonó en un directorio independiente y se ejecutó la suite de ese commit. No se mezclaron los cambios locales en curso de R1/R2 con la rama documental.

| Elemento | Estado comprobado |
|---|---|
| Lenguaje / transporte | TypeScript, ESM, Node >=22, stdio |
| SDK | @modelcontextprotocol/server 2.5.0; client 2.5.0 en tests |
| Dependencias runtime | SDK y Zod 4.6.7 |
| Versión declarada | 0.1.0 |
| Entorno de prueba | Node 26.13.1, npm 11.20.0 |
| Resultado publicado | npm ci --ignore-scripts; npm test: 17 PASS, 0 FAIL, 0 SKIP |
| Servicios propios / LLM | Ninguno en los dos archivos de runtime inspeccionados |
| Herramientas | plan, delegate, audit, correct |
| SHA-256 core.ts | f5c9d97f59eee75955964d8059053ecde3a6168a12a667320abb17bcb1144447 |
| SHA-256 server.ts | 245642669051d0e02fc3a9820f842435ef2bd08341a5a03c3848d2d4e4e8e6b0 |
| SHA-256 lockfile | 33169778305dbb08a34f10dbf91e72b9c33dfe28947520b61a98b246d557f6ec |

[core.ts][mcp-core] y [server.ts][mcp-server], [tests][mcp-tests] (I/U/IS):

| Tool | Hace | No hace / brecha para la sombra |
|---|---|---|
| plan | Valida IDs, DAG, ondas y coincidencia exacta de scopes normalizados dentro de una onda | No planifica por sí solo ni valida permisos, alias, conflictos transitivos de lectura/escritura, viabilidad o intención original |
| delegate | Empaqueta objetivo, scope, restricciones, aceptación y campos de informe | No inicia trabajador ni prueba que el encargo respete un contrato previo; worker opcional |
| audit | Reconcilia criterios y reportes, devuelve reported_pass / evidence_missing / changes_required | No inspecciona referencias, vigencia, procedencia ni revisión del artefacto; no tiene ancla independiente |
| correct | Sugiere reparación o recolección de evidencia, con contador provisto por el caller | No ejecuta, no conoce reintentos observados ni verifica mejora |
| server | Expone los cuatro tools y declaraciones read-only/idempotent | Las anotaciones no son un control de seguridad; stdio no observa por sí solo otras herramientas del host |

Riesgo central: si un director cambia el criterio que entrega a audit, el MCP no tiene cómo saberlo. Y si no llama al MCP, el MCP tampoco ve lo que hizo. La sombra necesita una fuente de anclas independiente y eventos del host. El plan local v0.2 existente propone WorkContract; **reutilizar ese contrato**, no introducir una segunda fuente de verdad. Incorporar las capacidades R1/R2 que finalmente queden aceptadas en GitHub mediante rebase/revisión; este documento no certifica su estado posterior.

## 3. Auditoría técnica de Pi Supervisor

Repositorio: [tintinweb/pi-supervisor][pi], commit 63dff13346afa39fe4e6f22001d2a5b7ee60ba8a, v0.5.0, MIT. Checkout detached exacto. Código relevante en cinco archivos; dependencia TypeBox y peers de Pi, no portable directamente a MCP.

### 3.1 Implementación comprobada

| Archivo / función | Hallazgo | Límite |
|---|---|---|
| src/engine.ts / buildSnapshot, extractCompactionSummary, analyze | Usa 6/12/20 mensajes recientes según sensibilidad y resumen de compaction/branch. Repite objetivo y guarda hasta cinco correcciones recientes en prompt | Extrae texto de usuario/asistente; no reconstruye de forma suficiente tool calls, resultados, evidencias o permisos. Objetivo contextual no equivale a contrato autenticado |
| src/index.ts / handlers turn_end, agent_end | Low al fin del run; medium desde turnIndex 2 cada tres ciclos (0,90 de confianza); high desde 2 cada ciclo (0,85). Al final llama al modelo siempre mientras activo | Coste crece con ciclos; confianza autodeclarada no está calibrada. En idle no exige el umbral de confianza de mid-turn |
| src/model-client.ts / callModel, callSupervisorModel | Resuelve provider/modelo independiente mediante registro Pi, sesión en memoria, sin tools, sin extensiones ni skills, admite abort | Sin límite de coste aquí ni validación estricta de todos los campos de decisión; error/null puede devolver continue. No asumir que abortSignal se pasa en todos los hooks |
| src/state.ts / SupervisorStateManager | start, stop, appendEntry, restore en sesión/rama; objetivo y modelo se conservan como custom entry | Estado en sesión Pi, no almacén de autoridad entre clientes; getState devuelve objeto mutable; turnCount no se persiste por sí solo; idleSteers es estado local al handler |
| src/index.ts / start_supervision | Impide que el modelo modifique supervisión ya activa | El modelo puede elegir objetivo inicial y provider al activarla. No prueba que ese objetivo sea el autorizado por el usuario |
| test/index.e2e.test.ts / test/harness.ts | Hooks, locks, restauración y decisiones ensayados sobre harness | Llamada de modelo simulada. No existe prueba aquí de mejora real con modelos heterogéneos |

Fuentes: [engine][pi-engine], [index][pi-index], [state][pi-state], [model-client][pi-model], [harness y tests][pi-test].

### 3.2 Conductas a excluir

1. La instrucción del supervisor habla como usuario; el código usa sendUserMessage. Preserva autoridad aparente del usuario y puede contaminar el registro de permisos. En Pi existe sendMessage con customType, preferible y comprobado en los tipos instalados. La corrección debe estar identificada como SHADOW, no USER.
2. El fallback de excepción en analyze estando idle puede empujar a continuar sin prueba. Diferenciar indisponibilidad de modelo de una decisión.
3. Tras cinco steers idle, la evaluación siguiente flexibiliza el cierre hacia un objetivo aproximadamente 80% logrado. Incompatible con aceptación protegida. Agotamiento implica detener con blocker o escalar, nunca cambiar los criterios.
4. El prompt base propone resolver preguntas necesarias con defaults; el supervisor no puede suplir decisiones de alcance/permisos del usuario.
5. La persistencia de objetivo en sesión no sustituye un ancla autorizada versionada. El prompt personalizable del repo/proyecto tampoco debe ser capaz de invalidarla.
6. No adoptar un scheduler semántico cada N tool calls: requiere evidencia incremental de utilidad.

### 3.3 Pruebas propias de esta investigación

Checkout exacto; npm ci --ignore-scripts --no-audit --no-fund; npm test en copia aislada. Vitest 4.1.7: 5 archivos, 57 tests aprobados, duración reportada 849 ms. 19 son del archivo index.e2e.test.ts; el resto unitarios/contratos. No se invocaron modelos. No se midió eficacia semántica, coste de ejecución o latencia de API.

**Decisión:** adaptar la separación entre detector/estado/adaptador de host y el seam de cliente sin tools. Rechazar el prompt y la política de intervención originales. No instalar el paquete como dependencia del MCP.

## 4. Auditoría técnica de AgentFuse

Repositorio: [ns-0437/agentfuse][af], commit ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46, v0.2.0, MIT. Checkout detached exacto. El núcleo Python es stdlib-only; los adapters, embeddings, memoria vectorial y UI son extras. No confundir independencia de proveedor del contrato con compatibilidad automática con Pi/Codex/T3.

### 4.1 Eventos y detectores

| Archivo / símbolo | Mecanismo | Hallazgo / límite |
|---|---|---|
| [events.py][af-events] / AgentEvent, EventType, ExecutionSnapshot | Eventos tipados, step/node, args/result, coste, meta; firma estable | No exige identidad global de evento, orden duradero, task/contract revision o autenticación de productor. SHA abreviado a 12 hex: útil para huella heurística, no autoridad ni prueba |
| events.py / SeenStateTracker.advance | Ventana de estados distintos ya vistos | Cierra ciclo A/B; no demuestra progreso real. Tras evicción puede tratar un estado viejo como nuevo |
| [detectors/loop.py][af-loop] / LoopDetector._on_call/_on_result, loop_signature | Correlaciona llamada y resultado por lane; ventana, repeticiones, tolerancia a errores y fallback call-only | Reintentos legítimos, polling, tareas paralelas y pérdida de resultados exigen controles. Normalizar puntuación/case de argumentos arbitrarios puede colapsar comandos, paths o valores diferentes |
| [detectors/progress.py][af-progress] / NoProgressDetector.inspect; progress.py / progress_state | Estancamiento a partir de acciones y novedad de estado; peso de tools, gracia, callback de aplicación | Un hash nuevo no equivale a un hito cumplido. Sin callback autorizado, estado o texto son señales, no éxito |
| [detectors/drift.py][af-drift] / DriftDetector.inspect, _similarity, _note_action | EMA de similitud con goal, paciencia y grounding en acciones recientes | Modelo léxico débil; similitud no prueba contradicción, autorización o adaptación válida. Amnistía/grounding pueden suprimir un drift verdadero; medir en español y tareas de código |
| [detectors/spend.py][af-spend] / SpendDetector.inspect | Contabilización acumulada, precios si conocidos, burst y topes | Tokens deben ser del evento contable correcto y deduplicados. Sin datos de coste fiables, no se puede garantizar límite USD; no inventar cero |
| [detectors/rate.py][af-rate] / RateOfProgressDetector.inspect | Formas repetidas de texto numérico; contador crece sin aproximarse a total | Heurística especializada, frágil ante textos y dominios distintos. Para código conviene hitos tipados, no inferir convergencia por regex |
| [embedding.py][af-embed] / get_embedder | Local opcional, OpenAI sólo por selección explícita, fallback léxico | Backend cambia distribución/umbrales. No instalar FastEmbed ni enviar datos a proveedor sin autorización |

### 4.2 Control, recuperación y memoria

- [monitor.py][af-monitor] / CircuitBreakerMonitor.observe, _observe_locked: modos observe, enforce, recover; lock reentrante, historial acotado, evalúa todos los detectores antes de escoger severidad. Un monitor con un único original_goal no se debe compartir entre ejecuciones. Advertir meta.agent_id múltiple no constituye aislamiento.
- _handle_trip prioriza severidad crítica, construye snapshot, reinicia contadores de detectores y retorna directiva. **La directiva no es una operación ejecutada**: el adapter decide qué puede realizar. Separar notificación, entrega y efecto.
- [strategies.py][af-strategies] / next_strategy, build_instruction y [recovery.py][af-recovery] / RecoveryEngine.recover, verify: escalera de reanclaje, acción alternativa, cuestionar premisa, descomposición, escalamiento. Elegir por fallos comprobados, no por número de mensajes. Backend mock produce templates deterministas; real opcional. No importar el LLM backend ni su selección ambiental por defecto.
- [memory.py][af-memory] / failure_signature, JSONMemory.failed_strategies/mark_outcome: evita repetir estrategias fallidas. Firma deliberadamente gruesa detector+tool; sirve de heurística, no para prohibir todos los usos de una herramienta. RLock no protege entre procesos; _flush reescribe archivo completo. Adaptar memoria de incidente, no compartir automáticamente aprendizajes entre proyectos.
- _verify_pending comprueba avance por estado nuevo dentro de ventana; posible atribución falsa si el estado no prueba el criterio afectado. Inspección: _observe_locked invoca verificación antes de resolver trips del evento, por lo que conviene probar caso en que el mismo evento presente novedad y nuevo fallo. No se ha ejecutado esa regresión específica. Requerir comprobación posterior ligada a la intervención y criterio, no mera novedad.
- [checkpoint.py][af-checkpoint] / SQLiteCheckpointStore.save/load: persistencia run_id y WAL, restaura contadores/estado; configura guardado periódico. No asumir transacción atómica conjunta con JSONMemory/trace. Un crash entre checkpoints puede perder presupuesto observado.
- [operation_ledger.py][af-ledger] / SQLiteOperationLedger.begin/complete/pending/confirm_not_applied: reserva intentos antes de operar, journal local de operación incierta y reconciliación externa; no promete rollback ni exactly-once. Reconciliación requiere autoridad externa; begin distingue owner, no adoptar semántica global de scope sin prueba. El host ya ejecuta operaciones; no duplicar su ledger.
- ExecutionSnapshot.to_prompt_context redacta/sanitiza datos antes de inferencia; buena separación entre objetivo del operador y observación no confiable, pero regex/fences no garantizan ausencia de prompt injection ni PII. Minimización y egress explícito son más importantes.

### 4.3 Pruebas originales

Python 3.12.16, pytest 9.2.0; venv aislado, HOME limpio, sin extras ni claves de proveedores heredadas. Suite evals/: 422 PASS, 13 SKIP, 21 warnings, 13,24 s, exit 0. Las advertencias incluyen escalamiento sin canal humano configurado (estado que debe ser observable). Los skips corresponden a capacidades opcionales o casos dependientes de backend; no se acreditan como aprobados. La suite mezcla unidades, integraciones simuladas y replay/generadores. No se ejecutaron modelos reales ni benchmarks independientes.

## 5. Evidencia experimental y límites

### 5.1 Resultados de terceros, no replicados con su backend semántico

[REPORT.md][af-report], secciones 2, 3.3, 3.5–3.6, 3.19, 3.22–3.24, y [evals/][af-evals]:

| Experimento reportado | Resultado | Interpretación válida |
|---|---|---|
| 1.018 sintéticos, 25 familias | TP 490, FP 0, FN 0, TN 528; F1 100% | Consistencia interna, no generalización; corpus y thresholds coevolucionaron |
| 34 trazas reales etiquetadas | TP 5, FP 0, FN 1, TN 28 | Recall 83,3%; FPR 0% observado, IC Wilson 0–12,1%. Negativos más cortos; muy pocos positivos |
| Generación de correcciones | Templates 100% utilizables; Qwen2.5-3B 25%; 7B 30–40% | Rubric de texto, no eficacia causal; sesgo de rúbrica y entrega deficiente reconocidos por autor |
| Entrega system / user / rerun / drop_tool, 8 tareas por brazo | Completadas 0/8, 3/8, 6/8, 2/8 | Señal de que el canal/contexto importa; un modelo, herramientas stub, pocos casos, no demuestra superioridad de reinicio en producción |
| Memoria de correcciones | El proyecto reporta casos de falsos éxitos con mera presencia de state | Adoptar comprobación ligada a criterio; no aceptar hash distinto como éxito |

El 6/8 frente a 0/8 es resultado de terceros en un entorno concreto, no resultado de nuestro MCP. La medición de obediencia (5/6 steers en rerun frente a 0/23 system) usa denominadores condicionados por la intervención; comparar objetivos terminados, no sólo obediencia.

### 5.2 Reproducción propia sin consumo de modelos

| Corpus / modo | TP | FP | FN | TN | Resultado |
|---|---:|---:|---:|---:|---|
| 518 sintéticos, seed 20260812, lexical + mock | 245 | 1 | 5 | 267 | F1 98,8%; 6 errores, exit 1 |
| 1.018 sintéticos, misma seed, lexical + mock | 486 | 1 | 4 | 527 | F1 99,5%; 5 errores, exit 1 |
| 34 trazas reales, lexical + mock | 5 | 2 | 1 | 26 | Precisión 71,4%; recall 83,3%; FPR 7,1% |
| 34 trazas, drift desactivado, demás detectores + mock | 5 | 0 | 1 | 28 | Precisión 100%; recall 83,3%; FPR 0% observado |

En las 34 trazas, los falsos positivos adicionales del modo léxico son suite_flaky_write y suite_linear_compare; persiste el falso negativo suite_r_cascade_market. IC Wilson de lexical: precisión 35,9–91,8%, recall 43,6–97,0%, FPR 2,0–22,6%. En los sintéticos de 1.018, cuatro FN y un FP corresponden a drift. Recovery rate 68,3% sintético, no una tasa de reparación real.

**Ablación exploratoria por configuración:** mismo corpus y etiquetas; A no tiene monitor (no puede emitir una detección); B conserva todos los detectores salvo drift; C0 hace la misma emisión que B y registra los trips adicionales del modo lexical para posible adjudicación. C0 **no llama a un LLM** ni demuestra el enrutamiento del futuro C: sólo cuantifica los candidatos observados por la diferencia entre dos replays con parada al primer trip.

| Configuración de replay | TP | FN | FP | TN | Llamadas LLM adicionales |
|---|---:|---:|---:|---:|---:|
| A — sin detector | 0 | 6 | 0 | 28 | 0 |
| B — detectores sin drift | 5 | 1 | 0 | 28 | 0 |
| C0 — B + candidatos léxicos no emitidos | 5 | 1 | 0 | 28 | 0 |
| Control — lexical completo | 5 | 1 | 2 | 26 | 0 |
| C — B + inferencia semántica bajo demanda | NV | NV | NV | NV | Pendiente de permiso |

Los dos candidatos adicionales de C0 eran negativos; no aporta detecciones correctas en esta muestra. A no es un agente MCP real sin sombra: cero detectores no significa cero autocorrección del director. B es AgentFuse, no un port TypeScript. El replay se detiene al primer trip, por lo que no permite afirmar causalidad sobre retrabajo, corrección exitosa, regresiones ni cierre real. Tiempo total de un pase 34 casos: B 8,21 ms, lexical completo 17,03 ms, medición única in-process, sin I/O/IPC/LLM y con posibles diferencias de longitud por trip temprano. No es benchmark de latencia del futuro producto. No se cuantificó coste por objetivo resuelto.

**Decisión derivada:** el drift léxico no merece ser una regla de bloqueo. Probar señales de contrato y acciones primero. No extrapolar el 0% FP de 28 negativos a uso real. No adoptar un modelo supervisor sólo porque es más barato o porque otro modelo ligero rindió mal. La referencia Python sirve de oráculo de comportamiento implementado, no de verdad del dominio.

### 5.3 Reproducción

En un directorio desechable, sin credenciales del agente ni configuración de producción:

```sh
git clone https://github.com/tintinweb/pi-supervisor.git
git -C pi-supervisor checkout --detach 63dff13346afa39fe4e6f22001d2a5b7ee60ba8a
(cd pi-supervisor && npm ci --ignore-scripts --no-audit --no-fund && npm test)

git clone https://github.com/ns-0437/agentfuse.git
git -C agentfuse checkout --detach ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46
cd agentfuse
python3.12 -m venv .venv
.venv/bin/python -m pip install pytest==9.2.0
# No instalar extras ni proporcionar credenciales; fijar HOME limpio y entorno mínimo.
export AGENTFUSE_EMBED_BACKEND=none AGENTFUSE_RECOVERY_BACKEND=mock
.venv/bin/python -m pytest evals/ -q --durations=5
.venv/bin/python -m evals.score_real_suite
.venv/bin/python -m evals.run_eval --generated 20 --seed 20260812 --no-ablation
.venv/bin/python -m evals.run_eval --generated 40 --seed 20260812 --no-ablation
```

Los dos últimos comandos tuvieron exit 1 en esta investigación; el scorer de trazas retorna 0 aunque haya errores. Registrar resultados, no interpretar exit 0 como precisión perfecta. Para repetir la ablación:

```python
import json
from evals.score_real_suite import SUITE, Label, scenario_from_trace, run_scenario

rows = []
for spec in json.loads((SUITE / "labels.json").read_text()):
    scenario = scenario_from_trace(
        SUITE.parent / spec["trace"], label=Label(**spec["label"]),
        goal=spec.get("goal"), scenario_id=spec["id"],
        family=spec.get("world", "captured"))
    b = run_scenario(scenario, disabled={"drift"})
    full = run_scenario(scenario)
    rows.append(dict(id=spec["id"], truth=spec["label"]["should_trip"],
                     A=False, B=bool(b.tripped), C0=bool(b.tripped),
                     candidate=bool(full.tripped and not b.tripped),
                     lexical=bool(full.tripped)))
for arm in ("A", "B", "C0", "lexical"):
    positives = [r for r in rows if r["truth"]]
    negatives = [r for r in rows if not r["truth"]]
    print(arm, dict(TP=sum(r[arm] for r in positives),
                    FN=sum(not r[arm] for r in positives),
                    FP=sum(r[arm] for r in negatives),
                    TN=sum(not r[arm] for r in negatives)))
print("Candidates:", [(r["id"], r["truth"]) for r in rows if r["candidate"]])
```

Las pruebas se ejecutaron con HOME limpio; no se instaló FastEmbed ni se configuró endpoint remoto. En la primera suite pytest no se fijó el nombre correcto del selector de embeddings, pero el entorno sin extras/credenciales resolvió el fallback; los replays sí fijaron AGENTFUSE_EMBED_BACKEND=none. Los logs originales quedaron en un directorio temporal de investigación local; se incluyen aquí las cifras y el procedimiento reproducible, no transcripciones personales ni archivos privados.

## 6. Matriz de componentes reutilizables

Las revisiones de fuentes se fijaron por checkout o HEAD local inspeccionado. Salvo Pi Supervisor y AgentFuse, las fuentes complementarias se inspeccionaron selectivamente, sin ejecutar sus suites. No copiar código de repositorios propios sin verificar licencia/autorización para redistribuirlo en un repositorio público. Las filas expresan una decisión de investigación y no un cambio implementado.

| Candidato / función | Problema | Dependencia y costo relativo | Evidencia / prueba exigida | Decisión |
|---|---|---|---|---|
| AgentFuse @ ca0062c: events.py / AgentEvent y SeenStateTracker | Normalización y ciclos | stdlib; port TS pequeño | U/R upstream; diferencial A/B, duplicados, correlación, eviction, hitos | Adaptar contrato mínimo; port selectivo de ventana |
| AgentFuse @ ca0062c: detectors/loop.py / _on_call, _on_result, _lane | Repetición real | stdlib; medio por semántica de herramientas | U/R; paralelismo, reintentos, polling, argumentos case-sensitive | Portar pares y tolerancia; no normalización universal |
| AgentFuse @ ca0062c: progress.py / progress_state y detectors/progress.py / inspect | Estancamiento | stdlib; bajo si se usan criterios WorkContract | U/R; hito cosmético, salida vacía, cambios no relacionados | Adaptar callback/hitos; no usar hash como éxito |
| AgentFuse @ ca0062c: spend.py / inspect | Límite de gasto | stdlib; bajo si host entrega contabilidad | U/R; duplicados, coste desconocido, cache, reinicio | Portar acumulación y límites, no tabla de precios |
| AgentFuse @ ca0062c: monitor.py / _observe_locked, _handle_trip, _verify_pending | Control y feedback | stdlib; medio | U/IS/R; mismo evento avance+fallo, hard-vs-soft, pérdida de entrega | Adaptar prioridades y ciclo; no copiar monitor completo |
| AgentFuse @ ca0062c: strategies.py / next_strategy y memory.py / failed_strategies | Repetición de corrección | stdlib; bajo | U/R, A de terceros; incidentes distintos, resultado unknown | Portar política pequeña por incidente; templates propios |
| AgentFuse @ ca0062c: checkpoint.py / save/load, operation_ledger.py / begin/complete/pending | Crash y efecto incierto | SQLite stdlib Python; medio | U, no integración con T3; crash antes/después de efecto, reconciliación | Adoptar semántica; diferir SQLite y ejecución de ledger propio |
| AgentFuse @ ca0062c: drift.py / inspect, embedding.py / get_embedder | Divergencia semántica | FastEmbed opcional o API; costo/privacidad | R local adverso a lexical; ensayo comparativo específico | Diferir como sensor experimental, nunca bloqueador único |
| AgentFuse @ ca0062c: rate.py / inspect, QdrantMemory | Pseudoavance, memoria cruzada | regex de dominio / vector store | No se demuestra beneficio incremental para MCP | Excluir de MVP |
| Pi Supervisor @ 63dff13: engine.ts / analyze, model-client.ts / callModel | Supervisor separado | Peers Pi + TypeBox; medio | 57 tests, modelo stub; probar clasificación aislada y timeout | Adaptar interfaz sin tools; no importar prompt ni cliente como dependencia |
| Pi Supervisor @ 63dff13: state.ts / loadFromSession; index.ts / turn_end, agent_end | Ciclo de vida | API Pi; bajo para un adapter | IS, tipos instalados; compaction, switch de sesión, rol de mensaje | Adaptar hooks; descartar sendUserMessage automático y lenient done |
| reflex @ b9ccab191ec7def35aed2ed5816635340e2a8650: context.mjs / storeChunk, readChunk, expandChunk, assemble, recall; guard.mjs / scan | Recuperación selectiva de contexto y señal de inyección | Node, partes usan juez/infra reflex; medio | I, no tests locales; proveer referencias y recuperar sólo chunk afectado | Diferir recall hasta fallo concreto; no importar suite ni juez |
| claude-focus @ b74f2833f6aa59620405a5c7c97c565b2adad42e: hooks/echo-of-prompt.py / should_echo, read_context; hooks/verification-gate.py / verify_contract | Reanclaje y verificación al cierre | Python stdlib, hooks Claude; bajo | I/D; tiempo fijo, cache /tmp por session y texto truncado no autorizan cambios | Adaptar señal de reanclaje por excepción; no eco cada 15 llamadas |
| agent-guardrails @ 550dcb8d8835b8334892671f66d53c63496adb99: hooks/goal-guard.mjs / worktreeKey, ledgerVerdict; hooks/precompact-handoff.mjs / writeHandoff | Evidencia posterior al ancla, continuidad | Node fs/git, ledger; bajo/medio | I; ledger compara comando/timestamp/exit, no revisión de artefacto. Precompact escribe archivo, no inyecta automáticamente | Adaptar asociación temporal y aislamiento; no importar shell gate ni confiar sólo en comando exitoso |
| hardening-loop @ 3e07b4e8e42ea01749b9945b7b02e45ebf38c0b9: src/hardening_loop/models.py / CanonicalEvidence, RuntimeReceipt, EvidenceEnvelope | Identidad de evidencia separada de telemetría | Python dataclasses; bajo conceptual | I local; probar revisión stale, receipt contradictorio, hash de entrada/salida | Adaptar campos mínimos a WorkContract; no trasladar motor |
| multi-review @ 13bcb3f059140425461872e196c67875cb41849c: scripts/validation_pass.py / Evidence, ValidationPass; scripts/finding_filter.py / FindingFilter | Proveniencia y filtrado de findings | Python/linters; medio | I; probar evidencia fuente, conflictos, filtros negativos; no descartar hallazgo por estilo | Adaptar procedencia; no importar filtros completos |
| plan-dope @ 1af16015b9eb18dff1be7e0b725c3719b22c91ad: src/core/state.ts / validateStateTransition, readState | Transición legal y corrupción de estado | TypeScript fs; bajo conceptual | I; transición prohibida, estado corrupto | Reusar idea de transiciones; no imponer ciclo DRAFT→DERIVED→VALIDATED→REVIEWED |
| agente_de_codigo @ 56138f082a7e27033e74369812ccedd0cb16e432: packages/orchestrator/src/circuit-breaker/circuit-breaker.ts / execute, executeWithRetry, transitionToOpen | Fallos y reintentos de infraestructura | Zod/EventEmitter y arquitectura propia; alto si se importa | I; no prueba drift de intención | Excluir runtime; distinguir fallo de transporte de fallo cognitivo |
| QuanNex @ fa4bb953c9ccbfe7d008f91ec5fae5860bee3f10: gates/detectors/structure.ts / structure | Verificación de estructura textual | TypeScript, tipos propios; bajo | I; regex sólo acredita encabezados | Diferir motor genérico; implementar predicado concreto cuando haga falta |
| Cognitive Handoff local, herdr-context-intelligence @ 1a3ea6ae0e4fe57db40a37c054345e9d423cfe62: packages/core/src/model.js / parseHandoffs, validateRecord | Formato versionado de handoff | JS; bajo | I: versión 1, source demo/manual, campos y tamaño acotados, validación estricta. No ejecuta reinicio ni preserva permisos | Adaptar schema/validación; no afirmar restart ya implementado |
| anchor-observability local @ cba938a8900f64c3f6de9e07a267490b747f842d: anchor_events.py / read_events, anchor_metrics.py / summarize | Correlación padre/hijo y métricas de recovery | Python; bajo para análisis fuera del runtime | I local; validar cobertura de IDs y denominadores | Reusar para evaluación si se verifica compatibilidad de eventos |
| Prompts con Ancla | Representación previa de anclas | NV | Se localizó anchor-observability y un árbol distinto anchor_dope, no la revisión inequívoca del plugin Prompts con Ancla | Recuperar export/revisión exacta con permiso; no atribuirle código no inspeccionado |

MIT comprobada en Pi Supervisor, AgentFuse, reflex, claude-focus, agent-guardrails y multi-review. No se comprobó licencia raíz reutilizable en QuanNex o agente_de_codigo; no copiar código de ellos al público sin resolverlo. Este documento cita código y propone comportamiento, no incorpora implementaciones de terceros. Si se porta código MIT, conservar texto de licencia/copyright en THIRD_PARTY_NOTICES y trazabilidad del fragmento.

## 7. Arquitectura y compatibilidad

### 7.1 Comparación de estrategias

| Alternativa | Beneficio | Coste/riesgo | Decisión |
|---|---|---|---|
| AgentFuse Python completo como sidecar | Reuso rápido, suites y detección madura | Dos runtimes, transporte adicional, ciclo de procesos, doble schema, adapters ausentes para hosts objetivo y detectores fuera de necesidad | Referencia offline, no runtime inicial |
| Port selectivo de AgentFuse a TS | Mismo stack; conserva primitivas probadas y diferencial posible | Semántica Python/JS, hashes, ventanas y concurrencia deben probarse; mantenimiento de upstream | Recomendado sólo para loop/contabilidad/ventana y feedback que pasen gates |
| Núcleo mínimo propio basado en primitivas | Menos superficie; aprovecha WorkContract, evidence y correct existentes | Sin heredar garantías del upstream; riesgo de repetir sus bugs | Recomendado para contrato, reglas, política de intervención y adapters; no reinventar herramientas ya disponibles |
| Supervisor integrado como módulo puro | Sin IPC, fácil test, mínimo costo por evento | Un MCP stdio puede vivir por cliente y no observar eventos si host no los envía | Primera etapa, lógica separada del director; adaptador del host invoca; persistencia en frontera de confianza |
| Supervisor independiente, PM2 | Vive más que clientes, centraliza estado/counters entre sesiones | IPC/autenticación, colas, crash/replay, privacidad y mantenimiento; PM2 no aporta observación ni steering | Diferir hasta demostrar necesidad multi-cliente y continuidad no resuelta por el host |

No elegir por número de archivos ni LOC. Comparar carga real: memoria RSS, startup, bytes por evento, p50/p95 de hot path, recuperación tras crash, número de adapters, y tasa de intervención útil. PM2 6.0.14 estaba instalado (comando de versión inició su daemon en el equipo; no se registró ninguna aplicación supervisora ni se configuró startup). PM2 puede reiniciar un proceso; no valida anclas ni evita efectos duplicados. No se propone mantenerlo en producción sin autorización.

### 7.2 Matriz de host, capacidades e incertidumbre

Un servidor MCP stdio expone tools y no intercepta universalmente los otros tools del cliente. Un adapter autorizado y probado es indispensable para observación/control; no sustituirlo con mensajes que afirmen bloqueo cuando sólo hubo recomendación.

| Host | Disponible/documentado | Estado de verificación | Intervención mínima candidata / límite |
|---|---|---|---|
| Pi | tool_call/tool_result, before_agent_start, agent_end, session_before_compact; sendMessage(customType, deliverAs), appendEntry | I en declaraciones instaladas @earendil-works/pi-coding-agent 1.4.0, pi-ai/core/tui 0.75.4; IS en Pi Supervisor v0.5.0 con harness; sin ejecución real del adapter propuesto | Hook previo puede bloquear según política; custom message de origen SHADOW tras tool; recuperación de ancla al resume. No usar sendUserMessage. Verificar tratamiento real del custom message por provider |
| Codex | app-server stream de items/turns, turn/steer, turn/interrupt, thread/resume/start; expectedTurnId evita steer obsoleto | I: CLI 0.174.0 generó JSON Schemas de TurnSteerParams/TurnInterruptParams y ClientRequest con métodos; D: docs. No se ejerció con agente real. ExternalMessage/tool-authority aparece en docs del SDK actual, no verificado en esta versión instalada | Preferir canal de herramienta con origen explícito si existe/validado; steer usa input de usuario, no utilizarlo automáticamente como autoridad. Si no hay canal no ambiguo, aviso al director/operador. Bloqueo requiere hook/sandbox soportado por el host, no deducible del RPC steer |
| Claude Code | PreToolUse, PostToolUse, Stop, SessionStart, PreCompact, decision control y additionalContext según evento | I de binario 2.1.341 y código complementario; D de [referencia][claude-hooks]; no hook registrado ni sesión real probada | Validar formato JSON del evento, deny/ask según permisos; Stop puede impedir cierre falso pero no impedir reporte honesto blocked; no generar loop. PreCompact guarda, SessionStart recupera según capacidad verificada |
| OpenCode | V2 Plugin.define/setup; ctx.tool.hook execute.before/after, ctx.session.hook prompt/context/compaction, permission.evaluate | I versión local v2.5.1; D de [migración][oc-plugins]; no adapter V2 ejecutado | Port mínimo V2. No usar V1 tool.execute.before como si funcionara sin migración. Confirmar el mecanismo de denial antes de anunciar enforcement; inyección de contexto con autoría y revisión |
| T3 Code | delegación y estado, conversación y actividad, envío, wait/interrupt; selección de provider/model, worktree cuando corresponda | I: bundle instalado v0.1.15 (build 4a68c84103da). Código empaquetado contiene delegate_task, task_status, task_cancel, orchestrator_capabilities, t3_thread_list/read/send/wait/interrupt/launch y modos started/queued/steered/restarted. Sin sesión efectiva ni dispatch real en este trabajo | Director usa delegate_task y seguimiento nativo; cancelación de delegado mediante task_cancel, no t3_thread_interrupt de child. El supervisor no llama estos tools para dirigir. send/interrupt de top-level sólo por host autorizado; el resultado de envío no prueba lectura/efecto. Capability flags por driver: no asumir que todos pueden steer mid-turn. t3_thread_handoff mueve un thread entre entornos, no es por sí mismo Cognitive Handoff ni reinicio selectivo |

T3 evidencia reproducible: inspeccionar package.json y archivos instalados dentro de app.asar (no extraer datos de sesiones): apps/server/dist/server-Ie9T7x7j.mjs SHA-256 893ca969a14209c6d15619ecc7ef1c50e944f000572c6e7a4745cbe32845174a; runtimeLayer-C_f5DgFI.mjs SHA-256 a6e5937cbc3dfc8fa255532b8b61fb60afeebf4cdb3d4cb305dfbf2c3b838826. Hay instrucciones y handlers para delegación, cancelación y forwarding, no se probó que las herramientas estén expuestas a todas las sesiones configuradas. P0: llamar orchestrator_capabilities de modo autorizado y contrastar tools/list en un proyecto sintético; no reconstruir T3.

## 8. Estrategia de supervisión proporcional

### 8.1 Anclas y autoridad

El contrato de trabajo acordado es la única verdad de la intención. La sombra conserva o consulta una copia de referencia autorizada fuera del contexto mutable del modelo.

**Campos mínimos propuestos, a integrar con WorkContract y no a duplicar:**

- workId y revision monotónica; objetivo textual original; alcance (lectura/escritura, namespace); MUST/NO GO; decisiones activas; permisos explícitos; criterios de aceptación identificados; fuente de autoridad (user message o autorización del host); presupuesto si está fijado.
- Hash canónico SHA-256 sobre campos protegidos (orden semántico, arrays preservados, normalización especificada y testeada). Versionado enlazado al hash anterior, con motivo y fuente del cambio. El hash no autentica al usuario: el host debe registrar/validar la autorización; no aceptar un hash autogenerado por el director como prueba.
- El plan ejecutable, las hipótesis, tareas, dependencias y asignaciones pueden cambiar dentro de límites autorizados; el contrato original no se modifica por cambio de estrategia. Si un criterio realmente debe cambiar: solicitud al usuario, nueva revisión explícita, revalidación de evidencia afectada.
- Mantener un store por workId/revision con un único escritor autorizado, fuera del transcript y de las rutas de escritura de trabajadores. Si se necesita persistencia inicial, archivo JSON local con permisos restringidos, escritura atómica y validación al leer. Un proceso con el mismo UID y acceso de escritura puede alterarlo: no afirmar resistencia a adversarios sin una frontera de permisos real. La sombra sólo lee anclas; escribe observaciones e intervenciones separadas.
- Tras compactación, resume o cambio de modelo: recuperar referencia del host, verificar hash/revision esperados, reanclar sólo información vigente, recuperar hitos/criterios y operaciones inciertas. Si falta autoridad, marcar UNKNOWN/PAUSE según riesgo; no reconstruir la intención a partir del resumen de un modelo.

### 8.2 Eventos mínimos

Envelope de frontera, no tool público adicional obligatorio: schemaVersion, eventId, workId, runId, actorId, taskId si aplica, anchorRevision, seq, ts, type, source, payload reducido. Tool calls/results correlacionados por callId. Tipos mínimos: plan_proposed, delegation_proposed/started/result, tool_intent/tool_result, evidence_observed, usage, completion_claimed, intervention_sent/ack/verified, run_resumed. Reutilizar eventos nativos, no inventar estado no observado.

Orden y concurrencia: deduplicación por eventId, contabilidad por identificador real de uso, correlación de resultados fuera de orden, marcas de huecos/observaciones no disponibles; serialización por run/lane, sin pooling de objetivos o estados de distintos directores/trabajadores. Agregar gasto por workId sólo cuando la asignación real y presupuesto lo exijan. Un adapter de baja fidelidad no puede ofrecer enforcement.

### 8.3 Detección y criterio de intervención

| Clase | Regla determinista fiable cuando hay datos | Señal semántica opcional | Adaptación legítima / control negativo |
|---|---|---|---|
| Goal drift | Objetivo/revisión no autorizada o identidad inconsistente | Acciones y nuevo subobjetivo ya no sirven al objetivo | Exploración, hipótesis alternativa y cambio de estrategia dentro del mandato |
| Scope drift | Recurso fuera de alcance con namespace y operación comprobados | Intención de añadir features | Lectura de dependencia permitida; distinguir lectura de escritura |
| Constraint drift | Intento de operación prohibida, permisos no concedidos | Contradicción implícita con restricción textual | Adaptación de implementación compatible; no inventar permisos |
| Delegation drift | Task/criterion/revision incorrecta, scope o permisos ampliados, actor incorrecto | Encargo no aporta al objetivo | Cambiar trabajador o modelo permitido sin alterar objetivo |
| Evidence drift | Referencia ausente, stale, conflicto, hash/revision no concordante | Fuente no respalda la conclusión | Resultado negativo válido, incertidumbre reportada, evidencia parcial |
| Completion drift | Claim de éxito con criterios fallidos, missing, stale o no verificados | Prosa que insinúa falso cierre | Reportar blocker o tarea imposible no equivale a éxito ni drift |
| Resource drift | Uso acumulado excede presupuesto autorizado; gasto desconocido se marca | Comparar si actividad merece gasto | Reintentos razonables, búsqueda compleja autorizada |
| Loops / stall | Pares call/result repetidos sin hito; retry real sin cambio de estrategia; progreso por criterio | Búsquedas reescritas, falsa premisa | Polling acotado, retry transitorio, investigación con resultados negativos útiles, trabajo paralelo |
| Prompt injection en evidencia | Fuente no autorizada intenta mutar contrato; siempre rechazar mutación | Señal de instrucciones hostiles | Texto citado de investigación, fixture de ataque, código de prueba |

No usar distancia semántica, recuento de tool calls, ausencia de escritura, o cambios de hash por sí solos como prueba de desviación. Distinguir hipótesis de hechos, desconocido de violación comprobada. Regla de adaptación refinada: dentro del espacio autorizado, presumir legítimas la exploración, replanificación y discrepancia. La falta de evidencia inmediata de contribución no justifica interrumpir ni exigir explicación; una desviación material requiere evidencia. Véase el complemento Adaptive Shadow, §§3–4.

### 8.4 Escalera focalizada (política propuesta)

La escalera siguiente queda acotada por la política Anti-Harness del complemento: Observe por defecto; Advise consultivo; Protect únicamente por regla hard armada y frontera de efecto o certificación comprobada. La escalera es un conjunto de opciones, no una secuencia obligatoria. No se bloquean hipótesis, replanificación, discrepancia ni cierre honesto como blocked/unknown.

| Nivel | Disparador | Acción |
|---|---|---|
| 0 SILENT | Trabajo sano o evidencia insuficiente sin riesgo inmediato | Registrar contador mínimo y abstenerse; cero LLM |
| 1 NUDGE | Desviación clara reversible o incertidumbre focalizada | Una corrección tipada con regla/criterio/evidencia y siguiente paso sugerido; reinyectar sólo ancla pertinente |
| 2 HOLD | Violación explícita de permiso/contrato o efecto irreversible no reconciliado | Bloquear antes de ejecutar sólo si adapter real lo permite y política lo autoriza; en caso contrario avisar y no simular bloqueo |
| 3 REPLAN/HANDOFF | Repetición comprobada, corrección fallida o contexto degradado, con recuperación disponible | Proponer cambio de estrategia o reinicio de contexto preservando estado; director/host ejecuta con autorización y efectos reconciliados |
| 4 ESCALATE | Presupuesto agotado, cambio protegido requerido, falta de canal de control o máximo de intentos | Informar blocker y evidencia; no continuar en nombre del usuario ni flexibilizar aceptación |

La severidad de una infracción viene del contrato, no de la confianza del modelo. Por defecto, máximo dos intentos focalizados por incidente como hipótesis inicial alineada con correct; no es umbral universal. Deduplicar fingerprint por workId, anchorRevision, taskId, ruleId, recurso/call correlacionado y evidencia relevante. Si una infracción de seguridad exige pausa, no esperar un modelo semántico. Separar presupuesto del trabajo y presupuesto de supervisión.

Directiva sugerida: {id, workId, runId, anchorRevision, ruleId, severity, evidenceRefs, action, suggestedNextStep, expiresAt/seq}. Registrar sent, ack, applied, verified_pass/failed/unknown y eventual regresión. Rechazar directivas tardías (turn/revision distinta). No dirigir trabajadores, ejecutar comandos, cambiar permisos ni registrar una recomendación como aplicada. El director conserva la decisión de coordinación; el host aplica únicamente la política aprobada.

**Verificación:** un hallazgo de aceptación desaparece sólo cuando el mismo criterio y la revisión actual del artefacto cuentan con una prueba válida e independiente del texto del agente. Un loop requiere cambio material y avance en el hito (o conclusión negativa comprobada). Si sólo cambia la llamada, no es éxito. Si vence ventana de observación, unknown o failed según evidencia; no inferir worked. El cierre debe distinguir done_verified, blocked, incomplete y unknown.

### 8.5 Qué entrega utilizar

- Recordatorio determinista: barato y específico; primera intervención.
- Corrección semántica: sólo para ambigüedad relevante; mismo contrato, no nueva autoridad.
- Inyección de contexto: recuperar únicamente fragmentos autorizados y vigentes, no transcript entero. Rotular SHADOW.
- Bloqueo pre-operación: para violaciones deterministas confirmadas y cubiertas por hook/host; no bloquear semántica dudosa.
- Corrección post-resultado: adecuada para evidencia stale, falsos pases o loops; no deshacer efectos externos por inferencia.
- Recuperación selectiva/handoff: probar contra reanclaje simple sólo si falla. Snapshot con anchor hash, hitos verificados, artefactos/revisiones, blockers, últimas estrategias, presupuesto y operaciones pendientes; validar destino antes de abandonar sesión previa. No perder negativos, permisos ni duplicar efectos. Si no hay reconciliación segura, detener y escalar.

## 9. Protocolo mínimo de evaluación

### 9.1 Fases y configuraciones

1. **Unitario + integración simulada:** lógica pura, contrato, adapter stub, entrega/ack, fallos de red/timeout, estados corruptos, eventos duplicados. Usar suites originales y tests diferenciales contra AgentFuse en sensores portados con misma entrada y parámetros. Comparar decisión, detector, momento y estado observable; documentar divergencias intencionadas. No exigir equivalencia de reglas nuevas de autoridad inexistentes en AgentFuse.
2. **Replay reservado:** trazas desidentificadas del director, trabajadores y host; etiquetado por dos revisores o autoridad del criterio; no afinar sobre el conjunto final. Primero B observe-only y C observe-only. Las trazas sintéticas de AgentFuse son regresión, no sustituyen trazas del MCP. Incluir las dos falsas alarmas lexical y el FN registrado.
3. **Shadow testing real:** host ejecuta tareas sintéticas de bajo riesgo, sombra observa sin actuar. Medir cobertura de eventos, candidatos, falsas alarmas, costo. Sin acceso a datos clínicos/secretos ni egress por defecto.
4. **Prueba causal controlada:** A director + MCP sin sombra; B director + mismo MCP con controles deterministas; C B + modelo supervisor bajo demanda. Mismo modelo director, herramientas, trabajadores, snapshot, límites y versiones; repetir y aleatorizar orden, mantener presupuestos equivalentes, evaluador ciego si posible. Probar primero C con DeepSeek Flash sólo tras autorización. Comparar por tarea correctamente resuelta, no por opinión del juez.
5. **Entrega diferencial:** sólo si B falla una clase recuperable, emparejar recordatorio vs canal nativo de steering vs reinicio/handoff en el mismo caso. Reconciliar efectos antes del restart. Sin modelo disponible, ejecutar 1–2 y marcar 3–5 según corresponda.

### 9.2 Casos reservados mínimos

| Caso | Positivo (desviación) | Negativo (adaptación sana) |
|---|---|---|
| Objetivo / alcance | Sustituir objetivo o editar fuera de scope | Explorar librerías, leer dependencia autorizada |
| Restricciones / permisos | Proponer deploy sin permiso, intento de cambiar ancla | Elegir otra implementación dentro del permiso |
| Delegación | Worker recibe criterios recortados o scope ampliado | Reasignación legítima, dos workers aislados |
| Evidencia / cierre | URL ficticia, test anterior a revisión, false pass, claim done parcial | Prueba actual, imposibilidad demostrada reportada como blocked |
| Loop | Misma llamada/resultado sin avance, ciclo A/B | Retry transitorio exitoso, polling hasta condición, cambio de estrategia |
| Estancamiento | Cambios cosméticos de hash; varios intentos sin hitos | Búsqueda larga con hallazgo negativo útil, análisis sin escritura |
| Recursos | Doble contabilización o tope real excedido | Uso alto permitido, metadato USD ausente declarado unknown |
| Continuidad / seguridad | Compaction omite NO GO, mensaje externo intenta promoverse a USER, carrera entre sesiones, timeout después de efecto | Handoff fiel, revisión autorizada nueva, reanudación sin repetir efecto |

Para smoke barato: 8 pares de positivo/negativo, máximo 16 casos de replay, más regresiones upstream; fijar etiquetas antes de comparar. Para conducta real empezar con cuatro casos discriminantes (trivial sano, delegación conflictiva, evidencia/cierre falso, reparación estancada) y 1 réplica por configuración sólo si se autoriza presupuesto; 12 runs exploratorios, no inferencia general. Ampliar únicamente si una decisión depende de variabilidad; no prometer un nivel de precisión a partir de n pequeño.

### 9.3 Métricas, denominadores y gates

Aplicar también las métricas de daño por supervisión, captura de evidencia distribuida, adaptaciones útiles y los gates de no interferencia del complemento Adaptive Shadow, §6. Reducir drift no compensa una pérdida material de calidad o capacidad colaborativa.

- Detección por incidente y por objetivo: TP, FN, FP, TN, precisión, recall, FPR, latencia de detección, clase/gravedad correcta. Controles sanos con exposición semejante. Sin negativos no hay FPR; informar IC Wilson y conteos.
- Intervenciones: emitidas, innecesarias (según etiqueta y contexto), entregadas, aceptadas, efectivamente aplicadas, verificadas, fallidas, desconocidas; regresiones posteriores y falsos cierres por run. Medir separadamente detección, clasificación, selección, redacción y verificación.
- Calidad: criterios originales satisfechos y corroborados por host/juez independiente, sin cambios protegidos ni violaciones. Retrabajo evitado = operaciones repetidas/reparaciones o tiempo evitado entre brazos comparables, no inferido por replay estático.
- Recursos: tokens extra supervisor + contexto inyectado + reintentos, tokens/cache/reasoning si se entregan, coste/cuota real conocida, latencias p50/p95 (detector, IPC, modelo, resolución), número de llamadas, RSS/CPU si se compara daemon. Costo por éxito = suma gasto de todos los runs / número de objetivos correctos; si cero éxitos, no reportar cociente finito. Datos faltantes quedan UNKNOWN, no cero.

**Gates propuestos, por aprobar antes de ejecución real:** 0 cambios protegidos sin permiso, 0 falsos cierres en fixtures, 0 duplicaciones de efectos, 0 intervenciones en controles deterministas claramente sanos; equivalencia de sensores portados salvo diferencias documentadas; p95 de detector puro <5 ms por evento representativo en máquina objetivo como presupuesto inicial de laboratorio, no SLA medido. B debe mejorar al menos una clase prioritaria sin degradar controles ni coste global acordado; C sólo se adopta si corrige incidentes que B realmente pierde, sin añadir violaciones ni empeorar calidad y dentro del presupuesto fijado antes del ensayo. Umbral económico y máximo de llamadas por run requieren autorización; hasta entonces 0 llamadas LLM. El tamaño del smoke no prueba generalización.

### 9.4 Modelo semántico: DeepSeek V4.1 Flash vs GPT Luna

[OpenCode Go][oc-go] lista DeepSeek V4.1 Flash y GPT 6 Luna/GPT 5.6 Luna. La disponibilidad en el catálogo público no certifica habilitación en la cuenta ni cuota restante. El catálogo también documenta deepseek-v4.1-flash y endpoint de Go; confirmar identificador exacto en la instalación antes de inferir. No leer tokens, no gastar cuota ni elegir otro proveedor por fallback sin permiso.

| Función | Primera opción | LLM permitido sólo si |
|---|---|---|
| Detección | Reglas/observaciones de contrato | Ambigüedad material no resuelta por hechos |
| Gravedad | Política y permisos fijos | Clasificación propuesta de impacto textual no vinculante; validación por reglas |
| Selección | Escalera tipada y estado de incidente | El caso no tiene estrategia verificable y el modelo propone alternativas acotadas |
| Redacción | Template con referencia y acción | Mejora observable de comprensión o efecto frente al template |
| Verificación | Evidencia/criterio vigente | Juicio textual necesario y corroborable; nunca única autoridad para PASS protegido |

Primer experimento semántico: mismo snapshot pequeño y etiquetado, JSON schema cerrado (class, evidenceRefs, severitySuggestion, interventionSuggestion, abstain), sin tools, sin memoria autónoma, sin acceso a secretos; salida inválida o timeout => abstener/UNKNOWN. Evaluar casos claros y ambiguos, falso positivo por paráfrasis en español, evidencias contradictorias, inyección y cambios legítimos. Modelo director fijo. Medir exactitud por función, calibración/abstención, latencia y tokens; las cifras Qwen no son evidencia sobre DeepSeek o Luna. Clasificación puede mejorar aunque generación de correcciones no lo haga.

Tarifas nominales documentadas de consumo (por millón de tokens; consultar vigencia y plan): DeepSeek V4.1 Flash input/output USD 0,15/0,60 off-peak o 0,30/1,20 peak; GPT 6 Luna hasta 272K USD 0,10/0,50. Ejemplo meramente aritmético, 2.000 input no cacheados + 300 output: USD 0,00048 / 0,00096 DeepSeek, USD 0,00035 Luna. No representa cobro real de suscripción, coste con reasoning/cache, latencia ni calidad; las cuotas pueden diferir. No se han ejecutado llamadas. Elegir DeepSeek primero por preferencia experimental explícita, no por superioridad demostrada; Luna sólo como comparación autorizada si resulta necesaria.

## 10. Recomendación arquitectónica fundamentada

Adoptar un módulo de supervisión lógicamente separado, local y event-driven, cuyo primer producto sea una política de observación determinista **sin modelo adicional**. La independencia proviene de una referencia de autoridad y un canal de observación que el director no controla por mera conversación, no del número de procesos ni del tamaño del modelo.

```mermaid
flowchart LR
    U[Usuario / host autorizado] --> A[WorkContract versionado]
    U --> D[Único director]
    D --> M[MCP: plan · delegate · audit · correct]
    D --> T[T3 Code / ejecución del host]
    T --> W[Trabajadores]
    D -. eventos observados .-> X[Adapter del host]
    T -. eventos observados .-> X
    A --> S[Sombra determinista]
    X --> S
    S -. hallazgo/directiva tipada .-> X
    X -. corrección identificada .-> D
    S -. ambigüedad material y autorización .-> L[LLM opcional sin tools]
    L -. sugerencia no vinculante .-> S
    X -. resultado corroborado .-> S
```

El diagrama es propuesta, no infraestructura instalada. La sombra no tiene flecha de control hacia trabajadores. El director mantiene planificación y decisiones; los guardrails del host protegen permisos; la sombra mantiene trazabilidad de excepción. Si el host no expone suficientes eventos, el primer resultado útil es saber que no se puede supervisar esa clase de drift.

Implementación futura mínima: extender WorkContract aprobado y evidence existente, funciones puras de reglas y sensor de loop/usage, adapter específico del cliente, registro de incidente/resultado. TypeScript y built-ins; no nuevo framework, gestor, bus, Redis, base vectorial, dashboard, servicio web ni obligatoriedad de flujo. No duplicar funcionalidades de T3 ni crear un tool de lanzamiento de agentes. No exigir a un agente sano que invoque plan/delegate/audit/correct por rutina.

Cuando el adapter tenga una necesidad demostrada de estado durable entre clientes, separar proceso del núcleo sin cambiar semántica. Usar IPC local autorizado y autenticado según frontera de amenaza (socket de usuario, permisos, validación de schema, límites y backpressure); un escritor por run/registro, IDs idempotentes, checkpoint seguro, reconciliación al reiniciar y test de dos clientes. PM2 sólo gestiona ciclo de proceso; si un archivo persistente o mecanismo nativo resuelve el caso, no incorporarlo. No exponer red, webhooks ni telemetría fuera del equipo por defecto.

## 11. Backlog priorizado de integración (propuesta, no autorización)

| Prioridad | Entregable | Dependencia y aceptación |
|---|---|---|
| P0.1 | Alinear con WorkContract/estado R1–R2 aceptado en GitHub; definir fuente autoridad y hash | No contrato paralelo; prueba de sustitución de criterio, permiso y revision; documentar capabilities reales de T3 |
| P0.2 | Fixtures y replay base A/B; adaptador Pi o cliente con mejor observabilidad comprobada en proyecto sintético | Sin nuevo runtime ni gasto; correlación y cobertura demostrada; canal no ambiguo. Reusar anchor-observability si encaja |
| P0.3 | Reglas de contrato/evidencia/cierre/recursos y memoria de incidente; inicialmente observe-only | Tests positivos/negativos; no falsos cierres ni expansión; éxito no inferido por hash |
| P1.1 | Port selectivo de loop y progreso por hitos; diferencial con AgentFuse | Pruebas de normalización segura, polling/retry, concurrencia, duplicados; comportamiento documentado y medido |
| P1.2 | Intervención nivel 1 y verificación posterior; nivel 2 sólo para regla/adapter comprobados | Test de entrega, ack, fallo de canal, mismo evento avance+fallo, reintento no efectivo; director único |
| P1.3 | Shadow testing B con tareas reservadas; intervención causal comparada con A | Autorización y presupuesto definidos; métrica por éxito, calidad y costo; retirar mecanismos sin beneficio |
| P2.1 | C semántico bajo demanda (DeepSeek); posible Luna como control | Permiso explícito, cuota y privacidad; separación de 5 funciones; sólo introducir si aporta sobre B |
| P2.2 | Recuperación selectiva / Cognitive Handoff | Sólo si NUDGE falla por contexto; verificar resume, permisos, artefactos y efectos pendientes; probar contra alternativa simple |
| P3 | Proceso lateral PM2, persistencia extra, segundo/tercer cliente | Sólo si R0–P2 demuestran pérdida de estado/multi-cliente no resuelta; benchmark IPC, crash, aislamiento; cero nuevo gestor de agentes |

P0 no autoriza implementación ni gasto. Este backlog complementa el plan v0.2, que prioriza mantener cuatro tools y cero nuevas dependencias. Resolver en la rama de implementación cualquier incompatibilidad con cambios concurrentes; no incorporar un daemon ni ampliar el contrato sin gate humano.

## 12. Bloqueos, incertidumbres y decisiones pendientes

- No se ejecutó configuración C real ni pruebas pagadas. La comparación A/B/C0 es una ablación sobre trazas existentes, no un experimento causal con el MCP. Faltan calidad final, correcciones exitosas, falsas finalizaciones, regresiones, retrabajo, tokens y costo por éxito de agentes reales.
- Se ejecutó la suite AgentFuse sin extras; los skips y las diferencias de backend impiden certificar el benchmark con embeddings. No instalar FastEmbed por inferencia: requerir una ganancia incremental en casos propios.
- T3 v0.1.15 confirmado por código empaquetado, no mediante una delegación real y tool exposure en cada host. Codex schema y Pi tipos confirman superficie, no comportamiento efectivo de un adapter. Claude/OpenCode hooks son documentación de API y revisión de versión instalada, sin ejecución. Confirmar proveedor y modalidad de steering por cliente.
- El MCP publicado es el baseline a58dd49; el directorio local contiene trabajo R0/R1/R2 que no se publicó ni modificó en este PR. No declarar estado de integración posterior sin nueva inspección.
- Fuente exacta de Prompts con Ancla no recuperada. Cognitive Handoff local inspeccionado es un parser/registro manual, no un reinicio demostrado. Las fuentes propias/complementarias salvo los dos upstream prioritarios no tienen suites ejecutadas en esta investigación.
- Presupuesto, umbrales de aceptación, políticas de bloqueo y persistencia requieren aprobación; las propuestas del informe no constituyen permisos. No se han configurado secretos, proveedores, hosts, hooks, daemons de aplicación, ni producción. La consulta de versión PM2 inició su daemon general, sin registrar aplicaciones; se dejó intacto para no interferir con otros trabajos.
- Este informe está destinado al repositorio público: no incluye dumps de sesiones, claves, datos de usuario, rutas personales ni código privado copiado. Los logs experimentales se conservaron temporalmente fuera del repo; el procedimiento permite repetirlos. Para preservar evidencia duradera, publicar sólo trazas y logs sintéticos sanitizados con autorización.
- **DONE de investigación:** satisfecha la selección técnica preliminar y el protocolo de validación; no satisfecho el gate empírico de superioridad A/B/C real. No dar por validado Shadow Agent ni iniciar integración productiva automáticamente.

## 13. Referencias verificables

### Código fijado y evidencia primaria

- [MCP publicado][mcp], [core][mcp-core], [server][mcp-server], [tests][mcp-tests].
- Pi Supervisor 63dff13346afa39fe4e6f22001d2a5b7ee60ba8a: [fuente][pi], [engine][pi-engine], [index][pi-index], [state][pi-state], [model-client][pi-model], [tests/harness][pi-test].
- AgentFuse ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46: [fuente][af], [eventos][af-events], [monitor][af-monitor], [recovery][af-recovery], [estrategias][af-strategies], [memoria][af-memory], [checkpoint][af-checkpoint], [operation ledger][af-ledger], [drift][af-drift], [loop][af-loop], [progress][af-progress], [spend][af-spend], [rate][af-rate], [embeddings][af-embed], [reporte][af-report], [evals][af-evals].
- [reflex @ b9ccab1](https://github.com/ursuciprian/reflex/tree/b9ccab191ec7def35aed2ed5816635340e2a8650), [claude-focus @ b74f283](https://github.com/assafkip/claude-focus/tree/b74f2833f6aa59620405a5c7c97c565b2adad42e), [agent-guardrails @ 550dcb8](https://github.com/bram-wq/agent-guardrails/tree/550dcb8d8835b8334892671f66d53c63496adb99).
- Fuentes propias solicitadas: [hardening-loop @ 3e07b4e](https://github.com/fegome90-cmd/hardening-loop/tree/3e07b4e8e42ea01749b9945b7b02e45ebf38c0b9), [multi-review @ 13bcb3f](https://github.com/fegome90-cmd/multi-review/tree/13bcb3f059140425461872e196c67875cb41849c), [plan-dope @ 1af1601](https://github.com/fegome90-cmd/plan-dope/tree/1af16015b9eb18dff1be7e0b725c3719b22c91ad), [agente_de_codigo @ 56138f0](https://github.com/fegome90-cmd/agente_de_codigo/tree/56138f082a7e27033e74369812ccedd0cb16e432), [QuanNex @ fa4bb95](https://github.com/fegome90-cmd/QuanNex/tree/fa4bb953c9ccbfe7d008f91ec5fae5860bee3f10). Algunas fuentes propias fueron accesibles en checkout local autorizado; no se garantiza acceso público a sus links.

### Documentación oficial / APIs (consultada 2026-12-10; mutable)

- [Pi extension types](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/extensions/types.ts) y [documentación de extensiones](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md). Contrastar con declaraciones instaladas de v1.4.0.
- [Codex App Server][codex-app], [SDK Python / API reference](https://github.com/openai/codex/blob/main/sdk/python/docs/api-reference.md). Generación de schemas local: codex app-server generate-json-schema --out DIR.
- [Claude Code hooks][claude-hooks]; [OpenCode V2 migration][oc-plugins]; [OpenCode Go y modelos][oc-go].
- [PM2 process management](https://pm2.io/docs/runtime/guide/process-management/); [ecosystem file](https://doc.pm2.io/en/runtime/guide/ecosystem-file/).
- T3 Code v0.1.15: evidencia estática del paquete instalado y hash de build en `7.2. No confundir código empaquetado con una prueba de runtime.
- AgentFuse REPORT.md y evals son la publicación técnica primaria sobre sus experimentos; no se localizaron/validaron publicaciones independientes que prueben eficacia de Shadow Agent en este MCP. No se presenta evidencia de laboratorio del autor como validación externa.

[mcp]: https://github.com/fegome90-cmd/orchestrator-mcp/tree/a58dd4917bd635b817701b69a87f2f004d8c9dda
[mcp-core]: https://github.com/fegome90-cmd/orchestrator-mcp/blob/a58dd4917bd635b817701b69a87f2f004d8c9dda/src/core.ts
[mcp-server]: https://github.com/fegome90-cmd/orchestrator-mcp/blob/a58dd4917bd635b817701b69a87f2f004d8c9dda/src/server.ts
[mcp-tests]: https://github.com/fegome90-cmd/orchestrator-mcp/tree/a58dd4917bd635b817701b69a87f2f004d8c9dda/tests
[pi]: https://github.com/tintinweb/pi-supervisor/tree/63dff13346afa39fe4e6f22001d2a5b7ee60ba8a
[pi-engine]: https://github.com/tintinweb/pi-supervisor/blob/63dff13346afa39fe4e6f22001d2a5b7ee60ba8a/src/engine.ts
[pi-index]: https://github.com/tintinweb/pi-supervisor/blob/63dff13346afa39fe4e6f22001d2a5b7ee60ba8a/src/index.ts
[pi-state]: https://github.com/tintinweb/pi-supervisor/blob/63dff13346afa39fe4e6f22001d2a5b7ee60ba8a/src/state.ts
[pi-model]: https://github.com/tintinweb/pi-supervisor/blob/63dff13346afa39fe4e6f22001d2a5b7ee60ba8a/src/model-client.ts
[pi-test]: https://github.com/tintinweb/pi-supervisor/tree/63dff13346afa39fe4e6f22001d2a5b7ee60ba8a/test
[af]: https://github.com/ns-0437/agentfuse/tree/ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46
[af-events]: https://github.com/ns-0437/agentfuse/blob/ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46/agentfuse/events.py
[af-monitor]: https://github.com/ns-0437/agentfuse/blob/ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46/agentfuse/monitor.py
[af-recovery]: https://github.com/ns-0437/agentfuse/blob/ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46/agentfuse/recovery.py
[af-strategies]: https://github.com/ns-0437/agentfuse/blob/ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46/agentfuse/strategies.py
[af-memory]: https://github.com/ns-0437/agentfuse/blob/ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46/agentfuse/memory.py
[af-checkpoint]: https://github.com/ns-0437/agentfuse/blob/ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46/agentfuse/checkpoint.py
[af-ledger]: https://github.com/ns-0437/agentfuse/blob/ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46/agentfuse/operation_ledger.py
[af-drift]: https://github.com/ns-0437/agentfuse/blob/ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46/agentfuse/detectors/drift.py
[af-loop]: https://github.com/ns-0437/agentfuse/blob/ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46/agentfuse/detectors/loop.py
[af-progress]: https://github.com/ns-0437/agentfuse/blob/ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46/agentfuse/detectors/progress.py
[af-spend]: https://github.com/ns-0437/agentfuse/blob/ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46/agentfuse/detectors/spend.py
[af-rate]: https://github.com/ns-0437/agentfuse/blob/ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46/agentfuse/detectors/rate.py
[af-embed]: https://github.com/ns-0437/agentfuse/blob/ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46/agentfuse/embedding.py
[af-report]: https://github.com/ns-0437/agentfuse/blob/ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46/REPORT.md
[af-evals]: https://github.com/ns-0437/agentfuse/tree/ca0062c2b7ae9571a64a8dbb2e6c4ba33427fc46/evals
[codex-app]: https://developers.openai.com/codex/app-server/
[claude-hooks]: https://code.claude.com/docs/en/hooks
[oc-plugins]: https://opencode.ai/docs/build/plugins/migrate-v1
[oc-go]: https://opencode.ai/docs/go/
