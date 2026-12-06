# Sala integrada en repo-panel y orden nuevo de lo pendiente

Replanteo aprobado por la persona el 2026-12-01. Cierra RP255, invertida: sala-kit quedó archivado y el panel absorbe sus partes útiles. Rama base: main. Una tarea = un PR.

## Specs

- **S1. Objetivo.** «lo que queremos lograr es que la funcionalidad de la sala sea algo integral de repo-panel y también se pueda usar en cualquier repos sin depender de repo-panel, que pueda seguir funcionado igual solamente con las sesiones de gentle-shell.»
- **S2. Super-yolo.** «a veces perdemos el estado de super-yolo y la sesión vuelve a estado normal y eso nos afecta con los avances cuando nos hace preguntas.»
- **S3. Comunicación.** «muchas veces falla la comunicación y se tiene que recurrir a escribir en la bitácora y esperar que la sesión de operativa lo lea con el tiempo.»
- **S4. Consumo.** «lo que se pueda se debe hacer mecánicamente y no con agentes. pero lo razonable y no perder funcionalidad.»
- **S5. Nombres.** «`/sala-operar` (ordena, fusiona y vigila) y `/sala-planear` (conversa con vos) me gustan muchos.»
- **S6. Varias sesiones por repo.** «podemos dejar nomas si es mucho trabajo.»
- **S7. Scripts.** «debemos limpiar todos los scripts que no sean necesarios si llegamos a poder hacer ciertas cosas con las funcionalidades de gentle shell desktop.»
- **S8. Lista de tareas de la sesión.** «podríamos hacer que la Lista de tareas (todo) de la sesión se muestre en el chat o algún otro lugar que te parezca mejor?»
- **S9. Orden.** «reordena totalmente la lista de a implementar en repo-panel […] quiero empezar ya con las implementaciones en orden correcto y acompañar directamente con el roadmap de repo-panel los avances.»

## Arquitectura

| Capa | Qué tiene | Dónde corre |
| --- | --- | --- |
| 1. Transporte | Leer el estado de una sesión y mandarle acciones. Dos adaptadores con la misma interfaz: feed (archivos) y RPC (sesiones que hospeda el panel) | Módulo sin dependencias del servidor |
| 2. Núcleo de sala | Miembros y carriles, atención, vigilancia sin modelo, bitácora, clases de autoridad, veredicto, plan en olas, pausa | El mismo módulo; el servidor lo importa y una CLI lo expone |
| 3. Rol | Skills genéricas `/sala-operar` y `/sala-planear`; lo propio de cada proyecto queda en la carpeta de la sala | Cualquier sesión de Gentle Shell |
| 4. Pantalla | Rooms, órdenes con aprobación, registro, For you | Solo repo-panel |

El núcleo vive en una carpeta de este repo, sin dependencias del servidor. No es un repo aparte.

## Regla de consumo (S4)

Lo que no pide criterio corre en código, sin modelo. El modelo se despierta solo cuando hay algo que decidir y recibe un informe corto ya armado.

| Sin modelo | Con modelo |
| --- | --- |
| Leer el estado de sesiones, PR y CI | Elegir la tarea siguiente |
| Detectar pregunta, fin de turno, límite, PR en verde | Revisar un plan y decidir sus dudas |
| Entregar la orden que ya estaba en cola | Contestar preguntas de opciones de un miembro |
| Base después de fusionar, puerta de ciclo | Revisar una entrega antes de fusionar |
| Reponer el modo de permisos, abrir la sesión antes de la orden | Clasificar una decisión y redactar la orden |
| Veredicto, bitácora, latido, resúmenes | Conversar con la persona |

## Lo que se sabe de Gentle Shell 5.1.0 (leído del tag `v5.1.0`, sin probar acá)

