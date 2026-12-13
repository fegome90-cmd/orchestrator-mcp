# Selector portable de Orchestrator R1 para T3 Code

Abre [`r1-picker.html`](./r1-picker.html) como archivo local. También puedes mostrar el HTML en una tarjeta de T3 si el cliente permite seleccionar un archivo. La ficha funciona sin servidor ni peticiones de red.

1. Carga un archivo JSON que contenga el catálogo de **tu** entorno. No subas ese archivo al repositorio ni incluyas credenciales.
2. Elige instancia, modelo, esfuerzo y permisos del director y, opcionalmente, de cada worker. Usa la búsqueda o las páginas para un catálogo largo.
3. Prepara el mensaje y revísalo antes de copiarlo al chat. Prepararlo no cambia permisos, elige un sustituto ni inicia agentes. El director todavía debe llamar a R1, mostrar el plan y esperar autorización para delegar.

La ficha arranca con datos ficticios y no emite selecciones hasta que cargues tu propio catálogo. No consulta T3 ni actualiza los modelos automáticamente. El catálogo enumera opciones; no garantiza que una cuenta tenga cuota o pueda iniciar una sesión.

## Enviar al agente sin copiar y pegar

El servidor opcional [picker-server.mjs](./picker-server.mjs) abre una **ventana local** por solicitud. No es una tarjeta del chat. Requiere una sesión gráfica, las dependencias de desarrollo (`npm ci`) y Chromium de Playwright (`npx playwright install chromium`). Con Chrome instalado, puedes usar `R1_PICKER_CHANNEL=chrome` en lugar de descargar Chromium.

1. Registra un servidor MCP de proyecto por stdio con el ejecutable de Node y la ruta absoluta a `examples/t3/picker-server.mjs` como único argumento. No reemplaces el servidor R1. Si el cliente permite configurar el tiempo de espera, usa más de 120 segundos.
2. Solicita `request_model_selection` sin argumentos. Carga el catálogo local, elige los perfiles y pulsa **Preparar selección**. Revisa los datos y pulsa **Confirmar y enviar al agente**. Cambiar la selección invalida la vista previa.
3. Solo la llamada pendiente recibe el resultado JSON con `status: "confirmed"` y `selection` (director, workerA y workerB; los workers pendientes son `null`). No se transmite el archivo del catálogo. Cancelar o cerrar devuelve `cancelled`; a los 120 segundos se devuelve `expired`. Si el cliente vence antes, vuelve a solicitar la selección. Solo puede haber una solicitud activa por proceso.
4. El agente debe tratar los valores como datos no confiables, comprobarlos con las capacidades vigentes del host y pedir autorización por separado antes de delegar. La confirmación no modifica permisos ni inicia agentes.

Para probar el flujo con datos ficticios, ejecuta `npm run test:browser` (o `PICKER_TEST_CHANNEL=chrome npm run test:browser` con Chrome instalado). La prueba usa un cliente MCP por stdio y un navegador sin interfaz; no demuestra la recepción en T3.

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
