<p align="right"><a href="README.md">English</a> · <strong>Español / referencia técnica</strong></p>

# Orchestrator MCP v0.2.0

Servidor local con el SDK oficial de TypeScript v2 y transporte stdio. Prepara planes y contratos de trabajo; el agente que lo usa conserva las decisiones y la ejecución.

## Inicio

```sh
npm ci
npm run build
npm test
npm start
```

Requiere Node.js 22 o superior (y Git 2.45.0 o superior para el piloto de revisión y su suite de pruebas). Para configurar un cliente MCP local con transporte `stdio`, compila primero (`npm run build`) e indica la ruta absoluta de Node como ejecutable y la ruta absoluta de `dist/src/server.js` como argumento (la salida estándar se reserva para el protocolo MCP):

```json
{
  "mcpServers": {
    "orchestrator": {
      "command": "/ruta/absoluta/a/node",
      "args": ["/ruta/absoluta/a/orchestrator-mcp/dist/src/server.js"]
    }
  }
}
```

## Herramientas MCP v0.2

El agente conserva el juicio; T3 Code u otro host conserva la ejecución y comunicación. Las cuatro herramientas generales son opcionales y no inician trabajadores.

| Herramienta | Función |
| --- | --- |
| `plan` | Valida el grafo, devuelve ondas, conflictos declarados y anclas de tarea. |
| `delegate` | Devuelve un encargo con objetivo, restricciones, alcance y criterios originales. Distingue asignado y sin asignar (`assigned \| unassigned`) y el estado del ancla. |
| `audit` | Compara informes por criterio, ancla y revisión suministrada. Conserva contradicciones y procedencia. |
| `correct` | Reevalúa los mismos informes y propone reparación puntual, comprobación de evidencia o replanteamiento según historial suministrado. |

### Contrato de trabajo

`plan` recibe `{workId, objective, tasks}`. Cada tarea incluye `id`, `goal`, `acceptance: [{id, check}]` y opcionalmente `dependsOn`, `constraints` y `scope`. El alcance omitido es desconocido; un alcance declarado tiene `{kind:"declared",namespace,read,write}` (ambas listas son obligatorias; usa rutas lógicas relativas y `[]` si no hay accesos de ese tipo). `constraints` conserva el orden de entrada y los duplicados tras la validación de entrada (cadenas sin espacios extremos), lo que afecta `contractRevision` y las anclas de tarea; en cambio `dependsOn`, `scope` y `acceptance` se normalizan (se ordenan y/o deduplican) antes de calcular el hash. Los conflictos se examinan entre tareas sin orden transitivo; las ondas sólo indican precedencia. `parallelSafety` distingue conflicto, revisión necesaria y separación declarada. Lee primero `isError` del protocolo. Cuando `isError` es `true`, el payload es un diagnóstico JSON estructurado (para `plan` con `parallelSafety: "conflict"`) o un error en texto plano envuelto por el SDK de MCP (para throws de validación Zod y de dominio). Un conflicto confirmado devuelve `isError: true` con diagnóstico JSON; `needs_review` no permite tratar las tareas como independientes. Solo `declared_disjoint` supera la comprobación de declaraciones y no autoriza ejecución. Se muestran hasta 32 pares, con conflictos confirmados primero, y `issueCount` conserva el total. No comprueba alias físicos, aislamiento de procesos ni seguridad de merge.

El host conserva el plan original, `contractRevision` y cada `taskAnchors[].anchor`. Las otras herramientas reciben `contract: {workId, objective, contractRevision, task}` y, si está disponible, `expectedTaskAnchor` obtenido del contrato original (`expectedTaskAnchor` es opcional para empaquetar en `delegate`, pero obligatorio para cotejar el ancla original). Una diferencia rechaza la llamada. Sin referencia fiable no hay garantía de correspondencia. Un hash coincidente no concede permisos.

