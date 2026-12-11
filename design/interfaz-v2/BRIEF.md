# Interfaz v2 — brief, arquitectura y sistema propuesto

> **Estado (11-dic-2026):** las maquetas `00`–`11` de esta carpeta se borraron. Lo aprobado está en `design/interfaz-v3/` (maquetas `01`–`07`) y el sistema en `design/system.md`, que manda sobre §6 y §6b. De este brief siguen vigentes los recorridos (§2), la arquitectura (§5) y los gustos de la persona (§6c).

Propuesta de diseño (10-dic-2026). No toca código ni el roadmap: las filas se escriben cuando la persona apruebe las maquetas y cierre flow-skills. Reemplaza la capa de diseño de `docs/DISENO-interfaz.html` (v1) y conserva su tesis (§1–§4). La página se implementará en React + TypeScript + Vite + TanStack Query + shadcn; el servidor sigue en Node.

## 1. Objetivo

- **Quién:** una sola persona que dirige varios agentes de código (sesiones de pi y Gentle Shell) en varios repos a la vez.
- **Para qué:** contestar en segundos **«¿qué me necesita ahora?»** y resolverlo sin salir de la pantalla: contestar al agente, mandar el `/flow-*` que toca, revisar, fusionar.
- **Dónde:** escritorio Windows (pantalla ancha, teclado, sesiones largas) y iPhone por Tailscale (alertas push, decisiones rápidas, una mano).
- **Éxito:** ninguna decisión espera sin que la persona lo sepa, y cada decisión se toma con el contexto justo en una o dos acciones.

La persona es el cuello de botella; los agentes, el piloto y la sala trabajan solos. La interfaz se ordena **por decisión, no por repo**.

## 2. Recorridos, por frecuencia

| # | Recorrido | Dónde pasa sobre todo |
|---|---|---|
| J1 | Ver qué me necesita (preguntas, CI rojo, listo para fusionar, para entregar) | For you · escritorio y iPhone |
| J2 | Contestar una pregunta o un permiso del agente | For you en línea, o el chat · iPhone sobre todo |
| J3 | Mandar el paso que toca (`/flow-next`, `/flow-ship`, `/flow-pr`, `/flow-base`, Fix CI) | Fila de For you o cabecera de la sesión |
| J4 | Hablar con la sesión: steer o cola, Stop, `!cmd`, imágenes | Repos › sesión |
| J5 | Revisar cambios (Committed y sin commitear, diff, comentar línea a línea) | Repos › inspector › Review |
| J6 | Aprobar una pantalla mirando sus capturas | Review › capturas · visor de imágenes |
| J7 | Fusionar un PR (o Re-run / Fix CI si está rojo) y volver a la base | PR & CI |
| J8 | Revisar lo que hizo el piloto (Confirm / Revert) y prenderlo o pausarlo | For you › Autopilot · cabecera |
| J9 | Operar una sala: aprobar el plan del día, órdenes, cola, trabas | Rooms |
| J10 | Mantenimiento: limpieza de ramas, stashes, worktrees y sesiones; salud; ajustes | Git, Health, Settings |

## 3. Principios

Heredados de v1 (siguen valiendo):
1. **Decisión antes que dato.** Lo primero que se ve es lo que espera a la persona.
2. **Un solo próximo paso por repo**, con un único botón primario por fila.
3. **Seis estados de repo** con forma y color (nunca solo color).
4. **El compositor nunca se bloquea**: si el agente trabaja, el mensaje va como Steer o Queue.
5. **Todo explicado sin hover**: un botón apagado dice por qué en texto visible.
6. **Consecuencia antes de lo irreversible**: se muestra el efecto; borrar pide escribir el nombre.

Nuevos en v2:
7. **El dato dice su edad.** Toda vista muestra si está al día, actualizando, vieja (con hace cuánto) o sin conexión. Nunca un número viejo que parece nuevo.
8. **Una acción mandada tiene estado propio**: Enviando → Recibida → Hecha / Falló, y el caso ambiguo («no sabemos si llegó») se dice tal cual, con qué hacer.
9. **Permiso ≠ pregunta.** Un permiso o consentimiento tiene otro aspecto (borde y ícono de candado), el piloto nunca lo contesta y nunca se aprueba en lote.
10. **Lo automático se ve.** Toda fila manejada por el piloto o por la sala lo muestra, con su modo y si está pausado y por qué.
11. **Legible y tocable**: texto mínimo 12 px, contraste AA, objetivos de 44 px en el teléfono y 32 px en escritorio.

