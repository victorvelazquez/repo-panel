'use strict';
// F1: GET /api/attention. What a director must act on across the repos of a scope, in one small answer read from memory only
// (the host's sessions, the summary store's cached PRs and branches, the last agent message on disk); nothing runs gh or Git here.

const path = require('node:path');
const { redact } = require('./redact.js');
const { HttpError } = require('./errors.js');
const { OLD_MS, isCommand } = require('./queuestore.js');
const { limitResetAt } = require('../lib.js');

const MAX_ITEMS = 20;
const TEXT_MAX = 200;
const TITLE_MAX = 90;
const IDLE_MS = 5 * 60000; // a free session without an order counts only after this long
const EXPECTED_MODE = 'super-yolo'; // the default; F2: pi.permissionMode of config.json replaces it
// F2: the panel never sets a mode (RP237); the person sets the default once and a session takes it when it starts again.
const fixFor = (mode) => `Set the default permission mode to ${mode} in a terminal, then restart this session`;
// The order a director attends to them (the strategy's round): questions, green PRs, idle lanes with their next step, then the rest.
// RP260: a session of the feed (one the panel does not host) that asks or is blocked goes right after the hosted questions.
const ORDER = ['asking', 'feed-asking', 'feed-blocked', 'queue-lost', 'pr-green', 'turn-failed', 'waiting', 'idle-no-order', 'session-start-failed', 'session-limit', 'session-dead', 'pr-red', 'mode-not-super-yolo'];

// `scrub` runs on the raw text, before redact and the cut: a secret cut in half would no longer be found whole.
const cutWith = (scrub) => (s, n = TEXT_MAX) => redact(scrub(String(s == null ? '' : s))).slice(0, n);
const cut = cutWith((s) => s);
// One PR across the clones of a remote: its URL, else its number and head.
const prKey = (p) => p.url || `${p.number}|${p.head}`;
const isoOf = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

// The last «Siguiente:» line of an agent message (bold marks dropped), or null when it has none.
function nextLine(text) {
  if (typeof text !== 'string') return null;
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\*\*/g, '').trim()).filter((l) => /^Siguiente:/.test(l));
  return lines.length ? cut(lines[lines.length - 1]) : null;
}

// RP282: the limit a failed last turn names, as { resetsAt, since } while it has not reset yet, else null. Only a failed turn counts: an answer that quotes the text is not one.
// `grace` (ms) keeps it that much past the reset: the host waits a minute more before it delivers.
function limitOf(item, now, grace = 0) {
  if (!item || typeof item !== 'object' || item.stop !== 'error') return null;
  const since = Number.isFinite(item.at) ? item.at : null;
  const until = limitResetAt(item.text, since ?? now);
  return until !== null && until + grace > now ? { resetsAt: until, since } : null;
}

