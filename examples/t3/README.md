# Selector portable de Orchestrator R1 para T3 Code

Abre [`r1-picker.html`](./r1-picker.html) como archivo local. También puedes mostrar el HTML en una tarjeta de T3 si el cliente permite seleccionar un archivo. La ficha funciona sin servidor ni peticiones de red.

1. Carga un archivo JSON que contenga el catálogo de **tu** entorno. No subas ese archivo al repositorio ni incluyas credenciales.
2. Elige instancia, modelo, esfuerzo y permisos del director y, opcionalmente, de cada worker. Usa la búsqueda o las páginas para un catálogo largo.
3. Prepara el mensaje y revísalo antes de copiarlo al chat. Prepararlo no cambia permisos, elige un sustituto ni inicia agentes. El director todavía debe llamar a R1, mostrar el plan y esperar autorización para delegar.

La ficha arranca con datos ficticios y no emite selecciones hasta que cargues tu propio catálogo. No consulta T3 ni actualiza los modelos automáticamente. El catálogo enumera opciones; no garantiza que una cuenta tenga cuota o pueda iniciar una sesión.

## Formato del catálogo local

La raíz es un arreglo de instancias. Este ejemplo también usa datos ficticios; sustituye los IDs por los que anuncie tu entorno:

```json
[
  {
    "id": "instancia-de-ejemplo",
    "label": "Proveedor de ejemplo",
    "canDirect": true,
    "canWork": true,
    "modes": ["approval-required", "full-access"],
    "models": [
      {
        "id": "ejemplo/modelo",
        "label": "Modelo de ejemplo",
        "effort": { "id": "thinking", "values": ["low", "high"] }
      }
    ]
  }
]
```

- `canDirect` indica que el agente puede usar R1 para dirigir la prueba; verifica una llamada real al MCP en ese runtime. `canWork` indica que T3 puede delegarle una tarea. Las instancias sin permiso para un rol siguen visibles y deshabilitadas.
- Declara solo modos compatibles con la instancia: `approval-required`, `auto-accept-edits`, `auto` o `full-access`. La ficha no permite que un worker supere los permisos del director.
- Usa el identificador y los valores de esfuerzo que anuncie el modelo (por ejemplo, `reasoningEffort`, `thinking` o `variant`). Omite `effort` o usa `null` si no se puede configurar.
- `partial: true` indica que el inventario es parcial. `blockedLabel` y `directorBlockedLabel` permiten explicar por qué una instancia no se puede seleccionar. El archivo admite hasta 1 MB y 64 instancias.

Un catálogo nuevo limpia las selecciones anteriores. Si el archivo es inválido, la ficha conserva el catálogo activo y muestra el motivo del rechazo.

## Prueba de regresión en navegador

Desde la raíz del repositorio, genera una copia de prueba con datos ficticios:

```sh
test_dir=$(mktemp -d)
node tests/r1-picker.browser.mjs > "$test_dir/r1-picker-regression.html"
```

Abre el archivo generado. Debe mostrar `PASS` al final de la página: comprueba que reelegir el mismo modelo conserva el esfuerzo y el mensaje, y que cambiar de modelo reinicia el esfuerzo y oculta el mensaje anterior. La prueba usa un navegador real; `npm test` no la ejecuta.

En los PRs a `main`, el job `chromium` ejecuta el mismo fixture con Chromium headless a 320, 390 y 728 px. Comprueba cuatro casos por ancho: mismo modelo y modelo distinto, en el director y en un worker. Para repetirlo, instala el navegador en el proyecto:

```sh
npm ci
PLAYWRIGHT_BROWSERS_PATH=0 npm exec --no -- playwright install --only-shell chromium
PLAYWRIGHT_BROWSERS_PATH=0 npm run test:browser
```