## 4. Modelo de estado

**Estado del repo** (uno por repo, función pura del servidor):

| Estado | Forma | Significa |
|---|---|---|
| Needs you | rombo ámbar | hay una pregunta, un permiso o un informe del piloto esperando |
| Failing | triángulo rojo | CI rojo, conflicto de merge o sesión caída |
| Ready | círculo verde | listo para el paso de la persona: entregar o fusionar |
| Working | anillo azul que gira | un agente trabaja |
| Idle | círculo hueco gris | nada pendiente; puede tomar la siguiente tarea |
| Room | cuadrado teal | lo maneja una sala |

**Línea de entrega** (7 pasos, en la cabecera de la sesión y en la fila): Task · Code · Review · Ship · CI · Merge · Base. Cada paso: hecho, actual, en vuelo (acción mandada), falló, pendiente.

**Color de Merged:** violeta, como en GitHub. **Las salas pasan a teal**: así se resuelve el choque de v1 (violeta para salas y para Merged).

## 5. Arquitectura de información

### Destinos (riel izquierdo en escritorio, barra inferior en iPhone)

| Destino | Qué responde | Contenido |
|---|---|---|
| **For you** (inicio) | ¿Qué me necesita? | Decide now (preguntas, permisos, CI rojo, conflictos), Ready to ship / merge, Autopilot reports, Can start, Recently resolved. Se contesta en línea. |
| **Repos** | ¿Cómo va cada repo? | Lista por estado · sesión (chat) · inspector |
| **Rooms** | ¿Cómo va cada sala? | Plan del día con Approve all, Orders, Queue, Blockers, Log, Setup |
| **Activity** | ¿Qué pasó? | Línea de tiempo de avisos y resoluciones; standup |
| **Health** | ¿Anda todo? | Servidor, sesiones y procesos de pi, uso por proveedor, limpieza global |
| **Settings** | Ajustes | Repos y salas, notificaciones push, tema y densidad, acceso remoto |

Abajo del riel: los anillos de uso del plan (5 h y 7 d, por proveedor) y el punto de conexión del servidor (al día / reconectando / sin conexión). **Ctrl K** abre la paleta (ir a repo, mandar `/flow-*`, buscar sesión). `?` muestra los atajos.

### Repos: el espacio de trabajo

- **Lista** (izquierda, 300 px): filas de dos líneas agrupadas por estado, con forma de estado, nombre, rama, próximo paso en texto y una marca de piloto (`Auto`, `Auto · paused`) o de sala. Arriba: un solo buscador y filtros como chips.
- **Sesión** (centro): cabecera con nombre, sesión elegida (selector con sesiones propias y **externas** de Gentle Shell, marcadas `External`), modelo, contexto y costo, pastilla del piloto (Manual / Auto / Auto no-wait, pausa y motivo) y la línea de entrega con su único botón primario. Debajo, el chat. Sobre el compositor, una **bandeja plegable**: «Tasks 3/7 · Agents 2 · Jobs 1»; abierta muestra la lista de tareas del agente, los subagentes y los trabajos con Cancel. Las preguntas del agente aparecen como tarjeta encima del compositor (permiso con candado). Sesión externa: solo las acciones cerradas del feed, explicado en la cabecera.
- **Inspector** (derecha, 360 px, plegable): pestañas **Task · Review · PR & CI · Files · Git**, más Notes en el menú «…».
  - Task: fila del roadmap, criterios, dependencias.
  - Review: grupos **Committed** y **Uncommitted**, lista de archivos con filtro y «visto», diff con comentarios por línea, capturas de pantalla para aprobar, Request changes / Approve & `/flow-ship`.
  - PR & CI: estado del PR (Open, Draft, Merged violeta), checks, log del check rojo, Fix CI, Re-run, Merge con el método real y motivo si está bloqueado.
  - Git: ramas, stashes, worktrees y Clean up después del merge.
- **Visor de imágenes**: capa a pantalla completa con flechas y deslizar; se abre desde el chat, Review o Files.

### iPhone

