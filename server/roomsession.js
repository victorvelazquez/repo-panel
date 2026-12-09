'use strict';
// RP248: before a room order reaches a member, the member must have a live session. open(repo) makes sure of it:
// - a session the panel already hosts is used as is (one session per repo, RP99); one that is still starting is waited for;
// - a closed one is started, unless the feed shows a live Gentle Shell session of that repo outside the panel: two processes on the same
//   session file is the problem of RP100, so the open fails instead (and fails closed when the feed cannot be read);
// - a started session is awaited until it is idle (the reliable idle of RP231), up to `waitMs`; then the order may go out.
// Only one start per repo is ever in flight here: a second open of the same member waits for the first one's session.
// It never sends anything: the order engine (server/roomorders.js) calls it inside its dispatch, after the order is logged.
const { HttpError } = require('./errors.js');

const WAIT_MS = 90 * 1000;
const POLL_MS = 500;

// The live outside sessions of one repo from a result of readFeed (server/desktopfeed.js), or null when the feed cannot vouch that there is none.
// readFeed turns every read problem into a warning and an empty list; a snapshot that cannot be read cannot be tied to a repo either, so ANY
// warning means "cannot tell" and the opener starts nothing (RP100). A result of any other shape counts the same.
function feedSessionsFor(result, id) {
  if (!result || typeof result !== 'object' || !Array.isArray(result.warnings) || result.warnings.length) return null;
  if (!result.sessions || typeof result.sessions !== 'object') return null;
  const list = Object.hasOwn(result.sessions, id) ? result.sessions[id] : [];
  return Array.isArray(list) ? list : null;
}

// `host` is the rpc host (stateOf, start); `feed(repoId)` lists the live sessions of the repo the panel does not host (throws or returns a
// non-array when it cannot be read).
function createSessionOpener({ host, feed, waitMs = WAIT_MS, pollMs = POLL_MS }) {
  const inFlight = new Map();

  // Resolves after `ms`, or rejects with a 504 when the deadline comes first. The timer never keeps the process alive.
  const timeout = (ms) => {
    let timer;
    const p = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new HttpError(504, 'The member session was not ready in time')), Math.max(0, ms));
      if (timer.unref) timer.unref();
    });
    return { p, clear: () => clearTimeout(timer) };
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const foreignSessions = (id) => {
    let sessions;
    try { sessions = feed(id); } catch { sessions = null; }
    if (!Array.isArray(sessions)) throw new HttpError(503, 'The feed could not be read to see whether the member has a live session');
    return sessions.length;
  };

  async function untilIdle(id, deadline) {
    for (;;) {
      const state = host.stateOf(id);
      if (state === 'idle') return;
      if (state === 'closed') throw new HttpError(502, 'The member session closed before it was ready');
      if (Date.now() >= deadline) throw new HttpError(504, 'The member session was not ready in time');
      await sleep(pollMs);
    }
  }

  async function launch(id, deadline) {
    if (foreignSessions(id)) throw new HttpError(409, 'The member has a live session outside the panel: the order is not sent to a second one');
    const started = host.start(id);
    started.catch(() => { /* a start that outlives the deadline must not end as an unhandled rejection */ });
    const limit = timeout(deadline - Date.now());
    try { await Promise.race([started, limit.p]); } finally { limit.clear(); }
    await untilIdle(id, deadline);
  }

  async function open(repo) {
    const id = repo.id;
    const deadline = Date.now() + waitMs;
    const pending = inFlight.get(id);
    if (pending) { await pending; return { opened: false }; }
    const state = host.stateOf(id);
    if (state === 'starting') { await untilIdle(id, deadline); return { opened: false }; }
    if (state !== 'closed') return { opened: false };
    // From the read of the state to here nothing is awaited, so a second open of the same member finds this one in flight.
    const run = launch(id, deadline);
    inFlight.set(id, run);
    try { await run; } finally { inFlight.delete(id); }
    return { opened: true };
  }

  return { open };
}

module.exports = { createSessionOpener, feedSessionsFor, WAIT_MS };
