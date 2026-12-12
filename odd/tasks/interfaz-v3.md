# Interfaz v3 de repo-panel (RP313 a RP401)

Página nueva en React dentro de `web/`, servida en `/next`, que reemplaza a `public/` de a una pantalla, siguiendo el diseño v3. Rama base: main. Una fila = un PR.
Reemplaza la serie UI v1 (`odd/tasks/interfaz.md`), que RP312 borró de la tabla el 2026-12-11.

## Specs

- **S1. Plan aprobado (2026-12-10, adopción del playbook).** Página nueva React + TypeScript + Vite + TanStack Query + shadcn + ESLint + pnpm en `web/`, servida en `/next`, que reemplaza a `public/` de a una pantalla. Servidor Node CJS sin dependencias de ejecución, tipado con JSDoc `@ts-check` + `tsc --noEmit` y un contrato de API compartido. Build al instalar o actualizar, sin commitear `dist`. Orden: ADRs y CI/higiene → fuga de `e.message` en los 500 (zona crítica, PR propio) → contrato, validador y errores → base de `web/` → serie de pantallas → refactor del servidor.
- **S2. Diseño v3.** Las maquetas `design/interfaz-v3/` (01 a 07) y el sistema de diseño `design/system.md`.
- **S3. Decisiones de la persona (2026-12-11).**
  - borrar las filas UI y anotar en la ficha vieja;
  - limpiar también RP222, RP241, F5 y RP205;
  - sumar la regla a `AGENTS.md`;
  - serie nueva, una fila por PR;
  - mantener RP307 (Node 22, Windows solo al fusionar) y subir `engines` a `>=22`;
  - las funciones que el v3 no dibuja van a maquetas v3.1 (RP355), con sus filas detrás (RP356 a RP374);
  - UI0d, UI1a y UI2a pasan a filas de servidor (RP322, RP321 y RP323);
  - el refactor del servidor se parte al llegar (RP376).
- **S4. Pedido de la persona (L1 de RP312).** «mientras avanzo con flow-skills podemos adelantar la planificacion en repo-panel, y en vez de bloquear las filas ui v1, podriamos descartarlas totalmente? para que no ocupen espacios en la lista de tareas? porque o sino en el repo panel se queda una linea larga en rojo que nunca mas se vovleran a tomar?»
- **S5. Decisiones de la persona (2026-12-12, RP377).** repo-panel pasa a ser su herramienta principal, también en la laptop, así que el chat de escritorio se pule todo lo que sea factible.
  - la salida de las herramientas, los diffs y el razonamiento se ven en la página y en el teléfono: «no hay ningun problema […] porque la app siempre ejecuta en mi red interna del tailscale»;
  - la terminal embebida se posterga: «lo de usar comandos con '!cmd' ya nos sirve para lo rapido»;
  - Git local sin stage ni commit, que siguen en `/flow-commit`: grafo, ramas, stash, descartar y worktrees;
  - UI generativa con tipos cerrados primero (tabla, checklist, formulario, kanban y gráfico); `html` y los diagramas quedan fuera;
  - el refactor del servidor se adelanta (RP376 va después de RP320), cada pantalla que necesita servidor tiene su fila de servidor delante, y el cambio de página deja `/legacy` antes de borrar `public/`.

## Reglas de la serie

1. **La maqueta v3 manda.** Cada pantalla hace lo que muestra su maqueta en `design/interfaz-v3/`. Lo que el v3 no dibuja espera a su maqueta v3.1 (RP355, RP378 o RP379) y no se inventa.
2. **Pantallas en inglés.** Las fichas y el roadmap siguen en español.
3. **La persona aprueba cada pantalla mirándola**, en escritorio y en el iPhone.
4. **Menos de 450 líneas por fila.** Si una fila crece, se parte antes de seguir.
5. **Zona crítica según `AGENTS.md`.** Token, Host y Origin, comandos en repos, borrar datos y escapar HTML siguen sus reglas: pruebas primero, abuso reproducido y verificación independiente.
6. **`public/` no se toca hasta RP375**, el cambio de página, y se borra en RP401.
7. **El detalle de cada fila vieja** vive en `git show 3fa4180:docs/ROADMAP.md`.
8. **El servidor va delante.** Una pantalla que necesita un endpoint nuevo depende de su fila de servidor; el tope de líneas se cuenta por fila.
9. **Stage y commit nunca salen del panel.** Los hace `/flow-commit`.

