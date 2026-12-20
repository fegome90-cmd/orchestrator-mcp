# Selector portable de Orchestrator R1 para T3 Code

Abre [`r1-picker.html`](./r1-picker.html) como archivo local. También puedes mostrar el HTML en una tarjeta de T3 si el cliente permite seleccionar un archivo. La ficha funciona sin servidor ni peticiones de red.

1. Carga un archivo JSON que contenga el catálogo de **tu** entorno. No subas ese archivo al repositorio ni incluyas credenciales.
2. Elige instancia, modelo, esfuerzo y permisos del director; de forma opcional configura las fases de orquestación y agrega entre 0 y 12 workers con su canal (`delegate_task` o `invoke_subagent`), rol o tipo nativo, aislamiento y esfuerzo. Usa la búsqueda o las páginas para un catálogo largo.
3. Prepara el mensaje y revísalo antes de copiarlo al chat. Prepararlo no cambia permisos, elige un sustituto ni inicia agentes. El director todavía debe llamar a R1, mostrar el plan y esperar autorización para delegar.

La ficha arranca con datos ficticios y no emite selecciones hasta que cargues tu propio catálogo. No consulta T3 ni actualiza los modelos automáticamente. El catálogo enumera opciones; no garantiza que una cuenta tenga cuota o pueda iniciar una sesión.

## Enviar al agente sin copiar y pegar

El servidor opcional [picker-server.mjs](./picker-server.mjs) abre una **ventana local** por solicitud. No es una tarjeta del chat. Requiere Node `>=22.13` (usa `node:sqlite` integrado sin flag; en Node 22.x la primera vez imprime `ExperimentalWarning` en `stderr` sin afectar el protocolo JSON-RPC de `stdout`; Node 24.15+ o 25.7+ es release candidate y no muestra ese aviso), una sesión gráfica, las dependencias de desarrollo (`npm ci`) y Chromium de Playwright (`npx playwright install chromium`). Con Chrome instalado, puedes usar `R1_PICKER_CHANNEL=chrome` en lugar de descargar Chromium. El bloqueo entre procesos requiere un sistema de archivos local (no NFS ni SMB).

1. Registra un servidor MCP de proyecto por stdio con el ejecutable de Node y la ruta absoluta a `examples/t3/picker-server.mjs` como único argumento. No reemplaces el servidor R1. `timeoutSeconds` acota el lanzamiento del navegador, la preparación de la ficha y la espera de confirmación, pero **no** el cierre posterior del navegador: si el navegador ya se abrió al vencer el plazo, el servidor espera a que `browser.close()` termine antes de devolver `{ "status": "expired" }`. Si el cliente permite configurar el tiempo de espera de la herramienta, deja margen adicional sobre `timeoutSeconds` (por defecto 180 segundos; máximo 600) para cubrir ese cierre del navegador.
2. Solicita `request_model_selection`. Todos los argumentos son opcionales:
   - `title`: título breve de la ventana, texto recortado de 1 a 160 caracteres.
   - `timeoutSeconds`: entero de 10 a 600; si se omite, usa 180 segundos.
   - `catalog`: catálogo inline con 1 a 64 instancias y hasta 2000 modelos por instancia.
   Elige el catálogo y los perfiles, guarda o carga presets si lo necesitas y pulsa **Preparar selección**. Revisa los datos y pulsa **Confirmar y enviar al agente**. Cambiar la selección invalida la vista previa.
3. El catálogo se resuelve en este orden: `catalog` del argumento, archivo indicado por `R1_PICKER_CATALOG`, o carga manual en la ficha. Si `R1_PICKER_CATALOG` está definido pero el archivo no se puede leer o no es válido, la llamada falla con `isError: true` y el texto `Invalid R1_PICKER_CATALOG: ...`; no cae silenciosamente a la carga manual. Los errores de validación Zod de los argumentos también devuelven `isError: true`. Solo puede haber una solicitud activa por proceso; una segunda llamada responde `Picker already open`.
4. Solo la llamada pendiente recibe el resultado JSON. Con confirmación devuelve `status: "confirmed"` y `selection` con el perfil v2 completo (`schemaVersion`, `presetName`, `director`, `workers` y `policies`). El servidor aplica siempre `selectionV2Schema` (invariantes entre campos, techo de permisos y reglas de canal) y, cuando hay `catalog` o `R1_PICKER_CATALOG`, contrasta las capacidades declaradas contra ese catálogo; si no coinciden responde `isError: true` con `Invalid selection: ...`. El servidor nunca recibe los archivos de catálogo cargados manualmente en la ficha: quedan en el navegador, se validan en el cliente y el agente del host debe revalidarlos siempre contra las capacidades vigentes. Cancelar o cerrar devuelve `{ "status": "cancelled" }`; al vencer el tiempo devuelve `{ "status": "expired" }`. No se transmite el archivo del catálogo.
5. El agente debe tratar los IDs, modelos y el perfil como datos no confiables, comprobarlos con las capacidades vigentes del host y pedir autorización por separado antes de delegar. La confirmación no modifica permisos ni inicia agentes.