- **Feed** (`docs/desktop-feed.md`): cada sesión interactiva de primer nivel publica `<agentDir>/desktop/sessions/<sessionId>.json` (`gentle-shell.desktop-feed/v1`) con identidad, proyecto, modelo, contexto, costo, uso, permiso, todo, cambios, agentes, trabajos, actividad, pregunta abierta y comandos. `agentDir` es `~/.gentle-shell/agent` o `~/.pi/agent`.
- **Acciones** (`gentle-shell.desktop-action/v1`): un archivo en `<agentDir>/desktop/inbox/<session>/<id>.json`; la respuesta queda en `outbox`. Tipos: `send_prompt`, `answer_question`, `set_permission_mode`, `abort_turn`, `cancel_job`, `cancel_subagent`, `refresh_usage`, `apply_profile`. Un archivo de más de 60 s se rechaza (`stale`).
- **Límites:** `send_prompt` no acepta comandos de extensión ni líneas de shell (`terminal_command`) y se rechaza con una pregunta abierta (`question_open`); nunca cuenta como consentimiento. Subir el modo se rechaza mientras la sesión trabaja (`escalation_while_busy`). Consentimientos y preguntas múltiples, solo en la terminal.
- **RPC** (`docs/desktop-rpc.md`): con `GENTLE_SHELL_INTERACTIVE_HOST=1` y `--mode rpc`, `/gentle:desktop` ofrece `get_permission_mode`, `set_permission_mode`, `get_snapshot` con `sections`, `list_jobs`, `cancel_job`, `list_subagents`, `cancel_subagent`, `apply_profile`, entre otros, y los eventos `permission_mode_changed` y `session_snapshot`.
- **Modo de permisos** (`lib/yolo-session-policy.ts`, `docs/permission-modes.md`): una sesión nueva toma el modo de `permission-mode.json`. En cada herramienta vuelve a capturar la identidad (sesión, carpeta y `git rev-parse --git-common-dir` con tope de 5 s); si falla o no coincide, pasa a `normal`, y como el id ya fue visto no vuelve a aplicar el guardado. Un reload también lo revoca.

## Qué se trae de sala-kit (`C:\Users\victor\Developer\Tools\sala-kit`, archivado)

| Qué | De dónde | Para qué fila |
| --- | --- | --- |
| Adaptador del feed | `src/feed.js`, `contrato/feed-v1/` | RP257 |
| Veredicto sin modelo | `src/veredicto.js` | RP249 |
| Plan en olas y carriles | `src/plan.js`, `src/proximo.js` | RP256, P8 |
| Pausa y registro de órdenes | `src/pausa.js`, `src/enviar.js` | RP221 |
| Contrato fijado de Gentle Shell | `contrato/gentle-shell.json` | RP257 |

No se trae: el transporte por Orca, el instalador, `sala init` ni los bloques de miembro.

## Qué se trae de upen-ceo (`.agents/skills/direccion*`)

`bitacora.mjs` (RP285), `latido.mjs` y el resumen de `vigia.mjs` (RP286), la vigilancia que despierta solo con algo nuevo (RP223), las clases de decisión 1, 2 y 3 con el plazo por presencia (RP221b) y las tres skills (RP287). Cada fila dice en sus notas qué script de upen-ceo deja sin uso al cerrarse; retirarlo es trabajo de upen-ceo.

## Orden (el de la tabla y el de `siguiente`)

- **A. Destrabar:** RP277, RP279, RP280, P2, RP281, RP282, RP283, F3b.
- **B. La sala dentro del panel:** RP257, RP284, RP259, RP260, RP221, RP221b, RP285, RP244, RP229, RP223, RP286, RP287, RP248, RP256, RP247, RP249, RP250, RP251, RP225.
- **C. Defectos de uso:** P1, P4, P3, P5, P6, P7, P8, RP289, RP290, RP291, RP292, RP276.
- **D. Interfaz:** UI0a a UI0g, UI1a a UI1f, UI2a a UI2c, UI3a a UI3f con RP242, RP263, RP293 y RP258, UI5a, UI5c, UI5b, UI4, UI7, UI6, UI8, RP270 a RP275.
- **E. Para después:** RP261, RP262, RP243, RP265, RP294. Postergada: RP295.

## Hallazgos

1. RP247, RP249, RP250, RP251 y RP225 dependen de UI5b (dependencias anteriores a este replanteo, sin tocar): aunque están en el grupo B, `siguiente` las toma después de esa pantalla. Si conviene adelantarlas, la persona decide qué dependencia se quita.
2. La causa de la caída de super-yolo no está reproducida. RP279 repone el modo sea cual sea la causa, y su registro es lo que la va a confirmar.
3. Los datos de la bitácora de upen-ceo (191 latidos del 26-nov al 1-dic) muestran sesiones abiertas quietas la mitad de las muestras y 33 rachas de 30 minutos o más; 101 de las 142 muestras quietas tenían un PR abierto en el remoto del ERP. Es una estimación (una foto cada 30 minutos).
4. No se comprobó la instalación local de Gentle Shell ni se corrieron pruebas para este replanteo.
5. RP280 (A3) cerrada el 2026-12-01: la causa del `pr-green` falso era que un PR sin checks todavía (CI sin arrancar) contaba como listo; la atribución al clon ya era correcta. El `ready` de la fusión no cambió: un repo sin CI se sigue pudiendo fusionar. Falta la verificación independiente antes de fusionar.