// repos: [{ id, name, branch }] in scope order; sessions: id -> attentionOf(id); prs: id -> enriched PRs (or null); last: id -> the last agent item { text, stop, at } (or its text);
// snoozed: "<repoId>:<number>" keys the person parked; scrub: applied to every text first (the server replaces its token there).
// merged: keys (prKey) of the PRs the panel merged a moment ago, gone from attention before the cached lists catch up (RP280).
// feed: id -> the summaries of readFeed (RP257a, already redacted) of that repo; their own kinds, since an answer goes by POST /api/feed/action (RP260).
function buildAttention({ repos, sessions, prs, last, now, stale, ok = true, snoozed = [], merged = [], scrub = (s) => s, expectedMode = EXPECTED_MODE, feed = {} }) {
  const cut = cutWith(scrub);
  const items = [];
  const parked = new Set(snoozed);
  const gone = new Set(merged);
  // The owner of a PR is a clone that lists that same PR (so, of the same remote) and has its head checked out.
  const ownerOf = (p) => repos.find((r) => r.branch && r.branch === p.head && (prs[r.id] || []).some((x) => prKey(x) === prKey(p))) || null;
  for (const r of repos) {
    for (const f of feed[r.id] || []) {
      if (!f || f.state !== 'needs-you') continue;
      const who = { id: r.id, name: r.name, session: cut(f.id, 128) };
      if (f.question) items.push({ kind: 'feed-asking', ...who, title: cut(f.question.text), options: (Array.isArray(f.question.options) ? f.question.options : []).map((o) => cut(o)) });
      else items.push({ kind: 'feed-blocked', ...who, label: cut(f.label) });
    }
    const s = sessions[r.id];
    if (!s) continue;
    const who = { id: r.id, name: r.name };
    for (const d of s.dialogs || []) items.push({ kind: 'asking', ...who, requestId: cut(d.requestId), method: cut(d.method), title: cut(d.title), options: (Array.isArray(d.options) ? d.options : []).map((o) => cut(o)), since: isoOf(s.since) });
    // F3 (S3, S6): a saved queue that is not in pi yet, with the first line of each message; one older than 12 h or a command waits for queue-confirm.
    const queued = Array.isArray(s.queued) ? s.queued : [];
    if (queued.length) items.push({ kind: 'queue-lost', ...who, count: queued.length, lines: queued.map((m) => ({ text: cut(String(m.text).split('\n')[0]), ...(now - m.at > OLD_MS ? { old: true } : {}), ...(isCommand(m.text) ? { command: true } : {}) })) });
    const item = last[r.id];
    const text = typeof item === 'string' ? item : item && typeof item.text === 'string' ? item.text : null;
    // RP282: the limit says when the lane goes on by itself; a failed turn (no text of it travels: it can hold the raw answer of an API) needs someone.
    const limit = (s.state === 'idle' || (s.state === 'closed' && s.ended)) ? limitOf(item, now) : null;
    if (limit) items.push({ kind: 'session-limit', ...who, resetsAt: isoOf(limit.resetsAt), since: isoOf(limit.since) });
    else if (s.state === 'idle' && item && item.stop === 'error') items.push({ kind: 'turn-failed', ...who, since: isoOf(Number.isFinite(item.at) ? item.at : s.since) });
    else if (s.state === 'idle') {
      const next = text !== null ? nextLine(scrub(text)) : null;
      if (next) items.push({ kind: 'waiting', ...who, next, since: isoOf(s.since) });
      else if (Number.isFinite(s.since) && now - s.since > IDLE_MS) items.push({ kind: 'idle-no-order', ...who, since: isoOf(s.since) });
    }
    // RP283: a start that never came up; its cause is 'timeout', a category of the closed list or null.
    if (s.state === 'closed' && s.startFailed) items.push({ kind: 'session-start-failed', ...who, cause: s.startFailed.cause ? cut(s.startFailed.cause) : null, since: isoOf(s.startFailed.at) });
    if (s.state === 'closed' && s.ended && !limit) items.push({ kind: 'session-dead', ...who, cause: s.ended.cause ? cut(s.ended.cause) : null, since: isoOf(s.ended.at) });
    if (s.state !== 'closed' && s.mode && s.mode !== expectedMode) items.push({ kind: 'mode-not-super-yolo', ...who, mode: cut(s.mode), expected: expectedMode, fix: fixFor(expectedMode) });
  }
  // Clones of one remote list the same PRs: each counts once, under the clone whose branch is its head when there is one.
  const seen = new Set();
  for (const r of repos) {
    for (const p of prs[r.id] || []) {
      const key = prKey(p);
      if (seen.has(key) || gone.has(key)) continue;
      if (repos.some((x) => parked.has(`${x.id}:${p.number}`) && (prs[x.id] || []).some((y) => prKey(y) === key))) { seen.add(key); continue; } // snoozed on any clone that lists it
      // RP280: green only when the checks of its known head commit all ran and passed; a PR with no checks yet (CI not started) is not green.
      const passed = p.checks && p.checks.state === 'success' && typeof p.headOid === 'string' && p.headOid !== '';
      const kind = p.ready === true && passed ? 'pr-green' : p.checks && p.checks.state === 'failed' ? 'pr-red' : null;
      if (!kind) continue;
      seen.add(key);
      const owner = ownerOf(p);
      const at = owner || r;
      items.push({ kind, id: at.id, name: at.name, number: p.number, head: cut(p.head), title: cut(p.title, TITLE_MAX), clone: owner ? owner.name : null });
    }
  }
  items.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  const out = { panel: { ok, stale: stale === true }, items: items.slice(0, MAX_ITEMS) };
  if (items.length > MAX_ITEMS) out.truncated = true;
  return out;
}