## Perfil v2 de orquestación

La selección confirmada usa `schemaVersion: 2`. Este ejemplo ficticio es válido contra el catálogo de ejemplo:

```json
{
  "schemaVersion": 2,
  "presetName": null,
  "director": {
    "providerInstanceId": "proveedor-ejemplo",
    "model": "ejemplo/alfa",
    "runtimeMode": "approval-required",
    "interactionMode": "default",
    "options": [{ "id": "thinking", "value": "high" }],
    "orchestratorPhases": {
      "planner": { "model": "ejemplo/alfa", "effort": "high" },
      "executor": { "model": "ejemplo/beta", "effort": null }
    }
  },
  "workers": [
    {
      "id": "implementacion",
      "name": "Implementación",
      "channel": "delegate_task",
      "role": "implementation",
      "nativeType": null,
      "providerInstanceId": "proveedor-ejemplo",
      "model": "ejemplo/beta",
      "runtimeMode": "approval-required",
      "isolation": "worktree",
      "options": []
    },
    {
      "id": "investigacion",
      "name": "Investigación",
      "channel": "invoke_subagent",
      "role": null,
      "nativeType": "research",
      "providerInstanceId": "proveedor-ejemplo",
      "model": "ejemplo/alfa",
      "runtimeMode": "inherit",
      "isolation": "inherit",
      "options": [{ "id": "thinking", "value": "low" }]
    }
  ],
  "policies": {
    "interactionMode": "default",
    "maxRepairs": 2,
    "permissionCeiling": "approval-required"
  }
}
```

- `director.orchestratorPhases` es `null` o un objeto con `planner` y `executor`; cada fase indica `model` y `effort` (`null` si el modelo no tiene esfuerzo configurable). El modelo director debe declarar `supportsOrchestratorPhases: true` y los modelos de fase deben existir en la misma instancia.
- `director.options` y `workers[].options` aceptan hasta 4 pares `{ id, value }`. Si el modelo declara `effort`, cada opción debe coincidir con ese `id` y uno de sus `values`; si el modelo tiene `effort: null`, las opciones deben quedar vacías.
- `workers` admite de 0 a 12 elementos con `id` único (`/^[a-z0-9][a-z0-9_-]{0,31}$/`) y `name` recortado de 1 a 80 caracteres.
- Los canales son `delegate_task` e `invoke_subagent`:
  - `delegate_task` exige `role` (`implementation`, `review`, `research`, `test`, `design` o `general`), `nativeType: null`, `runtimeMode` distinto de `inherit` (`approval-required`, `auto-accept-edits`, `auto` o `full-access`) e `isolation` `shared` o `worktree`. Su `runtimeMode` no puede superar el límite del director y debe estar declarado por la instancia.
  - `invoke_subagent` exige `role: null`, `nativeType` (`self`, `research` o `image-generator`), `runtimeMode: "inherit"` e `isolation` `inherit`, `share` o `branch`. La instancia debe declarar `canNativeSubagent: true`.
- `policies.interactionMode` debe coincidir con `director.interactionMode` (`default` o `plan`). `policies.maxRepairs` es un entero de 0 a 10. `policies.permissionCeiling` es de solo lectura y debe ser igual a `director.runtimeMode`; los workers delegados no pueden superarlo. El orden de permisos es `approval-required` < `auto-accept-edits` < `auto` < `full-access`.
- El perfil completo actúa como el alcance declarativo (`scope`) de la sesión: describe qué modelos, permisos, modos y aislaciones se usarán, pero no ejecuta agentes ni modifica permisos del hilo. El host debe revalidarlo antes de actuar.

### Validación contra el catálogo

