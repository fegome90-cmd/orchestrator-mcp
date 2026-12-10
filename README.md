# Orchestrator MCP v0.1.0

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

GitHub Actions ejecuta `npm ci`, `npm run check` y `npm test` en Node.js 22 para PRs y pushes a `main`. Usa un runner estándar gratuito en este repositorio público. El workflow no despliega ni convierte el check en requisito de merge por sí solo.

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

Después de revisar y guardar los cambios, sube esa rama y abre un PR contra `main`. Si no tienes permiso de escritura, usa un fork. Indica el alcance y las pruebas ejecutadas; no incluyas credenciales, transcripciones de agentes ni notas locales. Tras fusionar el PR, desde el clon principal retira el worktree con `git worktree remove ../orchestrator-mcp-tarea-123`.

## Herramientas MCP

- `plan`: verifica IDs y dependencias, y devuelve grupos de tareas desbloqueadas.
- `delegate`: prepara un contrato de asignación; no inicia trabajadores.
- `audit`: coteja criterios y referencias reportadas; `reported_pass` no equivale a evidencia verificada.
- `correct`: propone reparar o buscar evidencia y limita reintentos según el contador del host.

El servidor no usa base de datos, archivos de trabajo, LLM, red, scheduler ni workers. El host debe aplicar los límites y verificar la evidencia; los grupos paralelos por sí solos no evitan conflictos de escritura.

## Licencia y referencias

[MIT](LICENSE). La configuración de Biome adaptada de Better-T-Stack conserva su [aviso de licencia](THIRD_PARTY_NOTICES.md).

- [SDK TypeScript de MCP](https://github.com/modelcontextprotocol/typescript-sdk)
- [Documentación de MCP TypeScript v2](https://ts.sdk.modelcontextprotocol.io/v2/)
