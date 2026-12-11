# Design system — repo-panel (v3, aprobado el 11-dic-2026)

Sistema de la página nueva (React, en `web/`). Lo aprobó la persona mirando las maquetas de `design/interfaz-v3/`: esqueleto `01`–`02`, escritorio `03`, iPhone `04`, Rooms `05`, Activity · Health · Settings `06` y estados `07`. Recorridos y gustos de la persona: `design/interfaz-v2/BRIEF.md` (§2, §5 y §6c).

La página actual (`public/style.css`) sigue con su paleta vieja hasta que la reemplace la nueva; no se mezclan.

- **Geist (Vercel)**: base de grises, tipografía y espaciado.
- **Linear**: sensación densa y calma, superficies apenas distintas, filas de 36 px, todo con teclado.
- **GitHub (Primer)**: colores de estados, insignias y botones.

## Colores

| Token | Oscuro (por defecto) | Claro | Uso |
|---|---|---|---|
| `--bg` | `#0a0a0a` | `#ffffff` | fondo del centro |
| `--bg-subtle` | `#111111` | `#fafafa` | riel, lista, inspector |
| `--surface` | `#161616` | `#ffffff` | tarjetas, compositor |
| `--hover` | `#1f1f1f` | `#f5f5f5` | hover y fila elegida |
| `--border` | `#262626` | `#ebebeb` | divisores |
| `--border-strong` | `#3a3a3a` | `#d4d4d4` | campos, compositor, permiso |
| `--fg` | `#ededed` | `#171717` | texto |
| `--fg-muted` | `#a1a1a1` | `#666666` | texto secundario |
| `--success` | `#3fb950` | `#1a7f37` | Ready, paso hecho, Open |
| `--btn-primary` | `#238636` (hover `#1f7a31`, más oscuro para que el texto blanco pase AA) | `#1a7f37` (hover `#1f883d`) | botón primario, texto blanco |
| `--accent` | `#4493f8` | `#0969da` | Working, marca activa del riel, foco, enlaces |
| `--attention` | `#d29922` | `#9a6700` | Needs you, paso en vuelo, contador del riel, anillo ≥ 80 % |
| `--danger` | `#f85149` | `#d1242f` | Failing, paso fallido, Deny / borrar (texto) |
| `--btn-danger` | `#da3633` | `#cf222e` | relleno del botón destructivo, solo dentro de la confirmación; texto blanco (4,61 y 5,36) |
| `--done` | `#ab7df8` | `#8250df` | Merged |
| `--room` | `#39c5cf` | `#1b7c83` | Room |
| `--idle` | `#8b949e` | `#6e7781` | Idle, pendiente |

## Componentes

- **Estados de repo**: forma + color + etiqueta (rombo Needs you, triángulo Failing, círculo Ready, anillo que gira Working, círculo hueco Idle, cuadrado Room). Forma de 14 px en línea, etiqueta de 13 px.
- **Insignias** (píldora, borde de 1 px en el color y texto del color, sin fondo lleno): Open verde, Draft gris, Merged violeta con ícono, Room teal, Auto gris, External gris.
- **Línea de entrega**: círculos unidos por una línea; tramo hecho verde. Hecho = check verde; actual = anillo verde con punto adentro (mismo verde que lo hecho; la forma dice que está en curso); en vuelo = anillo amarillo punteado con sub-estado («Received · 12 s»); falló = triángulo rojo con el motivo; pendiente = círculo gris punteado.
- **Botones** (32 px escritorio, 44 px teléfono, radio 6): primario verde con texto blanco, solo el próximo paso; secundario con borde `--border-strong`; ghost; «…»; destructivo con texto rojo (relleno solo dentro de la confirmación). Un botón apagado dice por qué debajo.
- **Riel**: ícono arriba y etiqueta abajo; contador en círculo ámbar; el destino elegido con fondo `--hover` y **barra azul de 3 px a la izquierda**. Abajo, anillos de uso con el número adentro y «5 h» / «7 d» debajo: azul normal, ámbar ≥ 80 %, rojo ≥ 95 %.
- **Filas** (Linear): 36 px de una línea o 52 px de dos, hover `--hover`, elegida `--hover` + foco azul con teclado.
- **Permiso**: borde `--border-strong` de 1 px, candado, comando exacto en mono, «Autopilot never answers permissions», sin botón primario.
- **Compositor** (como Claude / ChatGPT): caja `--surface` con borde `--border-strong`, radio 16, centrada, ancho máximo 760; textarea que crece; abajo a la izquierda `+` adjuntar, Steer/Queue, modelo; abajo a la derecha botón redondo de 32 px (enviar ↑, o Stop ■ mientras el agente trabaja). Encima y pegados, con el mismo estilo: la línea «Tasks 3/7 · Agents 2 · Jobs 1» y la tarjeta de pregunta del agente. Todo el bloque tiene **el mismo ancho**: lo de arriba lleva las esquinas redondeadas solo arriba y la caja pierde las suyas de arriba, así se lee como una sola pieza.

## Tipografía y medidas

- `system-ui, "Segoe UI", -apple-system, sans-serif`; mono `ui-monospace, "Cascadia Code", Consolas, monospace`.
- Escala 12 · 13 · 14 · 16 · 20 · 24; pesos 400 · 500 · 600; títulos con `letter-spacing: -0.01em`.
- Grilla de 4: 4 · 8 · 12 · 16 · 24 · 32. Radios 6 (controles) · 8 (tarjetas) · 12 (hojas) · 16 (compositor).
- Movimiento 120 ms / 200 ms `ease-out`; nada con `prefers-reduced-motion`.