// A counter that moves only when the content (items, panel, truncated) of a scope changes; `at` is never part of it. Each scope keeps its own
// fingerprint, so alternating scopes never move it; it starts at the clock (ms), so a restarted panel answers above any seq of an earlier run.
function createSeq() {
  let seq = Date.now();
  const prints = new Map();
  const at = new Map();
  return (content, scope = '') => {
    const p = JSON.stringify([content.panel, content.items, content.truncated === true]);
    if (prints.get(scope) !== p) { prints.set(scope, p); seq += 1; at.set(scope, seq); }
    return at.get(scope);
  };
}

// RP280: the PRs the panel merged, kept for a while: long enough for the Summary store to read GitHub again (catchUp reads at once and 5 s later).
const MERGED_HIDE_MS = 10 * 60000;
function createMergedMemo(ttlMs = MERGED_HIDE_MS) {
  const at = new Map();
  return {
    mark(key, now) { if (key) at.set(key, now); },
    keys(now) {
      for (const [k, t] of at) if (now - t >= ttlMs) at.delete(k);
      return [...at.keys()];
    },
  };
}

const CLOSED = { state: 'closed', since: null, mode: null, ended: null, dialogs: [] };

// Gathers the input of buildAttention for one request. Scope: the members of ?room= plus cfg.attentionRepos (F1b: a repo outside the room, such as
// repo-panel, joins the director's round), else cfg.attentionRepos, else the repos with an open (or dead, or failed to start) session.
// RP260: feed (id -> readFeed summaries) also brings into the default scope a repo whose feed session needs the person.
function collect({ cfg, room, host, store, lastOf, repoId, now, merged = [], feed = {} }) {
  const all = cfg.groups.flatMap((g) => g.repos).map((r) => ({ id: repoId(r.path), name: r.name || path.basename(r.path) }));
  const sessionOf = (id) => {
    try { return typeof host.attentionOf === 'function' ? host.attentionOf(id) : { ...CLOSED, state: host.stateOf(id) }; } catch { return CLOSED; }
  };
  const listed = Array.isArray(cfg.attentionRepos) ? cfg.attentionRepos : [];
  let ids;
  if (room !== undefined) {
    const found = (cfg.rooms || []).find((x) => x.name === room);
    if (!found) throw new HttpError(404, 'Unknown room');
    ids = new Set([...found.repos, ...listed]);
  } else if (listed.length) ids = new Set(listed);
  else ids = new Set(all.filter((r) => { const s = sessionOf(r.id); return s.state !== 'closed' || !!s.ended || !!s.startFailed || !!(s.queued && s.queued.length) || (feed[r.id] || []).some((f) => f && f.state === 'needs-you'); }).map((r) => r.id));
  const repos = [];
  const sessions = {};
  const prs = {};
  const last = {};
  const feedIn = {};
  for (const r of all.filter((x) => ids.has(x.id))) {
    if (Array.isArray(feed[r.id])) feedIn[r.id] = feed[r.id];
    let cached = null;
    try { cached = store && typeof store.cachedOf === 'function' ? store.cachedOf(r.id) : null; } catch { cached = null; }
    repos.push({ ...r, branch: cached ? cached.branch : null });
    prs[r.id] = cached ? cached.prs : null;
    sessions[r.id] = sessionOf(r.id);
    if (sessions[r.id].state === 'idle' || (sessions[r.id].state === 'closed' && sessions[r.id].ended)) { try { last[r.id] = lastOf(r.id); } catch { last[r.id] = null; } } // RP282: a dead one too, for the limit
  }
  return { repos, sessions, prs, last, now, merged, feed: feedIn, snoozed: cfg.snoozed || [], expectedMode: (cfg.pi && cfg.pi.permissionMode) || EXPECTED_MODE };
}

module.exports = { buildAttention, nextLine, limitOf, createSeq, collect, createMergedMemo, prKey, MAX_ITEMS, IDLE_MS, EXPECTED_MODE, MERGED_HIDE_MS };