`delegate` acepta `worker` opcional. Con `worker`, `assignmentStatus` es `assigned`; omitir `expectedTaskAnchor` todavía permite `assignmentStatus: "assigned"` con `anchorStatus: "not_provided"`, es decir, sin verificar contra el ancla original. `reportFields` (`artifacts`, `checks_run`, `results`, `blockers`) son secciones en prosa para el worker, no informes estructurados de `audit`: el host las mapea a los informes de `audit`, aporta `sourceId`, `sourceKind`, `taskAnchor`, `criterionId` y `artifactRevision`, y valida `reference`. Los workers nunca autodeclaran `host_observation`. Mantiene `doneMarker` y no selecciona modelos ni despacha.

### Evidencia y reparación

En `audit`, entrega `expectedRevisions: [{criterionId, artifactRevision}]` para las revisiones pertinentes de los criterios. Los `reports` incluyen `criterionId`, `taskAnchor`, `sourceId`, `sourceKind` (`worker_report` o `host_observation`), `status` (`pass`, `fail` o `unknown`), y opcionalmente `reference` y `artifactRevision`. El informe se vincula a una tarea concreta, incluso cuando distintas tareas reutilizan el mismo ID de criterio. La salida distingue `missing`, `stale`, `conflict`, `reported_fail`, `reported_pass` y `unknown`. Una referencia o revisión declarada no prueba existencia, ejecución ni veracidad. Una comprobación inconclusa del host que siga siendo pertinente impide dar por resuelto el criterio con un pass reportado; una observación obsoleta no lo bloquea. Sin `expectedTaskAnchor`, para la aceptación solo gobiernan `status` de nivel superior (`needs_review`) y `anchorStatus` (`not_provided`), no `assessments[].state` por criterio, aunque esos assessments muestren `reported_pass` contra el contrato suministrado. La aceptación final corresponde al host.

`correct` recibe los mismos datos que `audit` más `history` y `maxRepairs` (2 por criterio de forma predeterminada). No recibe hallazgos libres: calcula las acciones a partir del contrato y los informes originales. Para proponer una reparación exige ancla coincidente, fallo actual con observación declarada del host (con `reference` no vacía en el informe) e historial explícito. El host vincula el fallo de `current.failureKey` a `current.evidenceReference`, que debe coincidir con la referencia de una observación de fallo del host aplicable a la tarea, criterio y revisión. Precedencia de evaluación: primero se comprueba `state === "reported_fail"` junto con la existencia de un fallo vigente de `host_observation` (`applicability === "matches_supplied_revision"`, `status: "fail"`, con `reference` presente en el informe); esto ocurre ANTES de cualquier escalamiento por presupuesto (`maxRepairs`/`repairsExecuted`). Si existe un fallo vigente observado por el host (con `reference`) y el presupuesto está agotado (`maxRepairs: 0` o `repairsExecuted` ya alcanzó el límite en un historial aplicable), `correct` devuelve `replan_or_escalate` con motivo `repair_budget_exhausted`, incluso si falta o no coincide `history.current.evidenceReference` (NO la `reference` propia del informe, que ya se exigió antes). Si queda presupuesto pero `history.current.evidenceReference` falta o no coincide con la referencia de la observación vigente, propone recopilar o verificar evidencia en vez de reparar por orden de los informes. Para un primer intento, añade este campo al cuerpo de la llamada:

```json
{
  "history": [
    {
      "criterionId": "c1",
      "taskAnchor": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "repairsExecuted": 0,
      "current": {
        "failureKey": "regression",
        "strategyKey": "fix-1",
        "evidenceReference": "test.log"
      }
    }
  ]
}
```

En la llamada real, sustituye el valor de `taskAnchor` del ejemplo por el ancla original que devolvió `plan` y usa una `evidenceReference` que corresponda al informe vigente del host.