Barra inferior: For you · Repos · Rooms · More (Activity, Health, Settings). Una zona a la vez: lista → sesión → inspector como hoja inferior. Las preguntas se contestan desde For you sin abrir el chat. Merge y borrar piden una hoja de confirmación con la consecuencia. Review en el teléfono: lista de archivos y diff de un archivo por vez; comentar con mantener apretada la línea.

### Estados transversales (mismo patrón en todas las vistas)

Cargando (esqueleto con la forma real, nunca spinner en blanco) · Vacío (qué significa y la acción que lo llena) · Sin resultados con filtro (y Clear filters) · Error de lectura (qué falló, Retry, el último dato bueno marcado como viejo) · Viejo (hace cuánto, Refresh) · Sin conexión / reconectando (banda arriba, acciones que escriben deshabilitadas con el motivo) · Token vencido o sesión remota cerrada (Sign in) · Acción en vuelo / ambigua.

## 6. Sistema propuesto (v2)

Propuesta para aceptar: **no reemplaza todavía `design/system.md`**, que describe la página actual. Pensado como tema de shadcn (variables CSS) más los tokens de estado.

### Colores — oscuro (por defecto)

| Token | Valor | Uso |
|---|---|---|
| `--background` | `#0b0d10` | fondo de la página |
| `--surface` | `#12151a` | columnas, tarjetas (`--card`) |
| `--surface-2` | `#181c22` | campos, menús, hover (`--popover`, `--input`) |
| `--border` | `#262b33` | bordes y divisores |
| `--foreground` | `#e6e9ee` | texto |
| `--muted-foreground` | `#9aa3ae` | texto secundario (metadatos, nunca el motivo de un estado) |
| `--primary` | `#2563eb` | botón primario (texto blanco) |
| `--ring` | `#60a5fa` | foco visible |
| `--destructive` | `#dc2626` | borrar, descartar |
| `--needs` | `#f59e0b` | Needs you |
| `--failing` | `#ef4444` | Failing |
| `--ready` | `#22c55e` | Ready |
| `--working` | `#60a5fa` | Working |
| `--idle` | `#8b94a0` | Idle |
| `--room` | `#2dd4bf` | Room y todo lo de salas |
| `--merged` | `#a78bfa` | PR fusionado |

### Colores — claro

`--background #ffffff` · `--surface #f7f8fa` · `--surface-2 #eef0f3` · `--border #e3e6ea` · `--foreground #0f1419` · `--muted-foreground #5b6470` · `--primary #2563eb` · `--ring #2563eb` · `--destructive #dc2626` · `--needs #b45309` · `--failing #dc2626` · `--ready #15803d` · `--working #2563eb` · `--idle #6b7280` · `--room #0f766e` · `--merged #7c3aed`.

### Tipografía

- Familia: `system-ui, "Segoe UI", -apple-system, sans-serif`; mono: `ui-monospace, "Cascadia Code", Consolas, monospace`.
- Escala: 12 (metadatos, mínimo absoluto) · 13 (listas densas, diff) · 14 (cuerpo) · 16 (títulos de sección) · 20 (título de pantalla) · 24 (solo vacíos y onboarding). Pesos 400, 500, 600.

### Espacio, forma y movimiento

- Espaciado en grilla de 4: 4 · 8 · 12 · 16 · 20 · 24 · 32.
- Radio: 6 (controles) · 8 (tarjetas) · 12 (hojas y diálogos).
- Alto de control: 32 en escritorio, 44 en el teléfono.
- Movimiento: 120 ms (hover, presionar) y 200 ms (paneles, hojas), `ease-out`; con `prefers-reduced-motion` no hay animación (el anillo de Working queda quieto con su forma).

## 6b. Dirección sobria (11-dic-2026)

Pedido de la persona: «demasiados botones y colores; más sobrio sin perder funcionalidad». Mismas funciones, menos ruido. Reglas, por encima de §6 donde choquen:

