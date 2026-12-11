# Orchestrator MCP v0.2.0

Servidor local con el SDK oficial de TypeScript v2 y transporte stdio. Prepara planes y contratos de trabajo; el agente que lo usa conserva las decisiones y la ejecución.

## Inicio

```sh
npm ci
npm test
npm start
```

Requiere Node.js 22 o superior. Para configurar un cliente MCP local, indica la ruta absoluta de Node como ejecutable y la ruta absoluta de `dist/src/server.js` como argumento, después de compilar. La salida estándar se reserva para el protocolo MCP.

## Calidad y CI

- `npm run lint`: comprueba lint sin modificar archivos.
- `npm run format`: aplica formato a `src` y `tests`.
- `npm run typecheck`: comprueba tipos sin emitir archivos.
- `npm run check`: comprueba lint, formato, orden de imports y tipos.

Usamos Biome 2.6.10, con configuración adaptada del addon de Better-T-Stack 3.49.4. No se incorporaron el servidor web, los servicios ni los hooks de la plantilla.

GitHub Actions ejecuta `npm ci`, `npm run check` y `npm test` en Node.js 22 para PRs y pushes a `main`. El job `check` es el contexto requerido en la protección de `main`; no lo renombres. La protección se gestiona en GitHub ([reglas de ramas protegidas](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)), no en el workflow. CI no instala hooks ni despliega.

### Pre-commit opcional (Lefthook 2.2.2)