Tras ejecutar una reparación, el host aumenta `repairsExecuted` y proporciona `previous: {failureKey, strategyKey, outcome}` (`progress`, `no_progress` o `unknown`), además del fallo, estrategia y referencia actuales. El host conserva la responsabilidad de asociar semánticamente el fallo con la referencia. Tras un `outcome: "no_progress"` con la misma `strategyKey`, `correct` escala a replanteamiento: `same_failure_no_progress` si el `failureKey` no cambió, o `no_progress_same_strategy` si el `failureKey` difiere pero la estrategia se repite; ocurre aunque cambie la revisión del artefacto. Una estrategia diferente es sólo una declaración que el host debe comprobar. El presupuesto agotado impide proponer otra reparación. `recheckCriterionIds` identifica los criterios a volver a comprobar; el host amplía la comprobación si se afectan dependencias.

No hay base de datos, archivos de trabajo, llamadas a LLM, red, scheduler ni workers. El servidor no tiene acceso a los resultados reales: los informes, claves de estrategia y contador del host no están autenticados. La función es idempotente y el host aplica el presupuesto. No hay aprobación ni reparación automática.

### Migración desde v0.1

Los esquemas de entrada cambiaron. Sustituye el alcance antiguo por alcance tipado, conserva el contrato original y las anclas de `plan`, y comparte ese fragmento con `delegate`, `audit` y `correct`. En vez de `findings/attempt/maxAttempts`, `correct` recibe informes originales y el historial por criterio. En la salida, `audit` reemplaza los enums de estado `changes_required`/`evidence_missing` por `needs_review`/`reported_fail` y sustituye `findings[]` por `assessments[]`; `correct` elimina `nextAttempt` (que antes solo aparecía en `proposed`) y añade `auditStatus` y `recheckCriterionIds`. No se mantiene una segunda API interna. Las skills y clientes que consumían v0.1 deben adaptarse antes de registrar v0.2 de forma permanente. Todavía no se ha medido su impacto de utilidad y consumo en coordinación real sobre el MCP completo.

## Piloto opcional: Simplifier de solo lectura

El mismo binario stdio conserva sus cuatro herramientas generales por defecto. Para habilitar dos herramientas adicionales de revisión (`review_prepare` y `review_finalize`), inicia el proceso con `ORCHESTRATOR_REVIEW_REPO` apuntando a la raíz absoluta de un checkout local de confianza (un proceso de servidor por checkout; no se aceptan rutas de repositorio por petición). Una ruta inválida o que no coincida con `--show-toplevel` produce `ERROR / REPO_INVALIDO` al preparar; en `review_finalize`, la validación del repositorio se ejecuta tras comprobar `manifest`/`binding`, `observation`/`receipt`, cobertura y `scopeStatus` (por ejemplo, `observation` o `receipt` en `null` devuelve `INCOMPLETO` antes de verificar la ruta). Habilítalo sólo para clientes autorizados a ver el contenido de los commits: el diff incluye líneas originales, sin censura.

En este flujo, el **Simplifier** es un revisor externo de solo lectura aportado, ejecutado y aislado en sandbox por el anfitrión (el servidor MCP nunca despacha modelos ni impone aislamiento en disco).

