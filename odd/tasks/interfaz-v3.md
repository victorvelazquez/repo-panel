# Interfaz v3 de repo-panel (RP313 a RP376)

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

## Reglas de la serie

1. **La maqueta v3 manda.** Cada pantalla hace lo que muestra su maqueta en `design/interfaz-v3/`. Lo que el v3 no dibuja espera a RP355 (maquetas v3.1) y no se inventa.
2. **Pantallas en inglés.** Las fichas y el roadmap siguen en español.
3. **La persona aprueba cada pantalla mirándola**, en escritorio y en el iPhone.
4. **Menos de 450 líneas por fila.** Si una fila crece, se parte antes de seguir.
5. **Zona crítica según `AGENTS.md`.** Token, Host y Origin, comandos en repos, borrar datos y escapar HTML siguen sus reglas: pruebas primero, abuso reproducido y verificación independiente.
6. **`public/` no se toca hasta RP375**, el cambio de página.
7. **El detalle de cada fila vieja** vive en `git show 3fa4180:docs/ROADMAP.md`.

## Orden

- **Base (RP313 a RP320):** ADRs, higiene (Node 22, LF, Dependabot), la fuga de `e.message` en los 500, tipos por JSDoc, contrato de API, validador de entrada y errores con código.
- **Servidor (RP321 a RP323):** modelo de seis estados, estados del roadmap en inglés y registro del notificador.
- **`/next` y `web/` (RP324 a RP325):** el servidor sirve `web/dist` en `/next` y el esqueleto de `web/`.
- **Pantallas (RP326 a RP354):** tokens y componentes, shell, For you, repos, sesión, inspector, Review, PR & CI, iPhone, Rooms, Activity, Health, Settings, Ctrl K y PWA.
- **v3.1 (RP355 a RP374):** las maquetas de lo que el v3 no dibuja (RP355) y las filas que las implementan.
- **Cambio de página (RP375):** `/` pasa a `web/` y se borra `public/`.
- **Refactor (RP376):** partir el refactor del servidor en filas de un PR cada una.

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
| UI7b | RP364 |
| UI7c | RP365 |
| UI7d | RP366 |
| UI7e | RP367 |
| UI7f | RP368 |
| UI7g | RP369 |
| UI7h | RP370 |
| UI8a | RP350 y RP371 |
| UI8b | RP349 |
| RP222 | RP344 |
| RP241 | RP361 |
| F5 | RP349 |
| RP205 | descartada; su lección va en RP340 |

## Log

- **L1.** RP312 creó esta ficha el 2026-12-11 con las decisiones de la persona (S3): borró de la tabla la serie UI v1 y RP222, RP241, F5 y RP205, y escribió la serie RP313 a RP376, una fila por PR, en el orden de S1.