## Orden

- **Base (RP313 a RP320):** ADRs, higiene (Node 22, LF, Dependabot), la fuga de `e.message` en los 500, tipos por JSDoc, contrato de API, validador de entrada y errores con código.
- **Servidor (RP376, RP392, RP381, RP382 y RP321 a RP323):** partir el refactor, el módulo único de Git, el canal de contenido rico, el modelo de seis estados, los estados del roadmap en inglés y el registro del notificador.
- **`/next` y `web/` (RP324, RP325 y RP380):** el servidor sirve `web/dist` en `/next`, el esqueleto de `web/` y su CI.
- **Pantallas (RP326 a RP354):** tokens y componentes, shell, For you, repos, sesión (con RP383 y RP387), inspector, Review (servidor en RP274), PR & CI (servidor en RP275), iPhone, Rooms, Activity, Health, Settings, Ctrl K y PWA.
- **Maquetas v3.1 (RP355, RP378 y RP379):** chat; Git, Files y sesiones; For you, Rooms y el resto.
- **Chat pulido (RP358 a RP362 y RP384 a RP387):** herramientas agrupadas y sus tarjetas, / y @, imágenes, bandeja, menú, modelo y nivel de razonamiento, y fork.
- **UI generativa (RP388 a RP391):** estudio, servidor y paneles.
- **Git y sesiones (RP363 a RP370 y RP393 a RP400):** ramas, stashes, worktrees, sesiones, Clean up, grafo, crear y cambiar de rama, stash, descartar y crear worktree.
- **Resto (RP372 a RP374 y RP270 a RP273):** accesibilidad, Setup de la sala, Files, y las referencias y capturas del chat.
- **Cambio de página (RP375 y RP401):** `/` pasa a `web/` con `/legacy` de respaldo, y después se borra `public/`.

## Cobertura

Dónde quedó cada fila borrada por RP312.

| Fila vieja | Fila nueva |
| --- | --- |
| UI0a | RP326 |
| UI0b, UI0c | RP327 |
| UI0d | RP322 |
| UI0e, UI0f | obsoletas (se borra `public/` en RP375) |
| UI0g | RP351 y RP356 |
| UI1a | RP321 |
| UI1b | RP328 |
| UI1c | RP330 |
| UI1d | RP331 |
| UI1e | RP335 |
| UI1f | RP357 |
| UI2a | RP323 |
| UI2b | RP329 |
| UI2c | RP329 y RP356 |
| UI3a | RP331 y RP362 |
| UI3b | RP333 |
| UI3c | RP358 |
| UI3d | RP360 |
| UI3e | RP361 |
| UI3f | RP359 |
| UI4a, UI4b | RP337 |
| UI4c, UI4d | RP338 |
| UI5a | RP343 |
| UI5b | RP344 |
| UI5c | RP346 y RP373 |
| UI6a | RP353 |
| UI6b | RP348 |
| UI6c | RP349 |
| UI6d | RP340 a RP342 y RP347 |
| UI6e | RP353 y RP372 |
| UI7a | RP363 |
| UI7b | RP399 y RP364 |
| UI7c | RP365 |
| UI7d | RP366 |
| UI7e | RP367 |
| UI7f | RP368 |
| UI7g | RP400 y RP369 |
| UI7h | RP370 |
| UI8a | descartada en RP377 (la cubren RP364, RP365, RP366, RP367 y RP370) |
| UI8b | RP349 |
| RP222 | RP344 |
| RP241 | RP361 |
| F5 | RP349 |
| RP205 | descartada; su lección va en RP340 |

## Log

- **L1.** RP312 creó esta ficha el 2026-12-11 con las decisiones de la persona (S3): borró de la tabla la serie UI v1 y RP222, RP241, F5 y RP205, y escribió la serie RP313 a RP376, una fila por PR, en el orden de S1.
- **L2.** RP377 replanificó la serie el 2026-12-12 con las decisiones de la persona (S5): sumó RP378 a RP401, cambió 25 filas y sacó de la tabla RP263, RP293, RP350 y RP371. El detalle y el análisis están en `odd/tasks/RP377.md`.
