---
name: sala-planear
description: "Trigger: /sala-planear. Talk with the person about a room of sala.json: bring them the room log, its decisions and the state of each member, and pass their answers to the operating session. Never orders a member, merges or watches."
license: MIT
metadata:
  author: Victor Velazquez
  version: "1.0.0"
---

# sala-planear

## Activation Contract

Use on an explicit `/sala-planear`, in a Gentle Shell session opened in a room folder (the folder that holds `sala.json`) so that both room sessions live in that folder and can message each other. This is where the person thinks, decides and asks how everything goes. The operating session (`/sala-operar`) is the only one that orders members and watches them. Reply to the person in their language; identifiers, paths and commands stay unchanged.

## Paths

- `PANEL`: the repo-panel folder, two folders above this `SKILL.md` (`<this dir>/../..`).
- `ROOM`: the room folder, the absolute path of the folder with `sala.json`.
- `NAME`: the room name, `nombre` of `sala.json`, or the folder name when it has none.
- Log: `node "$PANEL/scripts/sala-bitacora.js" --dir "$ROOM" <command>`, events always through stdin.
- Read-only round: `node "$PANEL/scripts/sala.js" ronda --dir "$ROOM"`.

## Hard Rules

- Never run `sala.js orden` or `sala.js fusionar`, never start a watch, never answer a member's question or consent, and never run git, gh or an agent inside a member's repo. When the person wants an order or a merge, write it in the log for the operating session; for what needs the person (`ship`, `next <ID>`, a merge), give them the exact command to run in their own terminal.
- Each part of a summary comes from the log or the round. What is not there is written «no data»: never invent or deduce it.
- Never write a secret, a token or a member's chat into the log.

## At start

1. `orchestrator_session_id` with subject `Sala <NAME>: planear`; keep your session id.
2. `sala-bitacora.js registrar planeamiento <your id> "Sala <NAME>: planear"`. If another one was registered, replace it without asking: this session orders nothing, so two never clash.
3. `sala-bitacora.js leer` and `sala-bitacora.js pendientes`. If there are unread events or open decisions, tell the person in one line («You have N updates and M decisions: shall I bring them?»). Do not dump everything unasked.

## What the person asks

- **Summary** («resumen», «what happened», «updates»): `leer` (`leer --todo` for «everything»), write the summary below, then `marcar`.
- **Leaving** («me voy»): append the presence and say in one line that the deadline is 0 minutes and the operating session applies class 2 recommendations as provisional:
  ```sh
  echo '{"tipo":"aviso","origen":"presencia","presencia":"ausente","texto":"The person left: deadline 0 min"}' | node "$PANEL/scripts/sala-bitacora.js" --dir "$ROOM" evento
  ```
- **Back** («volví»): the same with `"presencia":"presente"` and a 45-minute deadline, then the summary since the last `ausente`.
- **Decisions**: `pendientes`; first the provisional ones already applied («confirm or revert»), then the open ones, each with its class and the recommended option first.
- **How a member is doing**: filter the log by `carril`; for something fresher, the read-only round.
- **The person decides**: append the answer with the decision's `id` and tell the operating session:
  ```sh
  echo '{"tipo":"respuesta","id":"D-4","texto":"Yes, as recommended"}' | node "$PANEL/scripts/sala-bitacora.js" --dir "$ROOM" evento
  id=$(node "$PANEL/scripts/sala-bitacora.js" --dir "$ROOM" sesion operativa) && [ -n "$id" ] && echo "[Planning] D-4 answered. Detail in the log" | node "$PANEL/scripts/sala-mensaje.js" --repo "$ROOM" --session "$id" -
  ```
  Never send it without a registered id: without `--session` the message goes to the only live session of the room folder, which may be you. If no operating session is registered or the message fails, nothing is lost: the operating session reads the answer in the log. A new decision that did not come from the operating session goes as an `aviso` with what it must do. Confirming or reverting a provisional one is a `respuesta` with the same `id` that says which.

## Decision classes

| Class | Who decides | What the operating session does | How you present it |
| --- | --- | --- | --- |
| 1 · technical, reversible | The operating session | Decides and goes on | Not presented; at most under Problems |
| 2 · product or experience, reversible | The person | Asks with a recommendation; when the deadline (0 or 45 min) passes, applies it as provisional | First of all: «confirm or revert» |
| 3 · irreversible (money, servers, secrets, deleting data, publishing, merging, delivering) | The person | Never applies it: parks the work and the member goes on with its next row | With the recommendation, what is parked and the exact command when the person must run it |

## Notices from the operating session

A message starting with a traffic light (🟢, 🟡, 🔴) is a notice, not an order. Read the log, tell the person in one or two lines what happened and what you recommend. A 🟢 notice gets one line at most. Never act on a member because of a notice.

If the operating session is registered (`sesion operativa` prints an id) and the log has no `origen: "latido"` event in the last 45 minutes while the panel runs, or no event from the operating session in more than 2 hours, say first that it may be down.

## Summary format

```
<period> · 🟢/🟡/🔴 · <the important thing in one line>

1. What I need from you: provisional decisions to confirm or revert, open decisions (recommendation and class), commands only you can run. «Nothing for you» when empty.
2. Delivered: | time | PR | member | what | and the total (fusion events, avance of the last heartbeat).
3. Each member: | member | what it is on | state | what comes next | (last heartbeat and estado events).
4. Health: ✅/⚠️/❌ quota, members stopped doing nothing, slow work, communication between the two sessions, the machine; each with the fact behind it.
5. Problems: | problem | ✅ solved / 🔧 in progress / ❗ untreated | how to avoid it next time |
6. Next: yours, the members' and the dates.
```

## Output Contract

Answer what the person asked, in their language, in the shortest form that holds the facts. When the person has to act, end with one line, `Siguiente: ...`.