1. **`review_prepare`** recibe `workId`, `baseSha`, `headSha`, `objective`, `invariants` (al menos una), `rules` y `testRefs`. Usa commits SHA-1 locales completos de 40 hex en minúscula, con `baseSha` ancestro de `headSha`. `LISTO` devuelve `manifest`, `diff` y `binding` para conservar sin cambios (con `role: "simplifier"` y `roleVersion: 1` fijos). `SIN_DIFF`, `FUERA_DE_ALCANCE` o `ERROR` no inician revisión.
2. Solo cuando `review_prepare` devuelve `LISTO`, el anfitrión registra un ID de ejecución corto (`expectedRunId`), entrega `diff`, contexto, rutas y ancla a un único Simplifier en un entorno de solo lectura impuesto por el anfitrión, y comprueba la terminación satisfactoria de esa misma ejecución, cobertura completa de `changedPaths` y que cada propuesta se apoye en una línea añadida (`HEAD`) o eliminada (`BASE`) del diff retenido. No basta un mensaje final. La referencia de terminación es opaca. Para `artifactRevision`, reutiliza el digest `review_manifest_sha256:...` incluido en `binding.contract.task.constraints` (o calcula el SHA-256 UTF-8 de `JSON.stringify(manifest)` sin escapar caracteres no ASCII y conservando el orden devuelto de claves, nunca `diffSha256`).
3. **`review_finalize`** recibe `manifest`, `binding`, `expectedRunId`, `observation` (o `null` explícito) y `receipt` (o `null` explícito). El servidor verifica consistencia de `manifest` y `binding`, cobertura exacta de `changedPaths` y coincidencia textual exacta en el blob del commit `(path, side, line)`; el anfitrión acredita la terminación real y la pertenencia a líneas cambiadas del diff mediante `scopeStatus`. Comprueba siempre `isError` del protocolo MCP antes de parsear `content[0].text` como JSON de dominio, ya que una entrada inválida por esquema Zod devuelve `isError: true` con texto plano no-JSON y sin campo `status`. En respuestas JSON válidas, lee `status` desde `content[0].text`: `INCOMPLETO` indica evidencia insuficiente o cita no coincidente, `OBSOLETO` discrepancia de paquete o ejecución, `FUERA_DE_ALCANCE` blobs fuera de límites (UTF-8 inválido o > 1 MiB), `CON_PROPUESTAS` / `SIN_PROPUESTAS` reflejan sólo el recibo y la observación aportados (no prueban equivalencia, no autentican al anfitrión y no autorizan cambios ni merge), y sólo `status === "ERROR"` (incluido `REPO_INVALIDO` u `OBJETO_NO_DISPONIBLE` si un commit o blob preparado deja de estar disponible) marca `isError: true`.

Límites clave (consulta `tools/list` y los esquemas Zod para restricciones exactas de campos y listas): requiere Git >= 2.45.0 con `--no-lazy-fetch` y `--no-replace-objects`, objetos locales disponibles, hasta 16 rutas relativas exactas en Git sin caracteres de control ni patrones glob, y cada texto de preparación hasta 2000 caracteres. Sólo archivos regulares UTF-8 sin NUL y sin atributos locales en `.git/info/attributes`; al generar el diff se fijan `core.bigFileThreshold=512m`, `core.quotePath=true` y `diff.suppressBlankEmpty=false`, aunque eventuales overrides locales `diff.<driver>.*` en `.git/config` sobre drivers personalizados commiteados en `.gitattributes` no se anulan. Las invocaciones de `git` usan un búfer máximo de 1 MiB y timeout de 15 s (los desbordes se rechazan con `FUERA_DE_ALCANCE / LIMITE_EXCEDIDO`, nunca se truncan). No se recuperan objetos por red ni se conserva estado entre solicitudes. El flujo extremo a extremo quedó verificado con un proceso externo de Codex CLI en sandbox `read-only`; ejecutar un Simplifier con escritura bloqueada dentro de T3 Code sigue sin verificarse.

## Verificación opcional de alcance Git (`scope_verify`)

Con `ORCHESTRATOR_SCOPE_REPO` apuntando a la raíz absoluta de un checkout Git local de confianza (ortogonal a `ORCHESTRATOR_REVIEW_REPO`; un proceso por checkout, sin rutas de repositorio por petición), el servidor registra `scope_verify`.

