# P8c — Retry /flow-ship tras una entrega cortada

Estado: cerrada el 2026-12-10. Pedido RP-2 de Dirección (`upen-ceo/estrategia/MEJORAS-REPO-PANEL.md`). Zona crítica: el botón manda una orden `/flow-*`.

## Causa
Tras un `/flow-ship` cortado en el commit, la sesión suele dejar `needs-input` o `blocked` en `.panel/state.json`. Por eso:
- `commitAllowed` (`public/view.js`) ocultaba el botón aunque la página supiera que el envío anterior había fallado (`retry`).
- El servidor arma la fila sin ese veredicto, así que le daba el tipo `waiting` o `manual`. La tarjeta del Resumen mostraba entonces «Check» o «Fix», que abren el chat, y el chat dejaba el lugar de `/flow-ship` sin botón.

## Cambio
- Con `retry`, una nota `needs-input` o `blocked` de `commitAllowed` ya no oculta el botón de commit. `flowButtons` marca el botón con `retry: true`.
- Los frenos en vivo siguen iguales: sesión ocupada o preguntando, otra orden en curso, trabajos en segundo plano, período de calma y comando no cargado. Un `working` declarado sigue ocultándolo.
- `actionMenu` (el chat) pone el reintento en el lugar de `/flow-ship`, sea cual sea el tipo de la fila. `actionButton` (la tarjeta del Resumen) lo muestra en vez de «Check» o «Fix». «Answer» sigue teniendo prioridad.
- Decisión: un `/flow-commit` cortado también ofrece el reintento, porque su etiqueta «Retry» ya existía. Lo que manda es la entrega normal, con un clic de la persona.

## Verificación
- `test/p8c-retry-ship.test.js`: lo vi fallar primero (4 de 6 fallaban). Hoy pasa 7 de 7, con pruebas del abuso.
- Simulación de CRLF: 0 fallas. Mutación corta: 6 mutaciones, todas detectadas.
- Suite completa en local.
- Verificación independiente: PASS. Su prueba propuesta para `running`, `jobs`, `missing` y el período de calma quedó agregada.
- La pantalla la aprueba la persona mirándola.
