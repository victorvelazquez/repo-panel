'use strict';
// RP221: the one exit of a room's orders. Every order a room gives a member goes through order(), in front of piSend: the kind is one of a closed list,
// the repo must be a member of that room, a paused room sends nothing and a room sends at most `cap` orders a day. Every order goes to an append-only
// log (room-orders.jsonl, next to config.json) BEFORE it is sent, with its outcome after; the log keeps the kind, never the command text. The daily
// count is read from that log, so a restart does not reset it. The pause lives in room-orders.json; a file that cannot be read counts as paused.
// The policy lives here, in code, never in the text of the room.
const fs = require('node:fs');
const path = require('node:path');
const { HttpError } = require('./errors.js');
const { loadConfig, findRepo } = require('./config.js');

const DAILY_CAP = 20;
const ENTRIES = 100;
// The kinds a room may order and the fixed command each one sends; nothing else reaches a member.
const KINDS = Object.freeze({ next: 'flow-next', ship: 'flow-ship', base: 'flow-base' });

const localDay = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

// `send(repo, key, extra)` is piSend bound to the server's host; `rooms` and `repoOf` read config.json (injectable for tests).
function createRoomOrders({ dir, send, rooms = () => loadConfig().rooms || [], repoOf = findRepo, now = () => new Date(), cap = DAILY_CAP }) {
  const logFile = path.join(dir, 'room-orders.jsonl');
  const pauseFile = path.join(dir, 'room-orders.json');
  let seq = 0;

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
  const sentToday = (room, lines = readLog()) => {
    const today = localDay(now());
    return lines.filter((l) => l.room === room.name && l.result === 'sending' && localDay(new Date(l.at)) === today).length;
  };
  // Throws when the line cannot be written: an order that is not in the log is never sent.
  const append = (entry) => {
    try { fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`); } catch { throw new HttpError(500, 'The log of room orders could not be written'); }
  };

  async function order({ room: roomName, member, kind, unit } = {}) {
    const room = roomNamed(roomName);
    if (typeof kind !== 'string' || !Object.hasOwn(KINDS, kind)) throw new HttpError(400, `A room order is one of: ${Object.keys(KINDS).join(', ')}`);
    if (unit !== undefined && kind !== 'next') throw new HttpError(400, 'Only a next order takes a unit');
    if (typeof member !== 'string' || !member) throw new HttpError(400, 'A room order needs the member repo id');
    const base = { id: `${Date.now().toString(36)}-${seq += 1}`, origin: 'room', room: room.name, member, kind, ...(unit !== undefined ? { unit } : {}) };
    const stamp = () => ({ at: now().toISOString(), ...base });
    if (!Array.isArray(room.repos) || !room.repos.includes(member)) {
      append({ ...stamp(), result: 'refused', reason: 'not-a-member' });
      throw new HttpError(403, `That repo is not a member of room ${room.name}`);
    }
    if (isPaused(room)) {
      append({ ...stamp(), result: 'refused', reason: 'paused' });
      throw new HttpError(409, `Orders of room ${room.name} are paused`);
    }
    // Everything up to here is synchronous, so the count and the 'sending' line that takes the place run in one tick: two orders at once
    // cannot both take the last place. Keep it that way: an await before this line opens that window.
    if (sentToday(room) >= cap) {
      append({ ...stamp(), result: 'refused', reason: 'cap' });
      throw new HttpError(429, `Room ${room.name} reached its cap of ${cap} orders today`);
    }
    append({ ...stamp(), result: 'sending' });
    let answer;
    try {
      answer = await send(repoOf(member), KINDS[kind], unit !== undefined ? { unit } : {});
    } catch (e) {
      const err = e instanceof HttpError ? e : new HttpError(500, 'The session failed');
      try { append({ ...stamp(), result: 'failed', status: err.status, reason: err.message }); } catch { /* the order already went out; its 'sending' line stands */ }
      throw err;
    }
    try { append({ ...stamp(), result: 'sent', ...(answer && answer.disposition ? { disposition: answer.disposition } : {}) }); } catch { /* as above */ }
    return answer;
  }

  function setPaused(roomName, paused) {
    const room = roomNamed(roomName);
    if (typeof paused !== 'boolean') throw new HttpError(400, 'paused must be true or false');
    const names = new Set(readPaused() || []);
    if (paused) names.add(room.name.toLowerCase()); else names.delete(room.name.toLowerCase());
    try {
      fs.writeFileSync(`${pauseFile}.tmp`, `${JSON.stringify({ paused: [...names] })}\n`);
      fs.renameSync(`${pauseFile}.tmp`, pauseFile);
    } catch { throw new HttpError(500, 'The pause of room orders could not be saved'); }
    try { append({ at: now().toISOString(), origin: 'person', room: room.name, result: paused ? 'paused' : 'resumed' }); } catch { /* the pause is saved; only its line is missing */ }
    return { room: room.name, paused };
  }

  function state(roomName) {
    const room = roomNamed(roomName);
    const lines = readLog();
    return { room: room.name, paused: isPaused(room), cap, today: sentToday(room, lines), entries: lines.filter((l) => l.room === room.name).slice(-ENTRIES) };
  }

  return { order, setPaused, state };
}

module.exports = { createRoomOrders, DAILY_CAP, KINDS };
