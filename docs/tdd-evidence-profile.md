# Perfil de evidencia TDD sobre `orchestrator-mcp`

Este perfil no modifica ningún archivo bajo `src/` ([src/core.ts](../src/core.ts), [src/server.ts](../src/server.ts), [src/review.ts](../src/review.ts)) respecto de `main`: en su modo por defecto de cuatro herramientas (sin `ORCHESTRATOR_REVIEW_REPO`), el servidor MCP (*Model Context Protocol*) v0.2.0 permanece sin estado, de solo lectura (`readOnlyHint: true`, ver [src/server.ts](../src/server.ts)) y sin ejecución de Git ni binarios externos. El contrato de las cuatro herramientas está documentado en [README.es.md#herramientas-mcp-v02](../README.es.md#herramientas-mcp-v02); la disciplina TDD se expresa desde el host usando `plan`, `delegate`, `audit`, `correct` y el helper [examples/tdd/tdd-evidence.mjs](../examples/tdd/tdd-evidence.mjs).

El helper no tiene dependencias npm (`sin dependencias npm`, *no npm dependencies*): no requiere instalar paquetes para ejecutarse. Requiere **Node.js 22+** y, para `red-revision` y `candidate-revision`, **`git` en `PATH`**. No ejecuta tests ni modifica el índice o el árbol de trabajo de Git.

## Glosario mínimo y roles

| Término | Qué significa en este perfil |
| --- | --- |
| `host` | Cliente MCP que orquesta el trabajo (por ejemplo, T3 Code u otro host). Conserva el contrato original, las anclas y las revisiones; elige trabajadores; ejecuta o despacha tareas; inspecciona la evidencia real; decide la aceptación, mapea estados de UI y vincula CI. El servidor no actúa por él. |
| `plan` | Herramienta MCP que valida el grafo de tareas y devuelve ondas de precedencia, conflictos declarados, `contractRevision` y `taskAnchors`. No agenda ni ejecuta trabajo. |
| `delegate` | Herramienta MCP que empaqueta un encargo acotado desde el contrato conservado; `expectedTaskAnchor` es opcional para empaquetar (sin él `anchorStatus` es `not_provided` y con `worker` devuelve `assigned` sin verificación de ancla) y obligatorio para cotejar el ancla original. No selecciona modelos ni despacha trabajadores. |
| `audit` | Herramienta MCP que concilia informes por criterio, ancla de tarea y revisión esperada. Conserva evidencia obsoleta, contradictoria o inconclusa; no verifica la verdad por sí misma. |
| `correct` | Herramienta MCP que, con los mismos informes e historial del host, propone recopilar/verificar evidencia, reparar y recomprobar, o replantear/escalar. No ejecuta reparaciones. |
| `taskAnchor` | Ancla SHA-256 devuelta por `plan` en `taskAnchors[].anchor`. Vincula el contenido del contrato (incluida la tarea normalizada); no es un token de autorización. |
| `anchorStatus` | Resultado de comparar `expectedTaskAnchor` con el ancla calculada: `matched_supplied_anchor` si se suministró y coincide; `not_provided` si se omitió. Una discrepancia es un error de entrada. |
| `expectedRevisions` | Lista `[{criterionId, artifactRevision}]` (como máximo una entrada por criterio) que indica la revisión vigente contra la cual el host espera cada criterio. Sin coincidencia, la evidencia no cuenta como actual. |
| `artifactRevision` | Identificador opaco de la revisión del artefacto probado (texto de hasta 256 caracteres). En este perfil usa `red:<...>` para `tdd_red` y `candidate:<...>` para las fases de candidato. |
| `sourceKind` | Procedencia declarada del informe: `worker_report` u `host_observation`. Solo una observación del host puede aportar un fallo elegible para reparación; una observación `unknown` del host bloquea `reported_pass` mientras siga siendo pertinente. |
| `sourceId` | Identificador de la fuente que declara el informe (por ejemplo, `host`, `worker-1` o `verifier-1`). El host debe asignar un `sourceId` distinto al verificador independiente. |
| `reference` | Texto no vacío que referencia la evidencia (por ejemplo, ruta de un log, comando o nota guardada). Es obligatorio para que un `pass` vigente sostenga `reported_pass` y para que un fallo observado por el host sea elegible para reparación. |
| `assessments[].state` | Estado calculado por `audit` para cada criterio: `missing`, `stale`, `conflict`, `reported_fail`, `reported_pass` o `unknown`. Se detallan abajo. |

Estados de `assessments[].state`:

- `missing`: no hay informes para el criterio.
- `stale`: hay informes, pero todos son obsoletos (`task_anchor_mismatch` o `artifact_revision_mismatch`).
- `conflict`: existe evidencia pertinente (no obsoleta) con `pass` y `fail` sobre la misma `artifactRevision` definida.
- `reported_fail`: hay un `fail` vigente que coincide con la revisión esperada.
- `reported_pass`: hay un `pass` vigente con `reference`, sin `fail` pertinente ni `unknown` pertinente de `host_observation`.
- `unknown`: cualquier otro caso inconcluso: por ejemplo, un `unknown` pertinente del host, un `pass` vigente sin `reference` o un `fail` pertinente sin revisión esperada definida.

## Alcance, no-objetivos y alternativas descartadas

- **Servidor sin estado y de solo lectura (modo por defecto):** en el modo por defecto de cuatro herramientas —sin `ORCHESTRATOR_REVIEW_REPO`—, el servidor MCP no ejecuta Git ni binarios externos, no escribe archivos y no inspecciona el repositorio. Mantener esa frontera conserva las anotaciones `readOnlyHint: true`, hace deterministas y testeables las cuatro herramientas y evita introducir efectos laterales o dependencias de plataforma en el protocolo. Por eso el cálculo de revisiones y la ejecución de tests viven en el host y en el helper.
- **Markdown de tareas no parseado:** el perfil no lee ni interpreta `odd/tasks/*.md`. Declarar el perfil (`minimal` o `strict_tdd`) dentro de `tasks[].acceptance` evita acoplar la herramienta a encabezados en prosa, impide que una nota escrita por un agente adquiera autoridad implícita y deja el contrato de aceptación explícito en `plan`.
- **`projectHostState` no se implementa en el helper:** la proyección a estados de UI y la aceptación final pertenecen al host. El helper no exporta `projectHostState` ni ofrece un subcomando `project`. Un mapeo "no autoritativo" dentro del helper duplicaría lógica de UI, podría confundirse con una aprobación y acoplaría el helper a nombres de estados que el host debe decidir según su política de procedencia, su CI y su revisión candidata vigente.

## 1. Dos perfiles de criterios en `plan`

En lugar de parsear encabezados en `odd/tasks/*.md`, el host declara el rigor requerido dentro de `tasks[].acceptance` al llamar a `plan`:

| Perfil | Cuándo usarlo | Criterios (`acceptance[].id`) |
| --- | --- | --- |
| `minimal` | Cambios mecánicos acotados (p. ej. configuración, textos o 1 archivo sin bifurcación lógica nueva). | `check`, `green` |
| `strict_tdd` | Lógica nueva, contratos MCP, reglas de negocio o tareas clasificadas como alto riesgo por el host/usuario. | `tdd_red`, `tdd_green`, `tdd_triangulate`, `tdd_verify` |

Evidencia concreta exigida por criterio (el `reference` del informe debe apuntar al artefacto guardado correspondiente):

- `check` (`minimal`): log de `npm run check` sin errores ni advertencias sobre la revisión candidata.
- `green` (`minimal`): log de la ejecución de los tests enfocados del comportamiento cambiado, observado en verde sobre la revisión candidata.
- `tdd_red`: log guardado de la ejecución fallida del test sobre el árbol base (`<baseRef>^{tree}`) con los bytes del test capturados por `red-revision` **antes** de escribir código de producción. El informe que acredita el criterio usa `status: "pass"` con `artifactRevision` igual a `red:<baseTree12>:<testsDigest16>` y `reference` apuntando al log de fallo (el fallo observado queda demostrado por ese log).
- `tdd_green`: implementación mínima de producción y log guardado de la ejecución en verde del test sobre la revisión candidata; informe `status: "pass"` con `artifactRevision` igual a `candidate:...` y `reference` al log verde.
- `tdd_triangulate`: evidencia guardada de al menos dos casos (camino feliz + caso borde) sobre la revisión candidata, o justificación explícita de escenario único. La justificación debe ser un log o nota guardada (por ejemplo, `logs/triangulate-single.md`) referenciada en `reference` que explique por qué no existe una segunda rama o caso borde, incluya el análisis que lo respalda y confirme que la refactorización mantuvo los tests en verde (con comando y resultado). El informe usa `status: "pass"` y `artifactRevision` igual a `candidate:...`.
- `tdd_verify`: observación independiente del host sobre la revisión candidata final: `sourceKind: "host_observation"`, `sourceId` distinto (por ejemplo, `verifier-1`), `status` (`pass`, `fail` o `unknown`), `reference` al log del spot-check o de las pruebas nuevas (*probes*) y `artifactRevision` igual a la revisión candidata verificada.

Generar criterios vía CLI:

```sh
node examples/tdd/tdd-evidence.mjs criteria --profile strict_tdd
```

## 2. Identidad de revisión en `audit` (`red:` vs. `candidate:`)

Los resúmenes de contenido (`testsDigest` y `filteredDigest`) usan SHA-256 sobre manifiestos deterministas; `baseTree` es el ID del objeto árbol de Git (`<baseRef>^{tree}`). Las revisiones compactas usan prefijos hexadecimales en minúsculas: `baseTree` 12 hex, `testsDigest` 16 hex y `filteredDigest` 24 hex. Todos los identificadores compactos entran holgados en el esquema de revisión de 256 caracteres, y el JSON de salida devuelve los digests completos (`baseTree`, `testsDigest`, `filteredDigest`) para auditoría.

### Fase RED: `red:<baseTree12>:<testsDigest16>`

Enlaza el árbol de `<baseRef>` (`<baseRef>^{tree}`) y los bytes ordenados de los archivos de test en el árbol de trabajo vivo:

- El manifiesto ordena las rutas normalizadas suministradas (tras validar su ruta canónica dentro de la raíz) y concatena `<ruta>\0<sha256-bytes-del-archivo>\n`; `testsDigest` es el SHA-256 de ese manifiesto.
- Lee los bytes vivos del working tree, por lo que admite tests nuevos sin trackear; `testPaths` debe ser una lista no vacía de archivos regulares existentes.
- Resuelve la raíz del repositorio Git aunque `--cwd` apunte a un subdirectorio.
- Rechaza archivos sucios (modificados, staged o no rastreados ni ignorados por Git) respecto de `<baseRef>` que no pertenezcan a `testPaths` (los archivos ignorados vía `.gitignore`, como `logs/`, quedan excluidos por `--exclude-standard`); la detección cubre tanto el árbol de trabajo como el índice staged con `--no-renames` contra `<baseRef>`, compara rutas Git estrictamente (solo admite alias de mayúsculas/minúsculas de la misma ruta cuando coinciden la entrada y el archivo verificados en el sistema de archivos; no permite reemplazar un archivo de producción con un enlace simbólico o hardlink hacia un test) y rechaza rutas sucias no UTF-8 fuera de `odd/tasks/`. Un cambio en un archivo que no es de test invalida la captura RED.
- Rechaza rutas fuera de la raíz del repositorio, rutas bajo `.git/` o `odd/tasks/` (comparación sin distinguir mayúsculas y minúsculas), enlaces simbólicos que escapen de la raíz o apunten a directorios reservados, directorios y objetivos canónicos duplicados.
- Rechaza un `HEAD` nonato (repositorio sin commits) o una referencia base que no resuelva a un árbol.
- Se suministra como `artifactRevision` esperada para `tdd_red`.

### Fases de candidato: `candidate:<head|staged>:<filteredDigest24>`

Deriva un resumen determinista del árbol `HEAD` o del índice `staged`, excluyendo `odd/tasks/` por defecto. No existe flag `--exclude` para cambiar esa exclusión.

- `--mode head`: usa el árbol commiteado de `HEAD` (`ls-tree`); rechaza `HEAD` nonato y cualquier archivo sucio, staged o no rastreado ni ignorado por Git fuera de `odd/tasks/` (las entradas de `.gitignore`, como `logs/`, se ignoran y no invalidan el candidato). Los cambios en `odd/tasks/` no alteran el digest. Es el modo para verificar commits y PRs ya commiteados.
- `--mode staged`: usa el índice staged (`ls-files -s`); rechaza ediciones sin stage en archivos incluidos, archivos no rastreados ni ignorados por Git fuera de `odd/tasks/` (las entradas de `.gitignore`, como `logs/`, se ignoran y no invalidan el candidato), conflictos sin resolver (etapas unmerged), entradas intent-to-add (`git add -N`) y conjuntos incluidos vacíos. Es el modo para comprobar el snapshot que se va a commitear antes del commit (por ejemplo, en un pre-commit).

Calibración de obsolescencia (*staleness*):

- Cambiar el árbol commiteado (`head`) o el índice staged (`staged`) cambia `filteredDigest` y produce otra revisión `candidate:...`.
- Cuando el host suministra la nueva revisión en `expectedRevisions`, `audit` marca los informes anteriores como `artifact_revision_mismatch`; el criterio se evalúa como `stale` cuando todos sus informes son obsoletos (es decir, mientras no exista evidencia pertinente no obsoleta). Una vez agregado un `pass` vigente con `reference`, el criterio pasa a `reported_pass` mientras el informe anterior sigue visible como `artifact_revision_mismatch`.
- `tdd_red` permanece enlazado a `red:...` mientras no cambien el árbol base ni los bytes de los tests; `tdd_green`, `tdd_triangulate` y `tdd_verify` se enlazan a `candidate:...`.
- Editar solo notas narrativas en `odd/tasks/*.md` no cambia el digest del candidato y no invalida la evidencia de código. Editar los tests sí cambia `testsDigest` y, por lo tanto, la revisión RED.

Validación de entradas:

- `baseRef` (`--base`): cadena no vacía, sin espacios al inicio ni al final y sin empezar con `-` (evita inyección de flags en Git); debe resolver con `git rev-parse --verify "<baseRef>^{tree}"`. Valor por defecto: `HEAD`.
- `testPaths` (`--tests`): lista no vacía de rutas POSIX relativas y limpias (sin ruta absoluta, unidad `C:`, barra invertida, NUL, segmentos vacíos, `.` o `..`, ni espacios al inicio o al final). Deben existir, ser archivos regulares dentro de la raíz resuelta y no pueden estar bajo `.git/` ni `odd/tasks/` (sin distinguir mayúsculas). Se rechazan enlaces simbólicos que escapen de la raíz o apunten a directorios reservados y objetivos canónicos duplicados.
- `--cwd`: directorio existente dentro de un worktree Git; se resuelve la raíz del repositorio desde cualquier subdirectorio. Un directorio inexistente o fuera de un repositorio es error. Valor por defecto: directorio actual.

```sh
node examples/tdd/tdd-evidence.mjs red-revision --base HEAD --tests tests/discount.test.ts
node examples/tdd/tdd-evidence.mjs candidate-revision --mode staged
node examples/tdd/tdd-evidence.mjs candidate-revision --mode head
```

## Flujo E2E completo (ejemplo ejecutable)

Requisitos: Node.js 22+, `git` en `PATH`, dependencias instaladas del repositorio y servidor compilado (`npm ci && npm run build`) en el host. Los valores de hashes y revisiones de este ejemplo son ilustrativos; en la práctica se reemplazan por la salida real de cada comando. Comprueba siempre `isError` del protocolo MCP antes de decodificar `content[0].text` como JSON, ya que los errores de validación Zod o de dominio pueden llegar como texto plano no-JSON.

1. Generar los criterios del perfil:

```sh
node examples/tdd/tdd-evidence.mjs criteria --profile strict_tdd
```

```json
[
  {
    "id": "tdd_red",
    "check": "Capture failing test execution on base-tree + test OIDs before editing production code"
  },
  {
    "id": "tdd_green",
    "check": "Write minimal production code and confirm test passes by execution"
  },
  {
    "id": "tdd_triangulate",
    "check": "Cover happy path + edge cases (or record explicit single-scenario reason) and refactor green"
  },
  {
    "id": "tdd_verify",
    "check": "Independent host observation (spot-check or fresh probes) matches candidate revision"
  }
]
```

2. Llamar a `plan` con la tarea y sus criterios:

```json
{
  "workId": "demo-tdd",
  "objective": "Aplicar descuento con evidencia TDD estricta",
  "tasks": [
    {
      "id": "t1",
      "goal": "Implementar descuento del 10% para pedidos mayores a 100",
      "scope": {
        "kind": "declared",
        "namespace": "repo",
        "read": [],
        "write": ["src/discount.ts", "tests/discount.test.ts"]
      },
      "acceptance": [
        { "id": "tdd_red", "check": "Capture failing test execution on base-tree + test OIDs before editing production code" },
        { "id": "tdd_green", "check": "Write minimal production code and confirm test passes by execution" },
        { "id": "tdd_triangulate", "check": "Cover happy path + edge cases (or record explicit single-scenario reason) and refactor green" },
        { "id": "tdd_verify", "check": "Independent host observation (spot-check or fresh probes) matches candidate revision" }
      ]
    }
  ]
}
```

Respuesta decodificada de `plan` (el host conserva `contractRevision` y el ancla de `t1`):

```json
{
  "valid": true,
  "workId": "demo-tdd",
  "contractRevision": "ca490c66bf7650554ae73492fbcd19425de32f12cf20724fab13bb5578932a94",
  "waves": [["t1"]],
  "parallelSafety": "declared_disjoint",
  "issues": [],
  "issueCount": 0,
  "taskAnchors": [
    {
      "taskId": "t1",
      "anchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801"
    }
  ],
  "note": "Waves express precedence, not runtime safety. Confirmed conflicts are listed first; issues may be truncated. Logical paths and namespaces are declarations; aliases, isolation and merge safety require host review. Anchors bind content, not authorization."
}
```

3. Llamar a `delegate` con el contrato original retenido y su ancla esperada:

```json
{
  "contract": {
    "workId": "demo-tdd",
    "objective": "Aplicar descuento con evidencia TDD estricta",
    "contractRevision": "ca490c66bf7650554ae73492fbcd19425de32f12cf20724fab13bb5578932a94",
    "task": {
      "id": "t1",
      "goal": "Implementar descuento del 10% para pedidos mayores a 100",
      "scope": {
        "kind": "declared",
        "namespace": "repo",
        "read": [],
        "write": ["src/discount.ts", "tests/discount.test.ts"]
      },
      "acceptance": [
        { "id": "tdd_red", "check": "Capture failing test execution on base-tree + test OIDs before editing production code" },
        { "id": "tdd_green", "check": "Write minimal production code and confirm test passes by execution" },
        { "id": "tdd_triangulate", "check": "Cover happy path + edge cases (or record explicit single-scenario reason) and refactor green" },
        { "id": "tdd_verify", "check": "Independent host observation (spot-check or fresh probes) matches candidate revision" }
      ]
    }
  },
  "expectedTaskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
  "worker": "writer-1"
}
```

Respuesta decodificada de `delegate`:

```json
{
  "workId": "demo-tdd",
  "taskId": "t1",
  "contractRevision": "ca490c66bf7650554ae73492fbcd19425de32f12cf20724fab13bb5578932a94",
  "taskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
  "anchorStatus": "matched_supplied_anchor",
  "assignmentStatus": "assigned",
  "worker": "writer-1",
  "objective": "Aplicar descuento con evidencia TDD estricta",
  "goal": "Implementar descuento del 10% para pedidos mayores a 100",
  "dependsOn": [],
  "scope": {
    "kind": "declared",
    "namespace": "repo",
    "read": [],
    "write": ["src/discount.ts", "tests/discount.test.ts"]
  },
  "constraints": [],
  "acceptance": [
    { "id": "tdd_green", "check": "Write minimal production code and confirm test passes by execution" },
    { "id": "tdd_red", "check": "Capture failing test execution on base-tree + test OIDs before editing production code" },
    { "id": "tdd_triangulate", "check": "Cover happy path + edge cases (or record explicit single-scenario reason) and refactor green" },
    { "id": "tdd_verify", "check": "Independent host observation (spot-check or fresh probes) matches candidate revision" }
  ],
  "doneMarker": "[done]",
  "reportFields": ["artifacts", "checks_run", "results", "blockers"],
  "report": "Return artifact references, checks actually run, results and blockers with original task anchor, criterion IDs and tested revisions. Do not expand authorized scope. No worker was dispatched."
}
```

4. Fase RED: el escritor agrega solo el test que falla (puede ser un archivo nuevo sin trackear); el host ejecuta ese test, guarda el log de fallo (`logs/red-fail.log`) y calcula la revisión RED antes de tocar producción:

```sh
node examples/tdd/tdd-evidence.mjs red-revision --base HEAD --tests tests/discount.test.ts
```

Extracto ilustrativo de la salida (el JSON real devuelve los hashes completos):

```json
{
  "artifactRevision": "red:1a2b3c4d5e6f:a1b2c3d4e5f60718",
  "baseRef": "HEAD",
  "baseTree": "1a2b3c4d5e6f4b5c6d7e8f901234567890abcdef",
  "testsDigest": "a1b2c3d4e5f607189a0b1c2d3e4f5061728394a5b6c7d8e9f0a1b2c3d4e5f607",
  "testPaths": ["tests/discount.test.ts"]
}
```

5. El escritor implementa lo mínimo para pasar, triangula casos o guarda la justificación de escenario único, refactoriza manteniendo verde y commitea. Luego el host calcula la revisión candidata (antes del commit puede usar `--mode staged`; después del commit usa `--mode head`):

```sh
node examples/tdd/tdd-evidence.mjs candidate-revision --mode head
```

Extracto ilustrativo de la salida:

```json
{
  "mode": "head",
  "artifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4",
  "filteredDigest": "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0",
  "headTree": "7c6b5a4938271605f4e3d2c1b0a9988776655443"
}
```

El host despacha un verificador independiente (ver sección 4) que ejecuta *probes* sobre `candidate:head:0f1e2d3c4b5a69788796a5b4` y guarda `logs/verifier-1.log`.

6. Llamar a `audit` con las revisiones esperadas y los informes reales; `tdd_red` se contrasta contra `red:...` y el resto contra `candidate:...`:

```json
{
  "contract": {
    "workId": "demo-tdd",
    "objective": "Aplicar descuento con evidencia TDD estricta",
    "contractRevision": "ca490c66bf7650554ae73492fbcd19425de32f12cf20724fab13bb5578932a94",
    "task": {
      "id": "t1",
      "goal": "Implementar descuento del 10% para pedidos mayores a 100",
      "scope": {
        "kind": "declared",
        "namespace": "repo",
        "read": [],
        "write": ["src/discount.ts", "tests/discount.test.ts"]
      },
      "acceptance": [
        { "id": "tdd_red", "check": "Capture failing test execution on base-tree + test OIDs before editing production code" },
        { "id": "tdd_green", "check": "Write minimal production code and confirm test passes by execution" },
        { "id": "tdd_triangulate", "check": "Cover happy path + edge cases (or record explicit single-scenario reason) and refactor green" },
        { "id": "tdd_verify", "check": "Independent host observation (spot-check or fresh probes) matches candidate revision" }
      ]
    }
  },
  "expectedTaskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
  "expectedRevisions": [
    { "criterionId": "tdd_red", "artifactRevision": "red:1a2b3c4d5e6f:a1b2c3d4e5f60718" },
    { "criterionId": "tdd_green", "artifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4" },
    { "criterionId": "tdd_triangulate", "artifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4" },
    { "criterionId": "tdd_verify", "artifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4" }
  ],
  "reports": [
    {
      "criterionId": "tdd_red",
      "taskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
      "sourceId": "host",
      "sourceKind": "host_observation",
      "status": "pass",
      "reference": "logs/red-fail.log",
      "artifactRevision": "red:1a2b3c4d5e6f:a1b2c3d4e5f60718"
    },
    {
      "criterionId": "tdd_green",
      "taskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
      "sourceId": "host",
      "sourceKind": "host_observation",
      "status": "pass",
      "reference": "logs/green.log",
      "artifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4"
    },
    {
      "criterionId": "tdd_triangulate",
      "taskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
      "sourceId": "host",
      "sourceKind": "host_observation",
      "status": "pass",
      "reference": "logs/triangulate.log",
      "artifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4"
    },
    {
      "criterionId": "tdd_verify",
      "taskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
      "sourceId": "verifier-1",
      "sourceKind": "host_observation",
      "status": "pass",
      "reference": "logs/verifier-1.log",
      "artifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4"
    }
  ]
}
```

Respuesta decodificada de `audit`:

```json
{
  "workId": "demo-tdd",
  "taskId": "t1",
  "contractRevision": "ca490c66bf7650554ae73492fbcd19425de32f12cf20724fab13bb5578932a94",
  "taskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
  "anchorStatus": "matched_supplied_anchor",
  "status": "reported_pass",
  "assessments": [
    {
      "criterionId": "tdd_red",
      "state": "reported_pass",
      "expectedArtifactRevision": "red:1a2b3c4d5e6f:a1b2c3d4e5f60718",
      "evidence": [
        {
          "taskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
          "artifactRevision": "red:1a2b3c4d5e6f:a1b2c3d4e5f60718",
          "status": "pass",
          "reference": "logs/red-fail.log",
          "applicability": "matches_supplied_revision",
          "sources": [
            { "sourceId": "host", "sourceKind": "host_observation" }
          ]
        }
      ]
    },
    {
      "criterionId": "tdd_green",
      "state": "reported_pass",
      "expectedArtifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4",
      "evidence": [
        {
          "taskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
          "artifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4",
          "status": "pass",
          "reference": "logs/green.log",
          "applicability": "matches_supplied_revision",
          "sources": [
            { "sourceId": "host", "sourceKind": "host_observation" }
          ]
        }
      ]
    },
    {
      "criterionId": "tdd_triangulate",
      "state": "reported_pass",
      "expectedArtifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4",
      "evidence": [
        {
          "taskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
          "artifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4",
          "status": "pass",
          "reference": "logs/triangulate.log",
          "applicability": "matches_supplied_revision",
          "sources": [
            { "sourceId": "host", "sourceKind": "host_observation" }
          ]
        }
      ]
    },
    {
      "criterionId": "tdd_verify",
      "state": "reported_pass",
      "expectedArtifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4",
      "evidence": [
        {
          "taskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
          "artifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4",
          "status": "pass",
          "reference": "logs/verifier-1.log",
          "applicability": "matches_supplied_revision",
          "sources": [
            { "sourceId": "verifier-1", "sourceKind": "host_observation" }
          ]
        }
      ]
    }
  ],
  "note": "All results and provenance are supplied claims. A matching anchor or revision is not proof of authorization, execution or truth. Host must inspect evidence before accepting work."
}
```

7. Llamar a `correct` con los mismos campos que `audit` (el `history` vacío y `maxRepairs: 2` son los valores por defecto):

```json
{
  "contract": {
    "workId": "demo-tdd",
    "objective": "Aplicar descuento con evidencia TDD estricta",
    "contractRevision": "ca490c66bf7650554ae73492fbcd19425de32f12cf20724fab13bb5578932a94",
    "task": {
      "id": "t1",
      "goal": "Implementar descuento del 10% para pedidos mayores a 100",
      "scope": {
        "kind": "declared",
        "namespace": "repo",
        "read": [],
        "write": ["src/discount.ts", "tests/discount.test.ts"]
      },
      "acceptance": [
        { "id": "tdd_red", "check": "Capture failing test execution on base-tree + test OIDs before editing production code" },
        { "id": "tdd_green", "check": "Write minimal production code and confirm test passes by execution" },
        { "id": "tdd_triangulate", "check": "Cover happy path + edge cases (or record explicit single-scenario reason) and refactor green" },
        { "id": "tdd_verify", "check": "Independent host observation (spot-check or fresh probes) matches candidate revision" }
      ]
    }
  },
  "expectedTaskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
  "expectedRevisions": [
    { "criterionId": "tdd_red", "artifactRevision": "red:1a2b3c4d5e6f:a1b2c3d4e5f60718" },
    { "criterionId": "tdd_green", "artifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4" },
    { "criterionId": "tdd_triangulate", "artifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4" },
    { "criterionId": "tdd_verify", "artifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4" }
  ],
  "reports": [
    {
      "criterionId": "tdd_red",
      "taskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
      "sourceId": "host",
      "sourceKind": "host_observation",
      "status": "pass",
      "reference": "logs/red-fail.log",
      "artifactRevision": "red:1a2b3c4d5e6f:a1b2c3d4e5f60718"
    },
    {
      "criterionId": "tdd_green",
      "taskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
      "sourceId": "host",
      "sourceKind": "host_observation",
      "status": "pass",
      "reference": "logs/green.log",
      "artifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4"
    },
    {
      "criterionId": "tdd_triangulate",
      "taskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
      "sourceId": "host",
      "sourceKind": "host_observation",
      "status": "pass",
      "reference": "logs/triangulate.log",
      "artifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4"
    },
    {
      "criterionId": "tdd_verify",
      "taskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
      "sourceId": "verifier-1",
      "sourceKind": "host_observation",
      "status": "pass",
      "reference": "logs/verifier-1.log",
      "artifactRevision": "candidate:head:0f1e2d3c4b5a69788796a5b4"
    }
  ],
  "history": [],
  "maxRepairs": 2
}
```

Respuesta decodificada de `correct` cuando todo está en `reported_pass`:

```json
{
  "workId": "demo-tdd",
  "taskId": "t1",
  "contractRevision": "ca490c66bf7650554ae73492fbcd19425de32f12cf20724fab13bb5578932a94",
  "taskAnchor": "0c2ea724bd83152af32a459e6493838eb73e71026a009bb409d9dadbaed20801",
  "anchorStatus": "matched_supplied_anchor",
  "auditStatus": "reported_pass",
  "status": "no_repair_proposed",
  "actions": [],
  "recheckCriterionIds": [],
  "note": "Recommendations only. Host validates supplied observations, strategy changes and history, enforces per-criterion repair budget, and rechecks affected dependencies. A changed artifact revision alone is not progress. Unchanged evidence is reusable only while applicable."
}
```

Si en cambio un `fail` de `host_observation` vigente sobre `tdd_verify` no tiene ningún `pass` pertinente (ni de `worker_report` ni de `host_observation`) sobre la misma `artifactRevision` definida, `audit` evalúa el criterio como `reported_fail` y `correct` puede proponer `repair_then_recheck` siempre que se cumplan las condiciones de la sección 4; en cambio, cualquier `pass` pertinente junto a un `fail` pertinente sobre la misma `artifactRevision` definida produce `conflict`.

## Referencia CLI

El helper expone exactamente tres subcomandos. Todos imprimen JSON por `stdout` y salen con código `0` en éxito.

| Subcomando | Flags admitidos | Valor por defecto / notas |
| --- | --- | --- |
| `criteria` | `--profile <minimal\|strict_tdd>` | `--profile strict_tdd`; devuelve el arreglo de criterios `{id, check}`. |
| `red-revision` | `--cwd <dir>`, `--base <ref>`, `--tests <ruta[,ruta...]>` | `--cwd` = directorio actual; `--base` = `HEAD`; `--tests` es obligatorio, acepta rutas separadas por coma, rechaza entradas vacías entre comas (por ejemplo, `a,,b`) y puede repetirse (`--tests a --tests b`). |
| `candidate-revision` | `--cwd <dir>`, `--mode <head\|staged>` | `--cwd` = directorio actual; `--mode` = `head`. No admite `--exclude`. |

Reglas de interfaz:

- Solo se aceptan los flags listados para cada subcomando; los flags pueden escribirse como `--flag valor` o `--flag=valor`.
- Se rechazan flags desconocidos, flags duplicados (salvo `--tests`, que admite repetición), el token aislado `--` y argumentos posicionales inesperados. En la forma `--flag valor`, `parseArgs` rechaza un valor faltante o un token separado que comience con `--`; en la forma inline `--flag=...`, el valor pasa directamente a la validación del campo correspondiente (por ejemplo, `--base=--x` lo rechaza la validación de `baseRef`).
- Ante cualquier error (subcomando desconocido, validación, Git), el helper escribe `tdd-evidence error: <mensaje>` en `stderr`, no escribe nada en `stdout` y termina con código `1`.
- No existe el subcomando `project` ni la función `projectHostState`; la proyección de estados y la aceptación son responsabilidad del host.

## 3. Proyección orientativa de estado en el host — no normativa

El helper no implementa `projectHostState` ni un comando `project`. El host traduce por su cuenta `audit`, `correct` y el estado de CI a los cuatro estados públicos para la persona, en este orden de precedencia (`Needs your decision` > `Working` > `Checking` > `Ready`):

| Prioridad | Estado en el host | Condición orientativa (campos de `audit`/`correct` y CI) |
| --- | --- | --- |
| 1 | `Needs your decision` | `audit` ausente o inválido; `audit.anchorStatus !== "matched_supplied_anchor"`; `correct.status === "replan_or_escalate"`; o algún `assessments[].state === "conflict"`. |
| 2 | `Working` | Algún `assessments[].state` en `reported_fail`, `missing` o `stale` (o `audit.status === "reported_fail"`); o el estado de CI de la revisión candidata vigente es `fail`. |
| 3 | `Checking` | Algún `assessments[].state === "unknown"`; o todos los criterios están en `reported_pass` pero la política de procedencia del host aún no se cumple (por ejemplo, solo hay `worker_report` donde se exige `host_observation`); o el CI de la revisión candidata vigente está `pending` o `unknown`. |
| 4 | `Ready` | `audit.anchorStatus === "matched_supplied_anchor"`, `audit.status === "reported_pass"` y todos los assessments en `reported_pass` contra las `expectedRevisions` de la revisión candidata vigente (`tdd_red` en `red:...`; `tdd_green`, `tdd_triangulate` y `tdd_verify` en `candidate:...`), con la política de procedencia del host satisfecha (por ejemplo, `host_observation` vigente con `reference` en `tdd_verify` y en criterios de alto riesgo) y CI en `pass` para esa misma revisión candidata. |

La tabla anterior es únicamente orientativa: el host puede usar otros nombres de estado o prescindir de esta proyección en su interfaz. Con independencia de cómo presente el estado, para considerar una tarea lista el host debe vincular tanto `audit` como el resultado de CI a la revisión candidata actual: un resultado de CI de un commit anterior o un `audit` de una revisión previa no pueden producir `Ready`. También debe aplicar su política de procedencia por criterio (por ejemplo, exigir `host_observation` en `tdd_verify` o en cualquier criterio de alto riesgo) y realizar su propia revisión de la evidencia. `odd/tasks/*.md` es narrativa humana opcional; ninguna cabecera escrita por un agente otorga `Ready`.

## 4. Riesgo del host y verificación independiente

La asignación y el cumplimiento de estas reglas son responsabilidad del host, no del helper:

- El host **debe asignar** el nivel de riesgo antes de implementar (nunca autocalificación libre del escritor). Disparadores de riesgo alto, entre otros: reglas de negocio o cálculos nuevos/cambiados; autenticación, permisos o secretos; persistencia, migraciones o riesgo de pérdida de datos; contratos públicos (herramientas MCP, esquemas, CLI); concurrencia, red o efectos laterales externos; tareas con perfil `strict_tdd`; o cualquier tarea que la persona usuaria o el host marquen como alto riesgo.
- Ante riesgo alto, el host **debe realizar** un *spot-check* de al menos un comando reportado por el escritor y **debe despachar** un verificador en una sesión nueva de solo lectura (distinta de la sesión del escritor) para ejecutar casos reales y pruebas nuevas (*probes*).
- El contrato de I/O de la sesión verificadora es:
  - **Entrada:** la revisión candidata a verificar (`candidate:...`), el contrato y criterios de aceptación originales, los comandos y `reference` reportados por el escritor, y el alcance permitido. La sesión es de solo lectura sobre el repositorio (sin editar producción, sin commits ni cambios persistentes).
  - **Salida:** uno o más informes por criterio compatibles con `audit`: `criterionId`, `taskAnchor` original, `sourceKind: "host_observation"`, `sourceId` distinto (por ejemplo, `verifier-1`), `status` (`pass`, `fail` o `unknown`), `reference` al log guardado de su spot-check o *probes*, y `artifactRevision` igual a la revisión candidata verificada. El host registra esos informes y los incluye en las llamadas a `audit` y `correct`.

Reglas exactas de `src/core.ts` que el host debe conocer al interpretar los resultados:

- **`conflict`:** `audit` marca `conflict` solo cuando existen una evidencia pertinente (no `stale`, es decir, que no sea `task_anchor_mismatch` ni `artifact_revision_mismatch`) con `status: "pass"` y `artifactRevision` definida, y otra evidencia pertinente con `status: "fail"` sobre exactamente la misma `artifactRevision` definida.
- **`unknown` del host:** una evidencia pertinente (no obsoleta) con `status: "unknown"` y alguna fuente `host_observation` impide `reported_pass` mientras siga siendo pertinente; si no hay un `conflict` ni un `fail` pertinente que tengan prioridad, el criterio queda en `unknown`. Si esa observación es obsoleta (ancla o revisión anterior), no bloquea el `reported_pass` vigente.
- **`repair_then_recheck` en `correct`:** solo se propone cuando se cumplen todas estas condiciones: `anchorStatus === "matched_supplied_anchor"`; el assessment está en `reported_fail`; existe un fallo de `host_observation` con `applicability === "matches_supplied_revision"`, `reference` no vacío y `status: "fail"`; `history[].current.evidenceReference` está presente y coincide con la `reference` de ese fallo elegible; y, cuando `repairsExecuted > 0`, existe `previous` con `outcome` distinto de `unknown` y no se da el caso estancado (`previous.outcome === "no_progress"` con el mismo `strategyKey` que `current`, que deriva en `replan_or_escalate`). Precedencia del presupuesto y del historial: si no hay un fallo de `host_observation` elegible, propone `collect_or_verify_evidence` (por ejemplo, `host_observation_required`); si ese fallo elegible existe y `maxRepairs === 0`, propone de inmediato `replan_or_escalate` con motivo `repair_budget_exhausted` sin requerir historial; si `maxRepairs > 0`, primero exige una entrada en `history` para el criterio cuyo `taskAnchor` coincida con el ancla vigente (si falta o no coincide, propone `collect_or_verify_evidence` con motivo `reconcile_history`), y si esa entrada ya tiene `repairsExecuted >= maxRepairs`, propone `replan_or_escalate` con motivo `repair_budget_exhausted`.
- `correct` nunca ejecuta reparaciones ni verifica observaciones; el host valida las observaciones suministradas, los cambios de estrategia, el historial y el presupuesto, y vuelve a comprobar los criterios afectados y sus dependencias.

## 5. Criterio para preguntar a la persona

Preguntar únicamente cuando la respuesta cambie alguno de estos seis puntos:

1. Alcance solicitado.
2. Impacto destructivo o irreversible.
3. Exposición de permisos o seguridad.
4. Costo de verificación o efectos externos.
5. Riesgo residual aceptado.
6. Entrega (commit, push, PR o release).

## 6. Límite de confianza y notas locales opcionales

- **Frontera de confianza:** calcular hashes locales y guardar logs de RED/GREEN ordena y hace auditable la disciplina de trabajo, pero **no** protege contra un actor local con el mismo usuario y acceso al sistema de archivos; no es a prueba de manipulación local. El control no salteable del lado del servidor es el ruleset de repositorio `29193264` sobre `main`, que exige el contexto `check` definido en [.github/workflows/ci.yml](../.github/workflows/ci.yml), `strict_required_status_checks_policy` y `required_review_thread_resolution`, además de las reglas configuradas en GitHub (no en el workflow). Con ese ruleset en `main`, CI ejecuta `check` (`npm ci`, `npm run check` y `npm test`) en pushes a `main` y en PRs, y `chromium` (`npm run test:browser`) solo en PRs.
- **Notas locales opcionales (`odd/tasks/*.md`):** usar archivos bajo `odd/tasks/` es una convención narrativa opcional del espacio de trabajo local; **no se rastrean en este repositorio**. Nunca se rellenan retroactivamente con hashes ni marcas de tiempo inventadas, y ninguna cabecera o afirmación en esas notas otorga `Ready` ni sustituye la evidencia de `audit`/CI.

## Verificación del protocolo

- [tests/tdd-helper.test.mjs](../tests/tdd-helper.test.mjs): pruebas unitarias del helper (criterios, revisión RED y candidata, validaciones), pruebas con repositorios Git temporales (modos `head` y `staged`, exclusión de `odd/tasks/` y verificación de que no se mutan índice ni árbol de trabajo) y pruebas de la CLI (JSON por `stdout`, código de salida `1` con `tdd-evidence error:` en `stderr`, rechazo de flags desconocidos/duplicados y ausencia de `project`).
- [tests/tdd-profile.test.ts](../tests/tdd-profile.test.ts): prueba de integración E2E por `stdio` contra el servidor MCP v0.2 en modo por defecto (cuatro herramientas generales sin `ORCHESTRATOR_REVIEW_REPO`, sin cambios en `src/` respecto de `main`) que consume la CLI real del helper sobre un repositorio Git temporal para los perfiles `minimal` y `strict_tdd` a lo largo de `plan`, `delegate`, `audit` y `correct` (RED faltante, verde completo, no obsolescencia de `odd/tasks/`, obsolescencia de candidatas `staged`/`head`, `conflict`, `unknown`, `repair_then_recheck` y `replan_or_escalate` con `maxRepairs: 0`).
- `npm test` compila el servidor y ejecuta `dist/tests/*.test.js` (incluidos `tests/review.test.ts` y `tests/review-stdio.test.ts`, que requieren Git `>= 2.45.0`), `tests/pre-commit.test.mjs` y `tests/tdd-helper.test.mjs`; `npm run check` ejecuta Biome (lint, formato e imports) sobre `src/**/*.ts`, `tests/**/*.ts`, `examples/tdd/*.mjs` y `tests/tdd-helper.test.mjs`, y luego `tsc --noEmit` verifica los tipos de los archivos TypeScript de `src` y `tests` (según `tsconfig.json`).
