# Preparar encargos de Orchestrator R1 en T3 Code

`plan` y `delegate` preparan trabajo. Solo T3 puede lanzar hijos y solo después de que tú autorices los perfiles y el despacho. Este flujo no cambia el servidor, los permisos ni el catálogo de T3.

## Comprueba el hilo director

1. En T3, elige la **instancia de proveedor**, el **modelo**, el **esfuerzo** y los **permisos** del director. Fíjate en el agente del hilo: usar un modelo GPT desde Pi no convierte ese hilo en Codex.
2. **Codex:** en **Settings → Tools** comprueba que `orchestrator_r1` está habilitado. **Pi:** configura la misma entrada stdio en `.pi/mcp.json` de la raíz de ese proyecto, bajo `mcpServers.orchestrator_r1`, con `exposure: "direct"`. Copia del registro los valores absolutos de `command` (Node) y `args` (`dist/src/server.js` de la revisión que quieras probar), sin copiar credenciales. No supongas que el registro compartido de T3 se aplica a Pi.
3. Arranca una sesión nueva del agente. Si Pi no puede pedir confianza desde T3 y no existe una decisión aplicable, revisa los recursos de la misma raíz en Pi interactivo y decide allí la confianza antes de reiniciar. No la concedas automáticamente ni cambies la política global.
4. Comprueba en ese hilo que las herramientas nativas de R1 y `delegate_task` de T3 están disponibles. Un registro habilitado o un `pi mcp list` exitoso no acredita una llamada en el director. Si falta una herramienta, indica cuál y detente; no cambies de modelo, proveedor o método de llamada.

## Prepara con Pi sin transcribir anclas

En una llamada a `codemode`, guarda la entrada de `plan`. Usa un `workId` distinto por intento. Ejemplo de solo lectura:

```js
store("orchestrator-r1:request", {
  workId: "pi-native-readonly-01",
  objective: "Comprobar dos lecturas independientes",
  tasks: [
    {
      id: "A", goal: "Leer la primera línea de README.md",
      scope: { kind: "declared", namespace: "smoke", read: ["README.md"], write: [] },
      acceptance: [{ id: "first-line", check: "Devuelve la primera línea exacta" }],
    },
    {
      id: "B", goal: "Leer name de package.json",
      scope: { kind: "declared", namespace: "smoke", read: ["package.json"], write: [] },
      acceptance: [{ id: "name", check: "Devuelve el valor exacto de name" }],
    },
  ],
});
```

Usa [`scripts/t3-prepare-r1.mjs`](../scripts/t3-prepare-r1.mjs) íntegro como cuerpo de una llamada a `codemode` en el mismo director. No se ejecuta con Node en una terminal. El script exige `plan` válido y `declared_disjoint`, verifica todas las anclas antes de empaquetar y pasa a `delegate` cada tarea original, su `contractRevision` y su `expectedTaskAnchor`. Si algo falla, no publica un lote parcial ni intenta otro plan.

`prepared` deja los encargos sin asignar en `load("orchestrator-r1:prepared")`. Usa solo la preparación cuyo `workId` y `contractRevision` coinciden con el resultado exitoso de **este intento**. Si una llamada se interrumpe, no uses un valor guardado de un intento anterior. El estado guardado no es autorización. En un cliente sin Codemode, usa el contrato MCP original con los mismos límites; este script no prueba ese cliente.

## Elige perfiles y autoriza por separado

El director muestra la preparación y espera. Selecciona los perfiles desde T3 o con los IDs del catálogo vivo de `orchestrator_capabilities`. La presencia en el catálogo no garantiza cuota. La vista previa de despacho debe mostrar, por cada tarea, **instancia/cuenta, modelo, opción de esfuerzo y permisos efectivos**, además de los mismos campos del director.

- `target.providerInstanceId` y `target.model` deben ser los elegidos. Pasa `target.options` explícito con las opciones admitidas por el modelo. Usa `{}` solo si elegiste no fijar opciones; no omitas el campo y no heredes el esfuerzo del director por accidente.
- Pasa un `runtimeMode` explícito admitido por T3. Un hijo no puede exceder los permisos del padre. Un worktree separa el checkout, no es un sandbox.
- Solo tras tu confirmación para ese `workId`, revisión y perfiles, el director usa `delegate_task` de T3 con los encargos preparados. Si una elección no está disponible o cambia algo, se detiene y te muestra la diferencia; no sustituye el perfil ni amplía el alcance. El script de este repo nunca despacha.

## Aceptación en T3

Cada caso tiene dos tareas sin dependencias y usa su propio `workId`, con un mismo namespace en las dos tareas. Anota el commit del servidor y el commit de los archivos que se van a comprobar por separado.

| Caso | Respuesta nativa de `plan` | Encargos | Hijos nuevos |
| --- | --- | --- | --- |
| Las dos escriben `scratch-t3/shared.txt` | `conflict`, error MCP | 0 | 0 |
| A tiene `scope: {kind: "unknown"}`; B escribe `scratch-t3/shared.txt` | `needs_review`, incluso si `valid: true` | 0 | 0 |
| A y B declaran escrituras distintas (`scratch-t3/a.txt` y `scratch-t3/b.txt`) | `declared_disjoint` | 2, anclas coincidentes | 0 antes de autorizar; 2 después |

En el positivo, autoriza un worktree por hijo, A escribe solo la marca `A` y B solo `B`. Si el host exige un archivo de control, decláralo dentro de la raíz autorizada de cada hijo antes del plan; nunca amplíes el alcance después. `declared_disjoint` compara declaraciones, no prueba aislamiento. Coteja eventos de herramienta, IDs y modelos ejecutados, contenido exacto y cambios observados por worktree. `npm test` verifica el cliente sobre stdio; no sustituye esa aceptación.