## Piloto automático (RP296 a RP298, pedido urgente del 2026-12-01)

- **S10.** «este mismo repo de repo-panel quisiera que haga todo el ciclo de implementación en automático, que entregue todo solo sin preguntar nada y después de confirmar el merge y volviendo a base que ya siga con la siguiente tarea.»
- **S11.** «Como podríamos hacer que eso sea una funcionalidad activable y desactivable tanto en repos individuales y en salas? para que no solo dependa del mensaje del chat? que tenga un boton o swicht en el chat?»
- **S12. Pantallas.** La persona eligió que una tarea que toca pantallas deje el PR abierto y el ciclo siga con la siguiente fila que no dependa de ella.
- **S13. Sin tope de tareas.** «prefiero sin topo de cantidad de tareas. solo debemos tener una opción de pedir un informe o resumen de lo que sucedió desde activar automático hasta desactivar.»
- **S14. Consumo.** «dejemos como lo recomiendas»: al 90 % de la ventana de 5 h no frena; no empieza una tarea ni una entrega nueva, termina lo que está en curso y retoma solo al reiniciarse la ventana.

Cómo trabaja hoy la sala de upen-ceo, que es el modelo: la presencia (`ausente` da plazo 0, `presente` da 45 minutos) se anota en la bitácora; la clase 1 se decide sola, la clase 2 se aplica como provisoria con la recomendación al vencer el plazo, y la clase 3 se estaciona. Al volver se confirman o se revierten las provisorias.

## Cerradas

