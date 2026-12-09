'use strict';
// RP221: the one exit of a room's orders. Every order a room gives a member goes through order(), in front of piSend: the kind is one of a closed list,
// the repo must be a member of that room, a paused room sends nothing and a member gets at most `cap` orders an hour (RP300). Every order goes to
// an append-only log (room-orders.jsonl, next to config.json) BEFORE it is sent, with its outcome after; the log keeps the kind, never the command
// text. The count is read from that log, so a restart does not reset it. The pause lives in room-orders.json; a file that cannot be read counts as paused.
// The policy lives here, in code, never in the text of the room.
// RP221b: what a room may order on its own (A9, A17 of odd/tasks/salas.md). A next order goes only to a free member (on its base branch, clean
// tree, no open pull request) and only the person picks its unit; a base order goes only to a member with no open pull request; a ship order
// needs the person's confirmation (`confirmedBy: 'person'`, set only by the person's click). A member whose state cannot be read is refused.
// Every order carries a five-field brief (objective, context, readings, delivery, limits); it goes to the log, never to the member.
// RP298a: a room whose own `autopilot` is exactly 'auto-nowait' may send a ship order without the person (logged `by: 'autopilot'`); any other
// value, or one inherited through the prototype, keeps the person's confirmation.
// RP285: every line also goes to the room log (server/bitacora.js, bitacora/<room>/ next to config.json) as a tipo orden event, without the
// brief. The 'sending' line fails closed: an order that cannot be written there is refused and never sent; the other lines are best effort.
// RP287b: merging a member's pull request goes through this exit too (merge()): always with the person's confirmation (A17), the member, the
// brief, the pause, the cap (a merge counts as one order) and both logs, with kind 'merge' and the PR number. `merge(repo, number)` is injected;
// without it every merge is refused. A merge is never an order kind.
// RP300: the cap is per member and per hour (a member in a loop never spends the places of another). A room of config.json may set its own `cap`,
// a positive integer up to CAP_MAX; anything else falls back to the default, so a bad value never opens the gate.
// RP248: with `open(repo)` (server/roomsession.js) an order first makes sure the member has a live, idle session, starting it when it has none.
// It runs after the 'sending' line, so the pause and the cap keep their synchronous window; a session it started is logged as 'opened', the
// pause is read again before the order goes out (a room paused while its member was starting sends nothing), and an open that fails is the
// order's 'failed' line. Without `open` (the CLI of RP287b, which delivers through the feed) nothing is started, as before. Merges never open.
const fs = require('node:fs');
const path = require('node:path');
const { HttpError } = require('./errors.js');
const { loadConfig, findRepo } = require('./config.js');
const { createBitacora, roomLogDir } = require('./bitacora.js');

const HOURLY_CAP = 20;
const CAP_MAX = 120;
const HOUR = 60 * 60 * 1000;
const ENTRIES = 100;
// The kinds a room may order and the fixed command each one sends; nothing else reaches a member.
const KINDS = Object.freeze({ next: 'flow-next', ship: 'flow-ship', base: 'flow-base' });

const BRIEF_FIELDS = Object.freeze(['objective', 'context', 'readings', 'delivery', 'limits']);
const BRIEF_MAX = 500;


// A copy of the brief, or null unless it is a plain object of exactly the five own fields, each a non-blank text of at most BRIEF_MAX characters.
// Each field is read once, so a getter cannot pass the check with one value and be logged with another; one that throws is a refusal.
function briefOf(b) {
  try {
    if (!b || typeof b !== 'object' || Object.getPrototypeOf(b) !== Object.prototype) return null;
    const keys = Reflect.ownKeys(b);
    if (keys.length !== BRIEF_FIELDS.length || !BRIEF_FIELDS.every((k) => Object.hasOwn(b, k))) return null;
    const copy = Object.fromEntries(BRIEF_FIELDS.map((k) => [k, b[k]]));
    return BRIEF_FIELDS.every((k) => typeof copy[k] === 'string' && copy[k].trim() && copy[k].length <= BRIEF_MAX) ? copy : null;
  } catch { return null; }
}

