'use strict';
// RP223: the room wakes on its own when the panel sees something that asks for judgment. For now that is only a member's failing CI (L87 of
// odd/tasks/salas.md; the other events are Q10, still open). The notifier tells it (onNotice), so a wake happens only while somebody listens: a
// page open or a subscribed device (RP179). The wake is the report of RP229, opened by the reason, sent to the room's own session.
// What it never does: start the room's session (one that is not free is skipped and logged), wake a paused room (the pause of RP221's orders; a
// pause that cannot be read counts as paused), wake twice for one event (a member and its last commit), or send more than `cap` wakes a day
// over every room. Every wake goes to an append-only log (room-wake.jsonl, next to config.json) BEFORE it is sent, with its outcome after; the
// daily count and the events already sent are read from that log, so a restart forgets nothing. A log that cannot be written, or that exists
// and cannot be read (a file locked for a moment), sends nothing.
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig, repoByPath } = require('./config.js');
const { createBitacora, roomLogDir } = require('./bitacora.js');

const DAILY_CAP = 6;
const KINDS = Object.freeze(['ci']);

const localDay = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
const keyOf = (l) => JSON.stringify([l.room, l.member, l.kind, l.event]);

// `report(room, { cause })` is the report of RP229 (it checks the session free and holds the lock); `isPaused(room)` the pause of RP221;
// `rows()` the Summary rows, read for the member's last commit; `host.status(id)` the state of the room's session.
function createRoomWake({ dir, host, report, isPaused, rows, rooms = () => loadConfig().rooms || [], repoOf = repoByPath, now = () => new Date(), cap = DAILY_CAP, readFile = fs.readFileSync }) {
  const logFile = path.join(dir, 'room-wake.jsonl');

  // The lines of the log; null when it exists and cannot be read (only a missing log is empty).
  const readLog = () => {
    let text = '';
    try { text = readFile(logFile, 'utf8'); } catch (e) { return e && e.code === 'ENOENT' ? [] : null; }
    return text.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  };
  const sentToday = (lines) => {
    const today = localDay(now());
    return lines.filter((l) => l.result === 'sending' && localDay(new Date(l.at)) === today).length;
  };
  // An event already on its way or sent is spent; one whose last outcome is a failure may wake again. A 'sending' line with no outcome (the
  // panel stopped in between) counts as sent: it fails closed.
  const spent = (lines, key) => {
    const last = lines.filter((l) => ['sending', 'sent', 'failed'].includes(l.result) && keyOf(l) === key).at(-1);
    return !!last && last.result !== 'failed';
  };
  // Throws when the line cannot be written.
  const append = (entry) => { fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`); };
  const toRoomLog = (room, e) => {
    try {
      createBitacora({ dir: roomLogDir(path.join(dir, 'bitacora'), room.name), now }).evento({
        tipo: 'aviso', origen: 'despertar', carril: e.member, resultado: e.result, ...(e.reason ? { motivo: e.reason } : {}),
        texto: `wake for ${e.kind} of ${e.member}: ${e.result}${e.reason ? ` (${e.reason})` : ''}`,
      });
    } catch { /* best effort: the line is in room-wake.jsonl */ }
  };
  const note = (room, entry) => { try { append(entry); } catch { return; } toRoomLog(room, entry); };

  async function wakeRoom(room, member, kind, event) {
    const stamp = () => ({ at: now().toISOString(), room: room.name, member, kind, event });
    if (event === null) { note(room, { ...stamp(), result: 'refused', reason: 'event-unknown' }); return; }
    const repo = repoOf(room.path);
    if (!repo || !repo.id) { note(room, { ...stamp(), result: 'refused', reason: 'no-session' }); return; }
    let state = 'unknown';
    try { ({ state } = await host.status(repo.id)); } catch { state = 'unknown'; }
    // Nothing here ever starts the session: a room whose session is not free is not woken.
    if (state !== 'idle') { note(room, { ...stamp(), result: 'refused', reason: 'not-free', state }); return; }
    // From the last await to the 'sending' line everything is synchronous, so the pause, the event and the count are read and the place is
    // taken in one tick: two notices at once cannot both take the last place or both send one event (the 'sending' line spends it). Keep it that way.
    const lines = readLog();
    if (!lines) { note(room, { ...stamp(), result: 'refused', reason: 'log-unreadable' }); return; }
    if (spent(lines, keyOf(stamp()))) return;
    let paused = true;
    try { paused = !!isPaused(room); } catch { paused = true; }
    if (paused) { note(room, { ...stamp(), result: 'refused', reason: 'paused' }); return; }
    if (sentToday(lines) >= cap) { note(room, { ...stamp(), result: 'refused', reason: 'cap' }); return; }
    try { append({ ...stamp(), result: 'sending' }); } catch { return; }
    toRoomLog(room, { member, kind, result: 'sending' });
    try {
      await report(room.name, { cause: { member, kind } });
      note(room, { ...stamp(), result: 'sent' });
    } catch (e) {
      note(room, { ...stamp(), result: 'failed', ...(Number.isInteger(e && e.status) ? { status: e.status } : {}), reason: String((e && e.message) || 'failed').slice(0, 200) });
    }
  }

  // One notice of the notifier for repo `id`. Never throws: a wake that fails is logged and the notifier goes on.
  async function notice(id, n) {
    try {
      if (!n || !KINDS.includes(n.kind) || typeof id !== 'string') return;
      const list = (Array.isArray(rooms()) ? rooms() : []).filter((r) => r && typeof r.name === 'string' && Array.isArray(r.repos) && r.repos.includes(id));
      if (!list.length) return;
      let row = null;
      try { const all = await rows(); row = (Array.isArray(all) ? all : []).find((r) => r && r.id === id) || null; } catch { row = null; }
      const at = row && row.lastMovement && row.lastMovement.at;
      const event = typeof at === 'string' && at ? at : null;
      for (const room of list) await wakeRoom(room, id, n.kind, event);
    } catch { /* never out of the notifier */ }
  }

  return { notice };
}

module.exports = { createRoomWake, DAILY_CAP };