- Compara metadatos de diff Git commiteados entre `baseSha` y `headSha` (`--no-renames`, `baseSha` ancestro de `headSha`; `baseSha === headSha` devuelve `PASS` solo con alcance declarado, mientras que `scope.kind === "unknown"` siempre devuelve `UNKNOWN_SCOPE` con `allowedWrite: []`).
- Evalúa `task.scope.write` por prefijos unidireccionales (`p === allowed || p.startsWith(allowed + "/")`) sin exclusiones mágicas (no ignora `odd/tasks/`).
- Requiere Git >= 2.45.0 (`--no-lazy-fetch`) y falla cerrado ante symlinks, submódulos, typechanges, rutas no-UTF-8, `.git/info/attributes` no vacío, > 256 rutas, rutas > 2000 bytes UTF-8 o resultados MCP `CallToolResult` > 1 MiB. **No** lee blobs, no inspecciona cambios sin commitear ni acceso `read`, no prueba aislamiento físico y no autoriza merges.
- Sólo `status === "ERROR"` (`REPO_INVALIDO`, `ANCHOR_MISMATCH`, `CRITERION_UNKNOWN`, `CONTRATO_INCONSISTENTE`, `GIT_ERROR`) y errores de esquema Zod marcan `isError: true`. `PASS`, `DRIFT`, `UNKNOWN_SCOPE` y `FUERA_DE_ALCANCE` devuelven `isError: false`.
- Con `criterionId` opcional emite una `host_observation` lista para `audit`/`correct` (por defecto `sourceId: "host-scope-verify"` y `artifactRevision: "scope:<baseSha>..<headSha>"`).

## Calidad y CI

- `npm run lint`: comprueba lint sin modificar archivos.
- `npm run format`: aplica formato a `src`, `tests` y `examples/tdd`.
- `npm run typecheck`: comprueba tipos sin emitir archivos.
- `npm run check`: comprueba lint, formato, orden de imports y tipos.
- `npm test`: compila (`npm run build`) y ejecuta la suite en `dist/tests/*.test.js` junto con `tests/pre-commit.test.mjs` y `tests/tdd-helper.test.mjs`.
- `npm run test:browser`: ejecuta la regresión UI en Chromium headless sobre Playwright (`examples/t3/r1-picker.html`). Consulta también [examples/t3/README.md](examples/t3/README.md).

Usamos Biome 2.6.10, con configuración adaptada del addon de Better-T-Stack 3.49.4. No se incorporaron el servidor web, los servicios ni los hooks de la plantilla.

GitHub Actions ejecuta en Node.js 22 el job `check` (`npm ci`, `npm run check` y `npm test`) para PRs y pushes a `main`, y en PRs el job `chromium` (Playwright + `npm run test:browser`). El job `check` es el contexto requerido en la protección de `main`; no lo renombres. La protección se gestiona en GitHub ([reglas de ramas protegidas](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)), no en el workflow. CI no instala hooks ni despliega.

Para trabajar con perfiles de evidencia TDD (`minimal` y `strict_tdd`) desde el host sobre `plan`, `delegate`, `audit` y `correct` sin modificar el servidor MCP, consulta [docs/tdd-evidence-profile.md](docs/tdd-evidence-profile.md) y [examples/tdd/tdd-evidence.mjs](examples/tdd/tdd-evidence.mjs), un helper sin dependencias npm (requiere Node.js 22+ y `git` en `PATH`).

### Pre-commit opcional (Lefthook 2.2.2)

Desde la raíz del worktree, ejecuta `npm ci` y, para probar sin instalar un hook, `node scripts/check-staged.mjs`. Biome comprueba lint, formato e imports de los `.ts` añadidos o modificados bajo `src/` y `tests/`, además de `examples/tdd/*.mjs` y `tests/tdd-helper.test.mjs`. Usa los blobs del índice en una copia temporal privada y la configuración local de `biome.json`; no modifica archivos del worktree ni el índice, no hace stash ni descarga herramientas. No comprueba tipos ni sustituye a CI. Si falla, revisa las rutas indicadas y usa `npm run check` para ver el diagnóstico de Biome sobre tu copia de trabajo. Si hay staging parcial, recuerda que la copia de trabajo puede diferir del índice.