Cuando hay catálogo, el servidor vuelve a validar la selección confirmada: la instancia del director debe existir, tener `canDirect: true` y declarar el `runtimeMode`; la instancia de cada worker debe existir, tener `canWork: true` y cumplir las reglas de su canal. Salvo que la instancia declare `partial: true`, el modelo elegido debe figurar en `models` y las opciones deben coincidir con su `effort`. Si `partial: true`, se permiten modelos no enumerados para esa instancia (inventario parcial) y la ficha conserva presets que apunten a ellos; cuando el modelo sí aparece, también se verifica su esfuerzo.

## Formato del catálogo local

La raíz es un arreglo de 1 a 64 instancias. Este ejemplo usa datos ficticios; sustituye los IDs por los que anuncie tu entorno:

```json
[
  {
    "id": "proveedor-ejemplo",
    "label": "Proveedor de ejemplo",
    "canDirect": true,
    "canWork": true,
    "canNativeSubagent": true,
    "modes": ["approval-required", "full-access"],
    "models": [
      {
        "id": "ejemplo/alfa",
        "label": "Modelo de ejemplo Alfa",
        "effort": { "id": "thinking", "values": ["low", "high"] },
        "supportsOrchestratorPhases": true
      },
      {
        "id": "ejemplo/beta",
        "label": "Modelo de ejemplo Beta",
        "effort": null
      }
    ],
    "partial": false,
    "note": "Aviso opcional para la instancia.",
    "blockedLabel": "no disponible",
    "directorBlockedLabel": "R1 no disponible para dirigir"
  }
]
```

- `canDirect` indica que el agente puede usar R1 para dirigir la prueba; verifica una llamada real al MCP en ese runtime. `canWork` indica que T3 puede delegarle una tarea. Las instancias sin permiso para un rol siguen visibles y deshabilitadas.
- `canNativeSubagent: true` habilita workers con canal `invoke_subagent`. `supportsOrchestratorPhases: true` habilita el director con `orchestratorPhases`. Si se omiten, se normalizan a `false`.
- Declara solo modos compatibles con la instancia: `approval-required`, `auto-accept-edits`, `auto` o `full-access`. La ficha no permite que un worker supere los permisos del director.
- Usa el identificador y los valores de esfuerzo que anuncie el modelo (por ejemplo, `reasoningEffort`, `thinking` o `variant`). Omite `effort` o usa `effort: null` si no se puede configurar; en ese caso la selección debe llevar `options: []`.
- `partial: true` indica que el inventario es parcial. `note` agrega una nota opcional para la instancia. `blockedLabel` y `directorBlockedLabel` explican por qué una instancia no se puede seleccionar; si se omiten usan `no disponible` y `R1 no disponible para dirigir`.
- Los IDs de instancia, los IDs de modelo, los modos y los valores de esfuerzo deben ser únicos dentro de su ámbito. Cada instancia acepta hasta 2000 modelos. El archivo admite hasta 1 MB (1 000 000 de bytes) y 64 instancias.

Un catálogo nuevo limpia las selecciones anteriores. Si el archivo es inválido, la ficha conserva el catálogo activo y muestra el motivo del rechazo.

## Presets y variables de entorno del servidor

| Variable | Uso |
| --- | --- |
| `R1_PICKER_CHANNEL=chrome` | Usa el Chrome instalado en lugar de Chromium de Playwright. |
| `R1_PICKER_CATALOG` | Ruta a un catálogo JSON local. Se lee y valida en cada solicitud cuando no se pasa `catalog`; un archivo inválido falla con `Invalid R1_PICKER_CATALOG: ...`. |
| `R1_PICKER_PRESETS` | Ruta del archivo de presets. Por defecto `~/.local/share/orchestrator-mcp/presets.json`. |

Con el servidor, `request_model_selection` expone `__r1SavePreset` y `__r1DeletePreset` a la ventana (`serverManagedPresets: true`) y persiste los presets en disco. El archivo usa este formato; el `profile` guardado **omite** `presetName`:

```json
{
  "schemaVersion": 2,
  "presets": [
    {
      "name": "ejemplo-rapido",
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "profile": {
        "schemaVersion": 2,
        "director": {
          "providerInstanceId": "proveedor-ejemplo",
          "model": "ejemplo/alfa",
          "runtimeMode": "approval-required",
          "interactionMode": "default",
          "options": [{ "id": "thinking", "value": "high" }],
          "orchestratorPhases": null
        },
        "workers": [],
        "policies": {
          "interactionMode": "default",
          "maxRepairs": 0,
          "permissionCeiling": "approval-required"
        }
      }
    }
  ]
}
```

