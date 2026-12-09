'use strict';
// RP287b: the room's orders and merges from the command line, with the panel off. The room and its members come from sala.json (RP287a);
// every order and merge goes through the one exit of RP221 and RP221b (server/roomorders.js), whose pause, cap and logs live next to
// config.json (REPO_PANEL_CONFIG picks it), so the panel and the CLI share them. The member's state is read with git and gh, an order reaches
// the only live session of the member through the Gentle Shell feed (send_prompt) and a merge goes through the panel's own mergePr.
// The person's confirmation (ship, next with a unit, every merge) is the person typing the expected text in an interactive terminal: a CLI run
// by an agent has no terminal, so its order is refused and logged by the exit point.

const path = require('node:path');
const lib = require('../lib.js');
const { HttpError } = require('./errors.js');
const { createRoomOrders } = require('./roomorders.js');
const { loadConfig } = require('./config.js');
const { git: realGit, gh: realGh } = require('./exec.js');
const { readFeed, findSession, feedRoots } = require('./desktopfeed.js');
const { sendPrompt } = require('./desktopaction.js');

const ROOT = path.join(__dirname, '..');
const UNIT_RE = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;

// The folder of config.json, as the server computes it.
const configDir = () => (process.env.REPO_PANEL_CONFIG ? path.dirname(process.env.REPO_PANEL_CONFIG) : ROOT);

// RP300: the cap of the config.json room with the name of the sala; RP298a: and its autopilot mode. Each only when written; the exit point decides if it is usable.
// The mode goes only when every member of the sala is a member of that room (fail closed: a sala.json named like a room never borrows its mode).
function salaRoom(sala) {
  const room = (loadConfig().rooms || []).find((r) => r.name.toLowerCase() === String(sala.nombre).toLowerCase());
  const extra = {};
  if (room && room.cap !== undefined) extra.cap = room.cap;
  const inRoom = room && Array.isArray(room.repos) && sala.miembros.every((m) => room.repos.includes(lib.repoId(m.ruta)));
  if (inRoom && Object.hasOwn(room, 'autopilot')) extra.autopilot = room.autopilot;
  return { name: sala.nombre, repos: [...new Set(sala.miembros.map((m) => m.nombre))], ...extra };
}

const defaultMerge = (repo, number) => require('./github.js').mergePr(repo, number, 'squash', true);

// True only when there is an interactive terminal and the person typed `expected`; a closed or failed prompt is a no.
async function personConfirms({ isTTY, ask, expected }) {
  if (!isTTY) return false;
  try { return String(await ask()).trim() === String(expected); } catch { return false; }
}

// `git`, `gh`, `roots`, `alive`, `feedSend` and `merge` are injectable so tests need no real repos, sessions or GitHub.
function createSalaOrders({ sala, dir = configDir(), git = realGit, gh = realGh, roots, alive, feedSend = sendPrompt, merge = defaultMerge, now }) {
  const byName = new Map(sala.miembros.map((m) => [m.nombre, { id: m.nombre, path: m.ruta }]));
  const feedOpts = { ...(roots ? { roots } : { roots: feedRoots() }), ...(alive ? { alive } : {}) };

  // { current, base, dirty } of the member's tree, or null; the panel's own .panel/ never counts as a change.
  const tree = async (repo) => {
    const [cur, st, sym] = await Promise.all([
      git(repo.path, ['symbolic-ref', '--short', '-q', 'HEAD']), git(repo.path, ['status', '--porcelain']), git(repo.path, ['symbolic-ref', 'refs/remotes/origin/HEAD']),
    ]);
    if (!cur || cur.code !== 0 || !st || st.code !== 0) return null;
    const dirty = st.stdout.split('\n').map((l) => l.slice(3).replace(/^"/, '')).some((p) => p && !p.startsWith('.panel/'));
    return { current: cur.stdout.trim(), base: lib.parseBaseBranch(sym && sym.code === 0 ? sym.stdout : ''), dirty };
  };
  const prs = async (repo) => {
    const r = await gh(repo.path, ['pr', 'list', '--state', 'open', '--limit', '20', '--json', 'number']);
    if (!r || r.code !== 0) return { error: 'gh failed' };
    try { const list = JSON.parse(r.stdout); return Array.isArray(list) ? { prs: list } : { error: 'gh answered no list' }; } catch { return { error: 'gh answered no JSON' }; }
  };
  // The fixed command of the order, to the only live session of the member in the feed. RP301: the feed reads every member, as
  // server/ronda.js does, so a session in a nested member's folder belongs to the deepest member and never reaches the outer one;
  // the target is looked up with every member too, so a session id repeated in a nested member's folder is never taken for this one.
  const send = async (repo, key, { unit } = {}) => {
    const repos = [...byName.values()];
    const live = readFeed({ ...feedOpts, repos }).sessions[repo.id] || [];
    if (live.length !== 1) throw new HttpError(409, live.length ? 'The member has several live sessions in the feed' : 'The member has no live session in the feed');
    const target = findSession({ ...feedOpts, repo, repos, sessionId: live[0].id });
    if (!target) throw new HttpError(409, 'The member has no live session in the feed');
    const res = await feedSend(target, `${lib.PI_COMMANDS[key]}${unit !== undefined ? ` ${unit}` : ''}`);
    if (!res || !res.ok) throw new HttpError(502, `The session of the member did not take the order (${res && res.error ? res.error.code : 'no answer'})`);
    return { sent: true, attempts: res.attempts };
  };

  const exit = createRoomOrders({
    dir, send, merge, tree, prs, ...(now ? { now } : {}),
    rooms: () => [salaRoom(sala)],
    repoOf: (name) => byName.get(name),
  });

  async function orden({ member, kind, unit, brief, ...rest }) {
    if (unit !== undefined && (typeof unit !== 'string' || !UNIT_RE.test(unit))) throw new HttpError(400, 'The unit must be a roadmap ID');
    return exit.order({ room: sala.nombre, member, kind, ...(unit !== undefined ? { unit } : {}), brief, ...(Object.hasOwn(rest, 'confirmedBy') ? { confirmedBy: rest.confirmedBy } : {}) });
  }
  async function fusionar({ member, number, brief, ...rest }) {
    return exit.merge({ room: sala.nombre, member, number, brief, ...(Object.hasOwn(rest, 'confirmedBy') ? { confirmedBy: rest.confirmedBy } : {}) });
  }
  return { orden, fusionar };
}

module.exports = { createSalaOrders, personConfirms, configDir, salaRoom };