Si quieres activar el hook, descarga el binario de tu plataforma de la [release de Lefthook v2.2.2](https://github.com/evilmartians/lefthook/releases/tag/v2.2.2) y `lefthook_checksums.txt` de la misma release. Antes de ejecutar el binario, verifica su SHA-256 contra la entrada exacta del archivo (por ejemplo, `shasum -a 256 lefthook_2.2.2_MacOS_arm64` en macOS ARM64). Coloca el binario verificado como `lefthook` (o `lefthook.exe`) en un directorio de tu `PATH`. No hay dependencia npm de Lefthook ni `postinstall`. `min_version` solo fija el mínimo; el lanzador del hook exige exactamente `2.2.2`.

**La instalación es compartida por defecto entre el clon y sus linked worktrees.** Acuerda el cambio con quienes los usan: también necesitarán Node, el lanzador de esta rama, y Biome instalado en cada worktree donde se comprueben cambios TS. Si otro worktree aún no tiene el lanzador, o ya usas hooks, `core.hooksPath`, una configuración local de Lefthook o las variables `LEFTHOOK_BIN` / `LEFTHOOK_CONFIG`, conserva ese setup y ejecuta el script manualmente. No uses `--force` ni `--reset-hooks-path`.

Solo con un clon sin esa configuración previa y de acuerdo con los demás usuarios, ejecuta desde la raíz del worktree:

```sh
(
  set -eu
  test -f lefthook.yml && test -f scripts/check-staged.mjs || exit 1
  test "$(lefthook version)" = 2.2.2
  test -z "${LEFTHOOK_BIN:-}${LEFTHOOK_CONFIG:-}"
  if git config --get core.hooksPath >/dev/null; then
    echo 'Se conserva core.hooksPath; no se instalará Lefthook.' >&2
    exit 1
  fi
  hook=$(git rev-parse --git-path hooks/pre-commit)
  checksum=$(git rev-parse --git-path info/lefthook.checksum)
  for path in "$hook" "$hook.old" "$checksum" .github/hooks/lefthook.json; do
    if [ -e "$path" ] || [ -L "$path" ]; then
      echo 'Ya hay archivos de hooks; no se instalará Lefthook.' >&2
      exit 1
    fi
  done
  for name in lefthook .lefthook .config/lefthook \
      lefthook-local .lefthook-local .config/lefthook-local; do
    for ext in yml yaml json jsonc toml; do
      path=$name.$ext
      if [ "$path" != lefthook.yml ] && { [ -e "$path" ] || [ -L "$path" ]; }; then
        echo 'Ya hay otra configuración de Lefthook; no se instalará.' >&2
        exit 1
      fi
    done
  done
  lefthook validate
  lefthook install pre-commit
)
```

## Colaboración con PRs y worktrees

Asigna a cada agente una tarea, una rama y un worktree propios. Antes de ejecutar tareas en paralelo, acuerda qué archivos puede cambiar cada agente. Crea cada worktree desde la última base publicada, sin cambiar de rama en el clon principal:

```sh
git fetch origin main
git worktree add -b agent/tarea-123 .worktrees/tarea-123 origin/main
cd .worktrees/tarea-123
npm ci
npm run check
npm test
```

Después de revisar y guardar los cambios, sube esa rama y abre un PR contra `main`. Si no tienes permiso de escritura, usa un fork. Usa la plantilla de PR para indicar alcance, riesgos y pruebas ejecutadas; no incluyas credenciales, datos privados, transcripciones de agentes ni notas locales. Tras fusionar el PR, desde el clon principal retira el worktree con `git worktree remove .worktrees/tarea-123`.

Dependabot propone actualizaciones semanales de npm y GitHub Actions. Agrupa las actualizaciones minor y patch por ecosistema; las major quedan fuera de esos grupos. Estos PRs siguen las mismas reglas de revisión y del job `check`, sin auto-merge configurado por el repositorio.

## Licencia y referencias

[MIT](LICENSE). La configuración de Biome adaptada de Better-T-Stack conserva su [aviso de licencia](THIRD_PARTY_NOTICES.md).

- [SDK TypeScript de MCP](https://github.com/modelcontextprotocol/typescript-sdk)
- [Documentación de MCP TypeScript v2](https://ts.sdk.modelcontextprotocol.io/v2/)