// The refusal of an order outside the classes of A9 and A17, or null when it is inside. `tree` is { current, base, dirty }, `prs` the open ones.
function outOfClass(kind, { unit, byPerson, roomAuto, tree, prs }) {
  if (kind === 'ship' && !byPerson && !roomAuto) return [403, 'needs-person', "A ship order needs the person's confirmation"];
  if (kind === 'next' && unit !== undefined && !byPerson) return [403, 'needs-person', 'Only the person can pick the unit of a next order'];
  if (kind === 'next' && (tree.current !== tree.base || tree.dirty)) return [409, 'not-free', 'The member is not free: it must be on its base branch with a clean tree'];
  if ((kind === 'next' || kind === 'base') && prs.length) return [409, 'pr-open', 'The member has an open pull request'];
  return null;
}

// `send(repo, key, extra)` is piSend bound to the server's host; `rooms` and `repoOf` read config.json (injectable for tests).
// `tree(repo)` -> { current, base, dirty } and `prs(repo)` -> { prs } read the member; without them every order is refused (fails closed).
function createRoomOrders({ dir, send, open = null, merge: mergePr = null, rooms = () => loadConfig().rooms || [], repoOf = findRepo, tree = null, prs = null, now = () => new Date(), cap = HOURLY_CAP }) {
  const logFile = path.join(dir, 'room-orders.jsonl');
  const pauseFile = path.join(dir, 'room-orders.json');
  let seq = 0;

  // Writes a line of this log as a tipo orden event in the room log; throws when it cannot.
  const toRoomLog = (room, { id, origin, member, kind, unit, pr, by, result, reason, disposition }) => {
    const tail = reason ? ` (${reason})` : disposition ? ` (${disposition})` : '';
    const what = kind === 'merge' ? `merge #${pr}` : kind;
    createBitacora({ dir: roomLogDir(path.join(dir, 'bitacora'), room.name), now }).evento({
      tipo: 'orden', ...(id ? { id } : {}), origen: origin, ...(member ? { carril: member } : {}), ...(kind ? { orden: kind } : {}),
      ...(unit !== undefined ? { unidad: unit } : {}), ...(by ? { por: by } : {}), resultado: result, ...(reason ? { motivo: reason } : {}),
      texto: kind ? `${what} to ${member}: ${result}${tail}` : `orders of the room ${result}`,
    });
  };
  const toRoomLogIfPossible = (room, entry) => { try { toRoomLog(room, entry); } catch { /* best effort: the line is in room-orders.jsonl */ } };

  const roomNamed = (name) => {
    const want = typeof name === 'string' ? name.trim().toLowerCase() : '';
    const room = want ? (Array.isArray(rooms()) ? rooms() : []).find((r) => r && typeof r.name === 'string' && r.name.toLowerCase() === want) : null;
    if (!room) throw new HttpError(404, 'Unknown room');
    return room;
  };

  // A missing file is no pause; one that cannot be read pauses every room (fails closed).
  const readPaused = () => {
    let text;
    try { text = fs.readFileSync(pauseFile, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? [] : null; }
    try { const v = JSON.parse(text); return Array.isArray(v.paused) ? v.paused.map((n) => String(n).toLowerCase()) : null; } catch { return null; }
  };
  const isPaused = (room) => { const p = readPaused(); return !p || p.includes(room.name.toLowerCase()); };

  const readLog = () => {
    let text = '';
    try { text = fs.readFileSync(logFile, 'utf8'); } catch { return []; }
    return text.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  };
  const capOf = (room) => (Number.isInteger(room.cap) && room.cap >= 1 && room.cap <= CAP_MAX ? room.cap : cap);
  // The orders each member of the room got in the last hour. A line with a time that cannot be read, or one from the future, counts (fails closed).
  // A Map, not an object: a member named like an Object.prototype key (constructor, __proto__) is counted like any other.
  const lastHour = (room, lines = readLog()) => {
    const since = now().getTime() - HOUR;
    const counts = new Map();
    for (const l of lines) {
      if (l.room !== room.name || l.result !== 'sending' || typeof l.member !== 'string') continue;
      const t = Date.parse(l.at);
      if (Number.isNaN(t) || t > since) counts.set(l.member, (counts.get(l.member) || 0) + 1);
    }
    return counts;
  };
  // Throws when the line cannot be written: an order that is not in the log is never sent.
  const append = (entry) => {
    try { fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`); } catch { throw new HttpError(500, 'The log of room orders could not be written'); }
  };
  const note = (room, entry) => { append(entry); toRoomLogIfPossible(room, entry); };

  // The member's tree and open pull requests, or null when either cannot be read.
  const memberState = async (repo) => {
    if (typeof tree !== 'function' || typeof prs !== 'function') return null;
    try {
      const [t, p] = await Promise.all([tree(repo), prs(repo)]);
      if (!t || typeof t.current !== 'string' || !t.current || typeof t.base !== 'string' || typeof t.dirty !== 'boolean') return null;
      if (!p || p.error || !Array.isArray(p.prs)) return null;
      return { tree: t, prs: p.prs };
    } catch { return null; }
  };

  async function order({ room: roomName, member, kind, unit, brief: given, confirmedBy } = {}) {
    const room = roomNamed(roomName);
    if (typeof kind !== 'string' || !Object.hasOwn(KINDS, kind)) throw new HttpError(400, `A room order is one of: ${Object.keys(KINDS).join(', ')}`);
    if (unit !== undefined && kind !== 'next') throw new HttpError(400, 'Only a next order takes a unit');
    if (typeof member !== 'string' || !member) throw new HttpError(400, 'A room order needs the member repo id');
    // Only the caller's own field counts: one inherited through the prototype of the arguments is not the person's click.
    const byPerson = confirmedBy === 'person' && Object.hasOwn(arguments[0], 'confirmedBy');
    const roomAuto = kind === 'ship' && !byPerson && Object.hasOwn(room, 'autopilot') && room.autopilot === 'auto-nowait';
    const by = byPerson ? { by: 'person' } : roomAuto ? { by: 'autopilot' } : {};
    const base = { id: `${Date.now().toString(36)}-${seq += 1}`, origin: 'room', room: room.name, member, kind, ...(unit !== undefined ? { unit } : {}), ...by };
    const stamp = () => ({ at: now().toISOString(), ...base });
    if (!Array.isArray(room.repos) || !room.repos.includes(member)) {
      note(room, { ...stamp(), result: 'refused', reason: 'not-a-member' });
      throw new HttpError(403, `That repo is not a member of room ${room.name}`);
    }
    const brief = briefOf(given);
    if (!brief) {
      note(room, { ...stamp(), result: 'refused', reason: 'brief' });
      throw new HttpError(400, `A room order needs a brief with objective, context, readings, delivery and limits (text, at most ${BRIEF_MAX} characters each)`);
    }
    base.brief = brief;
    const repo = repoOf(member);
    const seen = await memberState(repo);
    if (!seen) {
      note(room, { ...stamp(), result: 'refused', reason: 'state-unknown' });
      throw new HttpError(503, 'The state of the member could not be read');
    }
    const refusal = outOfClass(kind, { unit, byPerson, roomAuto, ...seen });
    if (refusal) {
      note(room, { ...stamp(), result: 'refused', reason: refusal[1] });
      throw new HttpError(refusal[0], refusal[2]);
    }
    return dispatch(room, member, stamp, async () => {
      if (typeof open === 'function') {
        const { opened } = await open(repo);
        if (opened) { try { note(room, { ...stamp(), result: 'opened' }); } catch { /* the session is open; only its line is missing */ } }
        if (isPaused(room)) throw new HttpError(409, `Orders of room ${room.name} are paused`);
      }
      return send(repo, KINDS[kind], unit !== undefined ? { unit } : {});
    });
  }

  // The pause, the cap, the 'sending' line, the action and its outcome line, shared by order() and merge().
  async function dispatch(room, member, stamp, run) {
    if (isPaused(room)) {
      note(room, { ...stamp(), result: 'refused', reason: 'paused' });
      throw new HttpError(409, `Orders of room ${room.name} are paused`);
    }
    // From the last await (the member's state) to here everything is synchronous, so the pause, the count and the 'sending' line that takes the
    // place run in one tick: two orders at once cannot both take the last place. Keep it that way: an await between them opens that window.
    const limit = capOf(room);
    if ((lastHour(room).get(member) || 0) >= limit) {
      note(room, { ...stamp(), result: 'refused', reason: 'cap' });
      throw new HttpError(429, `Member ${member} of room ${room.name} reached its cap of ${limit} orders an hour`);
    }
    const sending = { ...stamp(), result: 'sending' };
    try { toRoomLog(room, sending); } catch {
      append({ ...stamp(), result: 'refused', reason: 'bitacora' });
      throw new HttpError(500, 'The room log could not be written');
    }
    append(sending);
    let answer;
    try {
      answer = await run();
    } catch (e) {
      const err = e instanceof HttpError ? e : new HttpError(500, 'The session failed');
      try { note(room, { ...stamp(), result: 'failed', status: err.status, reason: err.message }); } catch { /* the order already went out; its 'sending' line stands */ }
      throw err;
    }
    try { note(room, { ...stamp(), result: 'sent', ...(answer && answer.disposition ? { disposition: answer.disposition } : {}) }); } catch { /* as above */ }
    return answer;
  }

  async function merge({ room: roomName, member, number, brief: given, confirmedBy } = {}) {
    const room = roomNamed(roomName);
    if (!Number.isInteger(number) || number < 1) throw new HttpError(400, 'A merge needs the number of the pull request');
    if (typeof member !== 'string' || !member) throw new HttpError(400, 'A merge needs the member repo id');
    const byPerson = confirmedBy === 'person' && Object.hasOwn(arguments[0], 'confirmedBy');
    const base = { id: `${Date.now().toString(36)}-${seq += 1}`, origin: 'room', room: room.name, member, kind: 'merge', pr: number, ...(byPerson ? { by: 'person' } : {}) };
    const stamp = () => ({ at: now().toISOString(), ...base });
    const refuse = (status, reason, message) => { note(room, { ...stamp(), result: 'refused', reason }); throw new HttpError(status, message); };
    if (!Array.isArray(room.repos) || !room.repos.includes(member)) refuse(403, 'not-a-member', `That repo is not a member of room ${room.name}`);
    const brief = briefOf(given);
    if (!brief) refuse(400, 'brief', `A merge needs a brief with objective, context, readings, delivery and limits (text, at most ${BRIEF_MAX} characters each)`);
    base.brief = brief;
    if (!byPerson) refuse(403, 'needs-person', "A merge needs the person's confirmation");
    if (typeof mergePr !== 'function') refuse(503, 'no-merger', 'Merging is not available here');
    const repo = repoOf(member);
    return dispatch(room, member, stamp, () => mergePr(repo, number));
  }

  function setPaused(roomName, paused) {
    const room = roomNamed(roomName);
    if (typeof paused !== 'boolean') throw new HttpError(400, 'paused must be true or false');
    // An unreadable file pauses every room: rewriting it with only this room would resume the others, so it is refused and left as is.
    const current = readPaused();
    if (!current) throw new HttpError(500, 'The pause of room orders cannot be read; fix or remove room-orders.json');
    const names = new Set(current);
    if (paused) names.add(room.name.toLowerCase()); else names.delete(room.name.toLowerCase());
    try {
      fs.writeFileSync(`${pauseFile}.tmp`, `${JSON.stringify({ paused: [...names] })}\n`);
      fs.renameSync(`${pauseFile}.tmp`, pauseFile);
    } catch { throw new HttpError(500, 'The pause of room orders could not be saved'); }
    try { note(room, { at: now().toISOString(), origin: 'person', room: room.name, result: paused ? 'paused' : 'resumed' }); } catch { /* the pause is saved; only its line is missing */ }
    return { room: room.name, paused };
  }

  function state(roomName) {
    const room = roomNamed(roomName);
    const lines = readLog();
    return { room: room.name, paused: isPaused(room), cap: capOf(room), lastHour: Object.fromEntries(lastHour(room, lines)), entries: lines.filter((l) => l.room === room.name).slice(-ENTRIES) };
  }

  return { order, merge, setPaused, state };
}

module.exports = { createRoomOrders, HOURLY_CAP, CAP_MAX, KINDS, BRIEF_FIELDS };
