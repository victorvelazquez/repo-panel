'use strict';
// RP178: watches the Summary store and tells the page, through the event hub, when a repo starts to need the person (an asking session, a
// failing CI, work to ship, a PR to merge, a clean repo to start). It emits on a CHANGE of kind only: the first look at a repo is a baseline,
// a kind must hold for `confirm` looks in a row (a flicker says nothing), and a row that cannot say keeps what was known.
// The hub only writes to the clients that are connected, so with none connected it does NOTHING: asking the store for a snapshot wakes it, and an awake
// store reads Git of every repo all the time (the panel keeps a store that nobody asked for idle on purpose). When the pages leave, what it knew is
// forgotten, so the first look of the next one is a baseline and never old news. RP179: a subscribed device counts as listening, so a person with no page open is reached (and the store stays awake).
// RP260: `feed` gives the sessions of the Gentle Shell feed the panel does not host ([{ id, name, sessions }], readFeed summaries already
// redacted and without the token). A new question or a blocked session is told as `answer` with the same rules: a baseline first, two looks,
// once per question. Only the repo name and the question text travel; a feed that fails this time is skipped and leaves the rows working.
const N = require('../public/notify.js');

const FEED_BODY_MAX = 240;
// A session missing from the feed keeps what was told for this many looks (30 s at the default beat): a snapshot read while it is
// being rewritten drops the session for a look, and the same question must not be told again when it comes back.
const FEED_GONE_LOOKS = 10;
// What a feed session asks for: one string per question (its id, else its text), 'blocked', or null.
const feedSign = (f) => (!f || f.state !== 'needs-you' ? null : f.question ? `q:${f.question.id || f.question.text}` : 'blocked');

function createNotifier({ store, hub, intervalMs = 3000, confirm = 2, setTimer = setTimeout, clearTimer = clearTimeout, onNotice, hasSubscribers, feed } = {}) {
  const seen = new Map(); // repo id -> { stable: kind | null, cand: kind | null | undefined, count }
  const feedSeen = new Map(); // repo id + session id -> the same, with feedSign for kind
  let feedPrimed = false; // the first look at the feed is a baseline; a session that shows up later already asking is news
  let timer = null;

  // An injected hub with no size() is taken as listened to. RP179: a subscribed device listens too, with every page closed.
  const listened = () => typeof hub.size !== 'function' || hub.size() > 0 || (typeof hasSubscribers === 'function' && hasSubscribers());

  // One look at `key` -> true when `sign` has held `confirm` looks in a row and is a change. A key never seen starts as a baseline
  // (what it shows is known, never news) or, with `baseline` false, as asking for nothing.
  function changed(map, key, sign, baseline) {
    if (!map.has(key)) {
      if (baseline) { map.set(key, { stable: sign, cand: sign, count: 1 }); return false; }
      map.set(key, { stable: null, cand: undefined, count: 0 });
    }
    const s = map.get(key);
    if (sign === s.cand) s.count += 1; else { s.cand = sign; s.count = 1; }
    if (s.count < confirm || sign === s.stable) return false;
    s.stable = sign;
    return true;
  }

  function tickFeed() {
    let repos;
    try { repos = feed(); } catch { return; }
    if (!Array.isArray(repos)) return;
    const keys = new Set();
    for (const r of repos) {
      if (!r || typeof r.id !== 'string' || !Array.isArray(r.sessions)) continue;
      for (const f of r.sessions) {
        if (!f || typeof f.id !== 'string') continue;
        const key = `${r.id}\u0000${f.id}`;
        keys.add(key);
        if (feedSeen.has(key)) feedSeen.get(key).gone = 0;
        const sign = feedSign(f);
        if (!changed(feedSeen, key, sign, !feedPrimed) || !sign) continue;
        const body = f.question ? String(f.question.text || 'The agent is asking you a question').slice(0, FEED_BODY_MAX) : 'A session is blocked';
        const notice = { kind: 'answer', title: String(r.name || 'repo'), body, at: new Date().toISOString() };
        hub.emit('notify', r.id, notice);
        if (onNotice) onNotice(r.id, notice);
      }
    }
    for (const [key, s] of feedSeen) {
      if (keys.has(key)) continue;
      s.gone = (s.gone || 0) + 1;
      if (s.gone >= FEED_GONE_LOOKS) feedSeen.delete(key);
    }
    feedPrimed = true;
  }

  function tick() {
    if (!listened()) { seen.clear(); feedSeen.clear(); feedPrimed = false; return; }
    if (typeof feed === 'function') tickFeed();
    let rows;
    try { rows = store.snapshot().rows; } catch { return; }
    if (!Array.isArray(rows)) return;
    const ids = new Set();
    for (const row of rows) {
      if (!row || typeof row.id !== 'string') continue;
      ids.add(row.id);
      const kind = N.kindOf(row);
      const s = seen.get(row.id);
      if (!s) { if (kind !== undefined) seen.set(row.id, { stable: kind, cand: kind, count: 1 }); continue; }
      if (kind === undefined) continue;
      if (kind === s.cand) s.count += 1; else { s.cand = kind; s.count = 1; }
      if (s.count < confirm || kind === s.stable) continue;
      s.stable = kind;
      if (kind) {
        const notice = { kind, ...N.textOf(kind, row), at: new Date().toISOString() };
        hub.emit('notify', row.id, notice);
        if (onNotice) onNotice(row.id, notice);
      }
    }
    for (const id of seen.keys()) if (!ids.has(id)) seen.delete(id);
  }

  function arm() {
    timer = setTimer(() => { tick(); if (timer !== null) arm(); }, intervalMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }
  function start() { if (timer === null) arm(); }
  function stop() { if (timer !== null) { clearTimer(timer); timer = null; } }

  return { tick, start, stop };
}

module.exports = { createNotifier };
