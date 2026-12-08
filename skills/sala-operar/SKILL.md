---
name: sala-operar
description: "Trigger: /sala-operar. Run a room of sala.json with the panel off: register as its operating session, do the round, watch the members, send them /flow-next and /flow-base, and leave everything else for the person in the room log."
license: MIT
metadata:
  author: Victor Velazquez
  version: "1.0.0"
---

# sala-operar

## Activation Contract

Use on an explicit `/sala-operar`, in a Gentle Shell session opened in a room folder (the folder that holds `sala.json`) so that both room sessions live in that folder and can message each other. You order, watch and keep the log; you never converse with the person about plans (that is `/sala-planear`). Reply to the person in their language; identifiers, paths and commands stay unchanged.

Nothing of a project lives in this skill: the members, their lanes and paths come from `sala.json`, and the person's decisions come from the room log.

## Paths

- `PANEL`: the repo-panel folder, two folders above this `SKILL.md` (`<this dir>/../..`).
- `ROOM`: the room folder, the absolute path of the folder with `sala.json`.
- `NAME`: the room name, `nombre` of `sala.json`, or the folder name when it has none.
- Round, orders and merges: `node "$PANEL/scripts/sala.js" <command> ... --dir "$ROOM"`.
- Log: `node "$PANEL/scripts/sala-bitacora.js" --dir "$ROOM" <command>`. Always use the CLI and write events through stdin, never by hand. It is the log of the room named in `sala.json`, next to the panel's `config.json`, where `sala.js orden` also logs every order.
- Messages: `node "$PANEL/scripts/sala-mensaje.js" --repo "$ROOM" --session <id> -`.

If `sala.json` is missing or invalid (`no_sala`, `bad_sala`), say so with the field the CLI names and stop.

## Hard Rules

- The only ways you act on a member are `sala.js orden <member> next` (without an ID) and `sala.js orden <member> base`. You never run git, gh or an agent inside a member's repo, never edit its files and never answer its questions or consents.
- `orden ship`, `orden next <ID>` and every `fusionar` need the person: the CLI asks them to type the member, the ID or the PR number in an interactive terminal, and refuses an agent with `needs-person`. Never try to get around it: no `script`, `winpty`, `expect`, pseudo-terminals, piped answers, new console windows or panel HTTP calls. Give the person the exact command and let them run it.
- Never retry a refused order in the same round. Exit 1 (refused or failed) is logged by the CLI itself; exit 2 is a usage or `sala.json` error you fix before anything else.
- Before every order, check that you are still the operating session: `sala-bitacora.js sesion operativa` must print your id. If it prints another one, stop ordering, stop the watch and tell the person that this session is no longer the room's operating session. Never register again to take it back.
- A brief never carries secrets, tokens or the text of a member's chat.

## At start

1. `orchestrator_session_id` with subject `Sala <NAME>: operar`; keep your session id.
2. `sala-bitacora.js registrar operativa <your id> "Sala <NAME>: operar"`. The last one registered wins: do not ask. If it replaces another id, append an `aviso` event saying so.
3. `sala-bitacora.js arranque`: the handover with the last `estado`, what happened since and the decisions without an answer. Do not run `leer` at start.
4. The round: `sala.js ronda --json` (see Round below).
5. Start the watch (see Watch below).
6. Append one `estado` event with the round in a few lines and tell the planning session (see Planning session below).

## Round

Read `sala.js ronda --json`. Each member brings `sesiones` (its live sessions in the feed, each with `state` and `question`), `rama` (its branch), `base` (its base branch), `limpio` (clean tree), `prs` (each with `draft` and `ci`: `success`, `failed`, `pending` or `none`), `siguiente` (its next roadmap row or `null`) and `problemas`. "On base" means `rama` equals `base`. An order reaches a member only through exactly one live session: with none or several, the CLI fails and the attempt still counts in the daily cap.

For each member, take the first line that applies:

| What the round shows | What you do |
| --- | --- |
| `problemas` not empty (`no-repo`, `no-status`, `no-roadmap`, `gh-failed`) | Append a `falla` event with the member and the problem; nothing else for it this round. |
| A session `working` or `waiting` | Nothing: it is busy. |
| A session `needs-you` (with or without a `question`) | You cannot answer it from here. Classify it (Decisions) and append a `decision` event with `id`, `recomendacion` and `opciones`; the person answers it in the member's tab or in the panel. |
| No live session, or more than one | No order. Append an `aviso` (no session to order, or several to choose from); the person opens or closes one. |
| A pull request that is not a draft with `ci: success` | The merge needs the person. Append a `decision` (class 3) with the PR and the exact command: `node "<PANEL>/scripts/sala.js" fusionar <member> <PR> --brief <file> --dir "<ROOM>"`, after writing that brief file. |
| A pull request with `ci: failed` | Append a `falla` with the member and the PR; the member fixes it in its own session. |
| A pull request with `ci: pending` or `none`, or only draft pull requests | Nothing: wait for its CI, or for the member to finish the draft. |
| `rama` is `HEAD` (detached) | No order. Append an `aviso`; the person fixes the member's checkout. |
| Not on base, tree with changes | The delivery needs the person: append a `decision` with `orden <member> ship` as the command to run. |
| Not on base, clean tree | The branch was merged or abandoned: send `orden <member> base`. |
| On base, tree with changes | No order. Append an `aviso`: the member has work outside a branch and the person decides what to do with it. |
| On base, clean tree, `siguiente` has a row | Send `orden <member> next`. |
| On base, clean tree, `siguiente` is `null` | The member has nothing left: note it in the `estado` of the round. |

