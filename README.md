# Orchestrator MCP v0.2.0-r1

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

## Herramientas MCP

- `plan`: verifica IDs y dependencias, y devuelve grupos de tareas desbloqueadas.
- `delegate`: prepara un contrato de asignación; no inicia trabajadores.
- `audit`: coteja criterios y referencias reportadas; `reported_pass` no equivale a evidencia verificada.
- `correct`: propone reparar o buscar evidencia y limita reintentos según el contador del host.

El servidor no usa base de datos, archivos de trabajo, LLM, red, scheduler ni workers. El host debe aplicar los límites y verificar la evidencia; los grupos paralelos por sí solos no evitan conflictos de escritura.

### Migración desde v0.1

- `plan` recibe `{ workId, objective, tasks }`. Cada tarea incluye `id`, `goal` y criterios `acceptance` con `{ id, check }`. `dependsOn` y `constraints` son opcionales. Usa `scope: { kind: "unknown" }` (también es el valor por defecto) si no conoces el alcance. Si declaras alcance, indica `{ kind: "declared", namespace, read, write }`; ambas listas se requieren y `[]` afirma explícitamente que no hay acceso de ese tipo.
- Conserva en el cliente la tarea original, `contractRevision` y su ancla devuelta en `taskAnchors`. Las otras tres herramientas reciben `contract: { workId, objective, contractRevision, task }` y el `expectedTaskAnchor` opcional. `delegate` conserva el objetivo global en `objective` y el encargo local en `goal`.
- Lee `isError` del protocolo antes de usar el plan. Un choque declarado devuelve `isError: true` y un diagnóstico JSON con `parallelSafety: "conflict"`; otros errores pueden tener texto sin ese JSON. Un resultado normal con `needs_review` tampoco permite tratar las tareas como independientes, aunque `valid` sea verdadero. Solo `declared_disjoint` supera la comprobación de declaraciones y **no autoriza ejecución**. El cliente verifica dependencias, permisos y aislamiento real.
- `issues` muestra hasta 32 pares no ordenados, con conflictos confirmados primero; `issueCount` conserva el total. Una onda indica precedencia, no permiso para ejecutar.
- `audit` sigue comprobando lo reportado; no verifica referencias ni aprueba artefactos. Para `correct`, el cliente inicia `attempt` en 1 y aplica el límite: `maxAttempts: 1` significa que no hay nueva propuesta después del primer intento registrado.

## Licencia y referencias

[MIT](LICENSE). La configuración de Biome adaptada de Better-T-Stack conserva su [aviso de licencia](THIRD_PARTY_NOTICES.md).

- [SDK TypeScript de MCP](https://github.com/modelcontextprotocol/typescript-sdk)
- [Documentación de MCP TypeScript v2](https://ts.sdk.modelcontextprotocol.io/v2/)