1. **Color solo con significado.** La interfaz es neutra (grises del tema). El color aparece en dos lugares: la forma chica del estado (8–10 px) y la confirmación destructiva. Nada de fondos teñidos, chips de color ni bordes de color; el texto del estado va en gris.
2. **Botones con el color de su acción, como GitHub (Primer).** Pedido de la persona (11-dic): el primario es **verde** (`--btn-primary` `#238636` oscuro / `#1a7f37` claro, texto blanco; contraste 4,63 y 5,08): Merge, `/flow-ship`, `/flow-next`, Fix CI, Answer. Lo destructivo es **rojo** (`--danger` `#f85149` oscuro / `#d1242f` claro), como texto o borde y relleno solo dentro de la confirmación. Todo lo demás es gris neutro. El azul queda para el foco y los enlaces; el violeta, para el estado Merged.
3. **Una acción visible por ítem:** el próximo paso. Lo demás va en un menú «…», en Ctrl K y en el teclado. En escritorio las acciones secundarias de una fila aparecen al seleccionarla o con foco de teclado (nunca solo con hover); en el teléfono viven en el detalle.
4. **Contadores como texto**, no como insignias de color: «3 waiting».
5. **Menos bordes:** separar con espacio y con un solo divisor fino; tarjetas solo donde agrupan una decisión.
6. **Lo excepcional sí se marca:** un permiso conserva su candado y su borde, el error conserva su forma roja, y un botón apagado sigue diciendo por qué. Sobrio no es esconder.
7. **Las notas «Por qué»** quedan ocultas por defecto, con un botón para verlas.

## 6c. Gustos de la persona (11-dic-2026, con capturas)

Referencias para la versión única; no se copian literal, se integran en un solo sistema.

1. **Estados de repo de `00`**: forma grande en tarjeta, versión en línea (forma 14 px + etiqueta 13 px) y las insignias (Open verde, Draft gris, Merged violeta, Room teal, Auto, External).
2. **Línea de entrega de `00`** (círculos unidos por una línea verde), con colores de GitHub: hecho **verde**, actual **azul**, en vuelo **amarillo** (como «in progress» de Actions), falló **rojo**, pendiente gris punteado.
3. **Riel lateral de `01`**: ícono arriba y etiqueta abajo, contador en círculo ámbar; el destino elegido lleva **marca activa azul** a la izquierda (no blanca).
4. **Uso del plan como anillos** en el riel: número adentro, «5 h» / «7 d» abajo; el color del anillo según el nivel (azul normal, ámbar alto).
5. **Botones con los colores de su acción**, como GitHub (ver §6b regla 2).
6. Le gustó más la versión con más color (`00`–`08`) que la sobria; de la sobria rescata algo, a definir.
7. **Estilo final: mezcla de tres fuentes** en un solo sistema. De **Linear**: densidad calma, superficies apenas distintas, todo con teclado, Ctrl K. De **Vercel Geist**: tipografía, escala de grises y espaciado. De **GitHub (Primer)**: colores de estado y de botones.
8. **Compositor como el de las IA conocidas** (Claude, ChatGPT, Gemini): caja redondeada al pie del chat, centrada, texto que crece; abajo, a la izquierda, adjuntar y las opciones (Steer/Queue, modelo); a la derecha, el botón de enviar redondo que pasa a Stop mientras el agente trabaja. Lo propio de repo-panel (bandeja Tasks/Agents/Jobs, pregunta del agente) va pegado arriba de la caja, con el mismo estilo.
9. **Estructura antes que estilo**: primero un esqueleto en grises (wireframe) para aprobar la distribución; después se le aplica el estilo.

## 7. Maquetas

| Archivo | Qué muestra |
|---|---|
| `00-sistema.html` | El sistema propuesto: colores oscuro y claro, estados, tipografía, componentes base |
| `01-for-you.html` | For you en escritorio, con preguntas en línea, permiso, piloto y sala |
| `02-repos-tres-columnas.html` | Repos, dirección A: lista · sesión · inspector siempre visibles |
| `03-repos-foco.html` | Repos, dirección B: la sesión manda; lista e inspector se pliegan |
| `04-review-pr-ci.html` | Review de un PR grande y PR & CI con check rojo y Merge |
| `05-rooms.html` | Rooms: plan del día, órdenes, cola, trabas y log |
| `06-estados.html` | Catálogo de estados transversales y de acción en vuelo |
| `07-health-activity-settings.html` | Health, Activity, Settings y la paleta Ctrl K |
| `08-iphone.html` | iPhone: For you, sesión, hoja del inspector, Rooms, Review y confirmar Merge |
| `09-sistema-sobrio.html` | El sistema con la dirección sobria (§6b) |
| `10-for-you-sobrio.html` | For you sobrio: mismas funciones que `01` |
| `11-repos-sobrio.html` | Repos sobrio: mismas funciones que `02` y `03` |