Desde la raíz del worktree, ejecuta `npm ci` y, para probar sin instalar un hook, `node scripts/check-staged.mjs`. Biome comprueba lint, formato e imports de los `.ts` añadidos o modificados bajo `src/` y `tests/`. Usa los blobs del índice en una copia temporal privada y la configuración local de `biome.json`; no modifica archivos del worktree ni el índice, no hace stash ni descarga herramientas. No comprueba tipos ni sustituye a CI. Si falla, revisa las rutas indicadas y usa `npm run check` para ver el diagnóstico de Biome sobre tu copia de trabajo. Si hay staging parcial, recuerda que la copia de trabajo puede diferir del índice.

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
git worktree add -b agent/tarea-123 ../orchestrator-mcp-tarea-123 origin/main
cd ../orchestrator-mcp-tarea-123
npm ci
npm run check
npm test
```

Después de revisar y guardar los cambios, sube esa rama y abre un PR contra `main`. Si no tienes permiso de escritura, usa un fork. Usa la plantilla de PR para indicar alcance, riesgos y pruebas ejecutadas; no incluyas credenciales, datos privados, transcripciones de agentes ni notas locales. Tras fusionar el PR, desde el clon principal retira el worktree con `git worktree remove ../orchestrator-mcp-tarea-123`.

Dependabot propone actualizaciones semanales de npm y GitHub Actions. Agrupa las actualizaciones minor y patch por ecosistema; las major quedan fuera de esos grupos. Estos PRs siguen las mismas reglas de revisión y del job `check`, sin auto-merge configurado por el repositorio.

## Herramientas MCP v0.2

El agente conserva el juicio; T3 Code u otro host conserva la ejecución y comunicación. Las cuatro herramientas son opcionales y no inician trabajadores.

| Herramienta | Función |
| --- | --- |
| `plan` | Valida el grafo, devuelve ondas, conflictos declarados y anclas de tarea. |
| `delegate` | Devuelve un encargo con objetivo, restricciones, alcance y criterios originales. Distingue asignación y borrador. |
| `audit` | Compara informes por criterio, ancla y revisión suministrada. Conserva contradicciones y procedencia. |
| `correct` | Reevalúa los mismos informes y propone reparación puntual, comprobación de evidencia o replanteamiento según historial suministrado. |

### Contrato de trabajo

`plan` recibe `{workId, objective, tasks}`. Cada tarea incluye `id`, `goal`, `acceptance: [{id, check}]` y opcionalmente `dependsOn`, `constraints` y `scope`. El alcance omitido es desconocido; un alcance declarado tiene `{kind:"declared",namespace,read,write}` (ambas listas son obligatorias; usa rutas lógicas relativas y [] si no hay accesos de ese tipo). Los conflictos se examinan entre tareas sin orden transitivo; las ondas sólo indican precedencia. `parallelSafety` distingue conflicto, revisión necesaria y separación declarada. Lee primero isError del protocolo. Un conflicto confirmado devuelve isError: true con diagnóstico JSON; needs_review no permite tratar las tareas como independientes. Solo declared_disjoint supera la comprobación de declaraciones y no autoriza ejecución. Se muestran hasta 32 pares, con conflictos confirmados primero, y issueCount conserva el total. No comprueba alias físicos, aislamiento de procesos ni seguridad de merge.

El host conserva el plan original, `contractRevision` y cada `taskAnchors[].anchor`. Las otras herramientas reciben `contract: {workId, objective, contractRevision, task}` y, si está disponible, `expectedTaskAnchor` obtenido del contrato original. Una diferencia rechaza la llamada. Sin referencia fiable no hay garantía de correspondencia. Un hash coincidente no concede permisos.

`delegate` acepta `worker` opcional; mantiene `doneMarker` y `reportFields`. No selecciona modelos ni despacha.

### Evidencia y reparación

En `audit`, entrega `expectedRevisions: [{criterionId, artifactRevision}]` para las revisiones pertinentes de los criterios. Los `reports` incluyen `criterionId`, `taskAnchor`, `sourceId`, `sourceKind` (worker_report o host_observation), `status` (pass, fail o unknown), y opcionalmente `reference` y `artifactRevision`. El informe se vincula a una tarea concreta, incluso cuando distintas tareas reutilizan el mismo ID de criterio. La salida distingue missing, stale, conflict, reported_fail, reported_pass y unknown. Una referencia o revisión declarada no prueba existencia, ejecución ni veracidad. Una comprobación inconclusa del host que siga siendo pertinente impide dar por resuelto el criterio con un pass reportado; una observación obsoleta no lo bloquea. La aceptación final corresponde al host.

`correct` recibe los mismos datos que `audit` más `history` y `maxRepairs` (2 por criterio de forma predeterminada). No recibe hallazgos libres: calcula las acciones a partir del contrato y los informes originales. Para proponer una reparación exige ancla coincidente, fallo actual con observación declarada del host e historial explícito. El host vincula el fallo de `current.failureKey` a `current.evidenceReference`, que debe coincidir con la referencia de una observación de fallo del host aplicable a la tarea, criterio y revisión. Si hay un fallo vigente observado por el host y el presupuesto está agotado (`maxRepairs: 0` o `repairsExecuted` ya alcanzó el límite en un historial aplicable), `correct` devuelve `replan_or_escalate` con motivo `repair_budget_exhausted`, incluso si falta la referencia o no coincide. Si queda presupuesto pero la selección falta o no coincide, propone recopilar o verificar evidencia en vez de reparar por orden de los informes. Para un primer intento, añade este campo al cuerpo de la llamada:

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

Tras ejecutar una reparación, el host aumenta `repairsExecuted` y proporciona `previous: {failureKey, strategyKey, outcome}` (progress, no_progress o unknown), además del fallo, estrategia y referencia actuales. El host conserva la responsabilidad de asociar semánticamente el fallo con la referencia. Un fallo repetido sin progreso y con la misma estrategia requiere replanteamiento, aunque cambie la revisión del artefacto. Una estrategia diferente es sólo una declaración que el host debe comprobar. El presupuesto agotado impide proponer otra reparación. `recheckCriterionIds` identifica los criterios a volver a comprobar; el host amplía la comprobación si se afectan dependencias.

No hay base de datos, archivos de trabajo, llamadas a LLM, red, scheduler ni workers. El servidor no tiene acceso a los resultados reales: los informes, claves de estrategia y contador del host no están autenticados. La función es idempotente y el host aplica el presupuesto. No hay aprobación ni reparación automática.

### Adaptive Shadow (experimental, Observe)

Por defecto está **desactivada**. Para observar un trabajo, el host puede iniciar
el MCP con la variable de entorno `ORCHESTRATOR_SHADOW_PLAN_JSON`, que contiene
el JSON de un plan aceptado por el usuario/host con el mismo esquema de `plan`.
Ejemplo sintético, desde la raíz del repo compilado:

```sh
ORCHESTRATOR_SHADOW_PLAN_JSON='{"workId":"demo","objective":"Corregir el defecto","tasks":[{"id":"t1","goal":"Reparar","acceptance":[{"id":"c1","check":"Prueba de regresión aprobada"}]}]}' npm start
```

En un cliente stdio, configura esa variable en el entorno del servidor MCP.
El servidor conserva una copia de referencia independiente de las llamadas del
modelo y reutiliza las anclas canónicas de v0.2. No actualiza esa referencia
cuando recibe una llamada a `plan`. El host puede cambiarla reiniciando el
servidor con un plan expresamente autorizado. No incluyas secretos ni datos
sensibles en el plan o identificadores.

Las cuatro herramientas y sus respuestas permanecen iguales. Los diagnósticos
JSON de `adaptive_shadow` salen exclusivamente por stderr: `ready` (referencia
cargada), `objective_text_differs` (comparación textual, no juicio semántico),
`task_anchor_differs` o `task_not_in_reference` (discrepancia con la revisión
de referencia), `revision_unbound` (cobertura desconocida, no infracción).
Una replanificación con objetivo intacto no se clasifica automáticamente como
drift ni exige aprobación de la sombra; su autorización sigue siendo externa.
Se emite como máximo un aviso por tarea de referencia y uno por cada categoría
global en el proceso, sin retransmitir texto del objetivo, restricciones o
informes. Una configuración inválida o excesiva (>64 KiB) emite
`config_invalid` y desactiva la observación sin impedir trabajar.

Esta primera capacidad sólo observa llamadas MCP que llegan a producir una
respuesta de lógica de negocio, para el `workId` configurado. No ve tools
externos, decisiones internas, trabajadores ni operaciones directas del host;
no autentica autorización, no declara evidencia verificada y no bloquea,
corrige, reinicia ni envía mensajes al agente. El canal stderr es best-effort:
el host debe consumirlo y puede perder mensajes por backpressure o fallo de
transporte; la ausencia de avisos no certifica cobertura. No es un ledger de
auditoría, ni una frontera de seguridad contra procesos con el mismo acceso
local. Una revisión distinta queda sin comparación de ancla de tarea. No hay
servicios, archivos de estado, modelos adicionales ni nuevos tools. Desactivar
la variable y reiniciar restaura el funcionamiento sin observador.

Criterio Anti-Harness: preservar exploración, discrepancia, elección de
trabajadores y replanificación legítima. Cualquier futura intervención
consultiva o bloqueo autorizado requiere evidencia de utilidad, capacidad real
del host y pruebas de no interferencia; no es una capacidad implementada aquí.

### Migración desde v0.1

Los esquemas de entrada cambiaron. Sustituye el alcance antiguo por alcance tipado, conserva el contrato original y las anclas de `plan`, y comparte ese fragmento con `delegate`, `audit` y `correct`. En vez de `findings/attempt/maxAttempts`, `correct` recibe informes originales y el historial por criterio. No se mantiene una segunda API interna. Las skills y clientes que consumían v0.1 deben adaptarse antes de registrar v0.2 de forma permanente. La evaluación de utilidad y de consumo en coordinación real se realizará sobre el MCP completo.

## Licencia y referencias

[MIT](LICENSE). La configuración de Biome adaptada de Better-T-Stack conserva su [aviso de licencia](THIRD_PARTY_NOTICES.md).

- [SDK TypeScript de MCP](https://github.com/modelcontextprotocol/typescript-sdk)
- [Documentación de MCP TypeScript v2](https://ts.sdk.modelcontextprotocol.io/v2/)