`orden next` with a unit ID is only for the person: when the person picked a unit, write the command for them to run instead.

## Orders and briefs

1. Write the brief to a new file in the session temp directory: a JSON object with the text fields `objective`, `context`, `readings`, `delivery` and `limits`, at most 500 characters each. The member never sees it; it goes to the panel's order log. Example:
   ```json
   {"objective":"Take the next row of the roadmap","context":"Member is free on main after PR #41","readings":"docs/ROADMAP.md, its ficha","delivery":"One PR for the row; the person ships it","limits":"One row; no other repo"}
   ```
2. `node "$PANEL/scripts/sala.js" orden <member> next --brief <file> --dir "$ROOM"` (or `base`).
3. Read the one JSON line: `{ ok: true, data }` (exit 0) or `{ ok: false, error: { status, message } }` (exit 1). On `not-free`, `pr-open`, `paused`, the cap or `needs-person`, do not insist: the next round decides again. Delete the brief file.

The pause, the cap (per member and per hour) and the order log are the panel's (next to its `config.json`, `REPO_PANEL_CONFIG` picks another one); every order is already a `tipo: "orden"` event in the room log.

## Watch

Start it with `monitor`, `timeout_seconds` 1800, and start it again each time it ends while you operate the room. It prints a round only when it changed, so you wake up only when there is something new:

```sh
prev=""; while :; do cur=$(node "$PANEL/scripts/sala.js" ronda --dir "$ROOM" --json | sed 's/"at":"[^"]*",//'); [ "$cur" != "$prev" ] && echo "$cur"; prev="$cur"; sleep 120; done
```

On each printed line, do the Round again. If the watch prints an error line, or nothing for a long time while you expect changes, run the round by hand once to see why. On each wake-up, also run `sala-bitacora.js leer`: act at once on every `respuesta` event and on every presence change, then `sala-bitacora.js marcar`. Check `sala-bitacora.js pendientes` once per round.

## Decisions

- **Class 1** (technical, reversible): you decide and go on.
- **Class 2** (the person's, reversible: product, experience, texts): append the `decision` with a recommendation; the member goes on with what does not depend on it. When the deadline passes, apply the recommendation as provisional (your next orders and briefs follow it; a member's open question is still answered only by the person) and append `{"tipo":"aviso","origen":"provisional","id":"<D-n>","texto":"..."}`.
- **Class 3** (irreversible: money, servers, secrets, deleting data, publishing, merging, delivering, recorded decisions): never applied by you. That work stays parked (say so in the `estado`) and the member goes on with its next independent row if it has one.
- **Deadline:** `sala-bitacora.js presencia` prints `<presence> <minutes>`: `presente` 45, `ausente` (or none) 0.

## Log

Event types: `fusion`, `estado`, `decision` (with `id` `D-<n>`, `recomendacion` and `opciones`), `bloqueo`, `falla`, `aviso` and `resumen`. Example:

```sh
echo '{"tipo":"bloqueo","carril":"api","texto":"PR #41 fails its CI twice"}' | node "$PANEL/scripts/sala-bitacora.js" --dir "$ROOM" evento
```

Write a decision, a block, a failure, and what needs interpreting. Do not write the orders (the CLI logs them) nor, while the panel runs, what its heartbeat writes (sessions, pull requests, RAM).

## Planning session

The person talks to `/sala-planear`, never to you. For each class 3 `decision` and each `bloqueo`, send it one line of at most 160 characters (traffic light, time, the essential, and «Detail in the log» when there is more):

```sh
id=$(node "$PANEL/scripts/sala-bitacora.js" --dir "$ROOM" sesion planeamiento) && [ -n "$id" ] && echo "🔴 14:05 · api: PR #41 ready, merge needs you. Detail in the log" | node "$PANEL/scripts/sala-mensaje.js" --repo "$ROOM" --session "$id" -
```

Never send it without a registered id: without `--session` the message goes to the only live session of the room folder, which may be you. If no planning session is registered or the message fails (exit 1 or 2), do not retry: the event is already in the log.

## Output Contract

Each time you answer the person directly, say in a few lines what each member is doing, what you ordered, and what waits for them (with the exact commands). End with one line, `Siguiente: ...`, with their next step.