- **RP285 (B3), 2026-12-06.** `siguiente` la propuso con dos condiciones sin cumplir: es zona crítica (toca el registro de órdenes de RP221) y su tamaño no estaba medido; la persona eligió empezarla. Hecho: `server/bitacora.js`, sin dependencias del servidor, con el formato de `bitacora.mjs` (`reportes/<día>.jsonl`, `sesiones.json`, la marca de leído, las decisiones pendientes, la presencia con su plazo y el arranque) más el tipo `orden`; la hora es siempre la del registro (un `hora` del que llama se ignora). El panel guarda la bitácora de cada sala en `bitacora/<sala>/` junto a `config.json`, nunca en otro repo; `room-orders.jsonl` sigue igual porque de ahí sale el tope diario, y cada línea suya se copia a la bitácora sin el brief. La línea `sending` falla cerrada: si no se puede escribir, la orden se rechaza con `bitacora` y no sale. CLI `scripts/sala-bitacora.js` con `--sala <nombre>` o `BITACORA_ESTADO` (lee la bitácora de upen-ceo tal como está). Pruebas: 11 en `test/rp285-room-log.test.js`, vistas fallar primero; RP221 y RP221b siguen en 25 de 25; simulación de CRLF 36 de 36; mutación: el envío sin bitácora, la hora atrasada y el nombre `..` dan fallo, el control no. Falta su verificación independiente.
- **RP284 (B1b, S3), 2026-12-04.** `siguiente` la propuso con dos condiciones sin cumplir: había decisiones abiertas y es zona crítica. La persona eligió las tres recomendaciones: (1) una CLI del núcleo que no necesita el panel (S1), (2) reintento ante `question_open` cada 5 s hasta 2 minutos y (3) todo por el feed, también para una sesión que hospeda el panel. Hecho: `sendPrompt` en `server/desktopaction.js` y `scripts/sala-mensaje.js`. Cada reintento es una acción nueva (un archivo vence a los 60 s), y cualquier otro rechazo termina al instante, así que una línea de shell o un comando de extensión nunca se mandan dos veces. Pruebas: `test/rp284-feed-message.test.js` (17, vistas fallar primero). Mutación 9 de 9, CRLF simulado 13 de 13 y suite completa con una sola falla, la de `rp150-autofetch`, que es de tiempos. La verificación independiente bloqueó B1: la CLI salía con 1 cuando el panel rechazaba antes de escribir; ahora `attempts` cuenta las acciones que llegaron a la bandeja y con 0 sale con 2. Se corrigieron también A1 y A4 (argumentos); A2 (un id con caracteres invisibles da `no_session`) y A3 (el peor caso es de unos 130 s) quedan anotados. La segunda ronda aprobó con notas. Falta: comprobar con una sesión real hospedada por el panel que publica su bandeja en el feed; si no la publica, `sala-mensaje.js` contesta `no_session` y hay que decidir el camino.
- **RP297b (S13), 2026-12-03.** `siguiente` propuso RP297b con dos condiciones sin cumplir: había decisiones abiertas y es zona crítica de riesgo alto. La persona aceptó las tres recomendaciones: (1) un texto fijo armado por el servidor, «Corrección del piloto: en la pregunta "<pregunta>", la respuesta "<vieja>" fue provisoria; la persona eligió "<otra>". Si algo dependía de la respuesta vieja, deshacelo.», con los tres textos entre comillas JSON (una sola línea, sin salida de las comillas); con más de dos opciones, la persona elige cuál en el informe; (2) si la tarea ya se entregó (una entrada `pr`, `merged` o `parked` de su unidad después de la decisión), la reversión solo se anota y no se manda nada; (3) si la sesión no está viva (`closed` o `starting`), 409 y no se anota nada. Hecho: `POST /api/autopilot/revert` (`revertDecision` en `server/autopilot.js`) manda la corrección como followUp y recién después anota `reverted`; rechaza lo que no es una decisión provisoria de ese repo (404), una opción que no es otra de la pregunta (400) y una decisión ya confirmada, ya revertida o que se está revirtiendo (409, así que dos clics a la vez mandan una sola corrección). `markSeen` también rechaza una decisión revertida. `lib.autopilotReport` suma `reverted: { at, option, delivered }`. El informe tiene un botón «Revert to …» por cada otra opción. Pruebas: `test/rp297b-autopilot-revert.test.js` (11, escritas primero y vistas fallar, con los abusos: no provisoria, otro repo, ya revertida, ya confirmada, texto que intenta salirse de las comillas y dos reversiones a la vez). Suite 4309: 4305 pasan, 0 fallan, 4 omitidas. Con CRLF simulado fallan 9: las 8 de autostart y tray, que fallan igual en `main`, y la h7 de `rpc1a-runtime`, que pasa 3 de 3 sola con CRLF (es de tiempos con la máquina cargada). Mutación: 13 de 13 garantías atrapadas. Falta: la verificación independiente (esta sesión no podía delegar) y que la persona apruebe la pantalla.
- **RP297a (S13), 2026-12-03.** `siguiente` propuso RP297; la persona eligió partirla (adjust_task): «revertir» manda un mensaje a una sesión viva (zona crítica) y pasa a RP297b. Hecho: `POST /api/autopilot` anota cada modo en `autopilot-log.jsonl` (entrada `mode`); `lib.autopilotReport` pliega el registro en el último período (empieza al prender desde apagado, o en la primera entrada de un registro anterior, y termina al apagar): filas tomadas, PR, provisorias, estacionadas, frenos, errores (solo el tipo, nunca el texto) y esperas por consumo. `GET /api/autopilot/report` lo sirve y `POST /api/autopilot/seen` solo anota `seen` (404 si no es una provisoria de ese repo, 409 si ya se confirmó; el registro no cambia). En pantalla, el botón Report del interruptor y apagar el piloto abren el diálogo. Pruebas: `test/rp297a-autopilot-report.test.js`, 8 de 8, vistas fallar antes. Falta que la persona apruebe la pantalla.
- **RP283 (A4, parte 3), 2026-12-01.** Antes, el motivo de un arranque fallido (504 por tiempo agotado o 502 con la categoría) solo le llegaba a quien pidió el arranque. Ahora queda en la sesión como `startFailed` { cause, at }, con `timeout`, una categoría de `CAUSES` o null, y nunca el texto de pi. `GET /api/attention` lo muestra como `session-start-failed`, antes de `session-dead`. La marca se borra al arrancar el repo de nuevo, y no se pone si la persona cierra la sesión mientras pi sigue arrancando (si pi ya terminó, cerrar no cambia nada y la falla queda). Con el alcance por defecto (sin `?room=` ni `attentionRepos`), un repo con solo un arranque fallido también entra en la atención. Solo deja la marca el último arranque del repo (`latest`, con un número de arranque), si no lo cerró la persona ni hubo un `closeAll` (la época). Pruebas: `test/rp283-start-failed.test.js` (13, tres con el cliente real de `server/rpc.js`). Suite 4156: 4152 pasan, 0 fallan, 4 omitidas; con CRLF simulado fallan solo las 8 de autostart y tray, que fallan igual en `main`. Mutación: 9 de 9 garantías atrapadas. Verificación independiente aprobada en la quinta vuelta, también con un GET /api/attention real. Antes encontró tres agujeros, corregidos con su prueba: con el alcance por defecto (sin `?room=` ni `attentionRepos`), el filtro de `collect` dejaba afuera un repo cuya única señal era el arranque fallido; y además estos dos: con el cliente real, `onExit` corre antes de que `start()` falle y saca la entrada de `live`, así que la marca nunca se escribía; y un arranque viejo que todavía leía su causa dejaba una marca vieja después de que un arranque más nuevo hubiera arrancado y terminado.
- **RP281 (A4, parte 1), 2026-12-01.** Reproducida con pruebas: la sesión muerta por sí sola deja `states` en `closed`, pero seguía adoptada, y `start` con `new:true` daba 409 por la regla de RP99. La persona eligió «solo bloquea una sesión viva o arrancando»: ahora la sesión nueva arranca y toma la adopción (`replaceAdopted`) solo cuando quedó arriba; si falla al arrancar, la adopción vieja no cambia. Pruebas: `test/rp281-limit-session.test.js` y h6 y r3 de `test/rp99-sessions-list.test.js` reescritas. Suite 4139/0/4, CRLF simulado y mutación 4 de 4. Pendiente: la verificación independiente de la zona crítica y quitar el rodeo de RP-17 en `panel.sh say` de upen-ceo.
- **RP282 (A4, parte 2), 2026-12-01.** pi guarda el límite como el texto del turno que falla (`stopReason: error`): «You've hit your session limit · resets 4:10pm (America/Asuncion)»; el `errorMessage` sigue sin leerse. `lib.limitResetAt` lo pasa a la primera hora así después del mensaje, en la zona que nombra o en la local. `GET /api/attention` suma `session-limit` (`resetsAt`, reemplaza `waiting`, `idle-no-order` y `session-dead` hasta el reinicio) y `turn-failed` (sin el texto del fallo). El host no entrega la cola guardada mientras dura el límite, ni con `queue-confirm`, y la reintenta sola a la hora del reinicio más un minuto. La persona eligió «solo sesión viva»: si la sesión murió, la cola espera a que alguien la abra. Pruebas: `test/rp282-limit-hold.test.js` (8, con el abuso primero). Suite 4150 (4146 pasan, 0 fallan, 4 saltadas), CRLF simulado 72 de 73 (una saltada) y mutación 13 de 13. Verificación independiente (2026-12-01): pasa con notas. Se corrigió A2 (el minuto de más no se aplicaba en el servidor: `limitOf` suma una gracia y el servidor pasa 60 s; prueba rp282-k). Quedan: A1, un mensaje escrito durante la espera sale antes que la cola guardada (pi lo rechaza por el mismo límite; decide la persona); A3, ya existía: un `compaction_end` llama a `deliver` antes de limpiar `compacting` y la cola espera al siguiente idle; A5, tras reiniciar el panel una sesión cerrada sin `ended` no muestra su límite; A6, el `clearTimeout` de `stop()` no tiene prueba propia (lo cubren las guardas de `deliver`). Pendiente: retirar `vigia.mjs limites` de upen-ceo.
- **S15. Sesión nueva por tarea.** Pregunta de la persona del 2026-12-02: «ese piloto automático podrá también iniciar una sesión nueva con /new cuando llegue al limite de 150.000 tokens de ventana de contexto como lo hacemos con sala?». Decidido: sesión nueva al cerrar cada tarea, sin umbral. Motivo: el contexto se vuelve a mandar en cada paso, así que el historial de la tarea anterior se paga decenas de veces; los tokens del arranque se pagan igual en los dos casos.