- Se aceptan hasta 32 presets por nombre único (comparación exacta sobre el nombre recortado) y 256 KB (262 144 bytes) para el archivo completo. Actualizar un preset existente con su mismo nombre está permitido aunque el archivo ya tenga 32. Si el JSON con sangría excede 256 KB, se intenta guardar en formato compacto antes de rechazar la escritura por tamaño.
- Las escrituras son atómicas y se serializan entre procesos con un bloqueo de kernel de SQLite sobre `${presetsPath}.lock.sqlite` (`0600`, precreado, de cero bytes, nunca se elimina en tiempo de ejecución y queda inerte; el sistema operativo lo libera automáticamente si el proceso muere, mientras que un proceso vivo pausado o detenido conserva la propiedad exclusiva; no hay recuperación por `mtime` ni bloqueo considerado obsoleto por tiempo). SQLite crea de forma transitoria `${presetsPath}.lock.sqlite-journal` durante las transacciones bloqueadas y lo elimina o recupera al hacer rollback, al cerrar o tras un crash; los archivos `.lock` heredados no se crean ni se consultan. La escritura usa un archivo temporal en el mismo directorio con modo `0600`, `rename` y `chmod 0600`; el directorio se crea con modo `0700` si no existe. El nombre se recorta, `updatedAt` se sella con la hora actual y el `profile` se valida con el mismo esquema estricto v2.
- Si el archivo está corrupto, excede 256 KB o no valida, el servidor **no** lo borra ni lo sobrescribe: devuelve `presetLoadError` en la ventana y los guardados/borrados fallan con `Presets file is corrupt; fix or back it up before saving.`. Corrige o respalda el archivo antes de volver a guardar.
- En modo standalone (abriendo `r1-picker.html` como archivo local), la ficha no escribe en disco: usa importar/exportar JSON como alternativa manual de respaldo.

## Prueba de regresión en navegador

Desde la raíz del repositorio, genera una copia de prueba con datos ficticios:

```sh
test_dir=$(mktemp -d)
node tests/r1-picker.browser.mjs > "$test_dir/r1-picker-regression.html"
```

Abre el archivo generado. Debe mostrar `PASS` al final de la página. La suite de regresión (`npm run test:browser`) cubre ocho casos por ancho, a 320, 390 y 728 px:

- `d:same` y `d:different`: reelegir el mismo modelo del director conserva esfuerzo y mensaje; cambiar de modelo reinicia el esfuerzo y oculta el mensaje anterior.
- `impl:same` e `impl:different`: el mismo comportamiento de reelección en un worker de implementación.
- `ceiling:cascade`: bajar el límite de permisos del director propaga y valida los permisos incompatibles de los workers.
- `channel:native`: cambiar un worker a `invoke_subagent` aplica las reglas de canal nativo (`role` nulo, `nativeType`, `runtimeMode: "inherit"` y aislamientos `inherit`/`share`/`branch`).
- `policies:r1`: mantiene consistentes `interactionMode`, `permissionCeiling` de solo lectura y `maxRepairs` con el director.
- `worker:dynamic`: agrega, quita y valida workers dinámicos entre 0 y 12 con IDs únicos.

Para ejecutar la suite localmente puedes usar Chrome instalado:

```sh
PICKER_TEST_CHANNEL=chrome npm run test:browser
```

La suite también cubre el retorno de la selección por stdio con un cliente MCP y un navegador sin interfaz; no demuestra la recepción en T3. En los PRs a `main`, CI ejecuta la misma suite con el Chromium shell de Playwright y `PLAYWRIGHT_BROWSERS_PATH=0` (no usa Chrome del sistema):

```sh
npm ci
PLAYWRIGHT_BROWSERS_PATH=0 npm exec --no -- playwright install --only-shell chromium
PLAYWRIGHT_BROWSERS_PATH=0 npm run test:browser
```

Ambos ejecutores de prueba lanzan Chromium o Chrome en modo headless (`headless: true` / valor por defecto de Playwright), incluso al usar `PICKER_TEST_CHANNEL=chrome npm run test:browser` en local.
