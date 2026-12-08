'use strict';
// RP257a: the Gentle Shell desktop feed, read only. Each live session publishes a snapshot in <agentDir>/desktop/sessions/<name>.json
// (gentle-shell.desktop-feed/v1); this module turns them into one clean summary per session, per configured repo, without tokens.
// Every string goes through the server's redaction, a summary is built field by field (a raw snapshot never gets out), a dead pid
// or a session the panel hosts itself counts as nothing, and an unknown format only warns, so the panel works as before.
// Ported from sala-kit/src/feed.js (readFeed); the actions of that file are RP257b (server/desktopaction.js), which find their
// target here with findSession.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { redactText } = require('./redact.js');

const FEED_SCHEMA = 'gentle-shell.desktop-feed/v1';
const MAX_SNAPSHOT = 1024 * 1024;
// Format characters (bidi, zero width) go BEFORE the redaction: one hidden inside a secret would hide it from the patterns.
const FORMAT = /\p{Cf}/gu;

// REPO_PANEL_FEED_ROOTS (separated by the path delimiter) replaces the agent dirs when it is a non-empty string.
function feedRoots(env = process.env, home = os.homedir()) {
  const custom = env.REPO_PANEL_FEED_ROOTS;
  if (typeof custom === 'string' && custom) return custom.split(path.delimiter).filter(Boolean);
  return [path.join(home, '.gentle-shell', 'agent'), path.join(home, '.pi', 'agent')];
}

// One line of clean, redacted text, at most `max` characters; anything but a string is empty (an object could throw in String()).
// `scrub` (the panel token) and the redaction run BEFORE the cut, so the cut never leaves half a secret.
const cleanText = (scrub) => (value, max = 500) => (typeof value === 'string' ? redactText(scrub(value.replace(FORMAT, ''))).replace(/\s+/g, ' ').trim().slice(0, max) : '');
const clip = cleanText((s) => s);

function samePath(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function inside(dir, root) {
  const d = samePath(dir);
  const r = samePath(root);
  return d === r || d.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function sessionState(snap) {
  const state = snap.activity && snap.activity.state;
  if (snap.pendingQuestion || state === 'blocked') return 'needs-you';
  return state === 'working' || state === 'waiting' ? state : 'idle';
}

// RP259: the id is what an answer must name (only a plain name, like the action checks); a question is terminal-only unless it says
// `false`, the same reading findSession makes before it lets an answer through. Every option an answer can name (64) is given, so
// the page sees a consent wherever it is; a question with more has no id: it is answered in its tab.
const CALL_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_OPTIONS = 64;
function question(q, clip) {
  if (!q || typeof q !== 'object') return null;
  const options = Array.isArray(q.options) ? q.options : [];
  return {
    id: typeof q.toolCallId === 'string' && CALL_ID.test(q.toolCallId) && options.length <= MAX_OPTIONS ? q.toolCallId : null,
    kind: clip(q.kind, 32),
    text: clip(typeof q.question === 'string' ? q.question : q.label, 2000),
    options: options.slice(0, MAX_OPTIONS).map((o) => clip(o && o.label, 200)),
    terminalOnly: q.terminalOnly !== false,
  };
}

function summary(snap, name, clip) {
  const id = snap.identity;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    id: clip(typeof id.sessionId === 'string' ? id.sessionId : name, 128),
    mode: clip(id.mode, 16),
    state: sessionState(snap),
    label: clip(snap.activity && snap.activity.label),
    question: question(snap.pendingQuestion, clip),
    context: num(snap.context && snap.context.percent),
    cost: num(snap.cost && snap.cost.total),
  };
}

// One snapshot: { snap } or { warning }; null when it is skipped without a word (not a plain file).
function readSnapshot(dir, file, clip) {
  const full = path.join(dir, file);
  const stat = fs.lstatSync(full, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) return null;
  if (stat.size > MAX_SNAPSHOT) return { warning: `${clip(file, 140)}: larger than 1 MiB` };
  let snap;
  try {
    snap = JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch {
    return { warning: `${clip(file, 140)}: not valid JSON` };
  }
  if (!snap || snap.schema !== FEED_SCHEMA) {
    const schema = snap && typeof snap.schema === 'string' ? clip(snap.schema, 80) : 'no schema';
    return { warning: `${clip(file, 140)}: unknown format ${schema}; only ${FEED_SCHEMA} is read` };
  }
  if (!snap.identity || typeof snap.identity !== 'object') return { warning: `${clip(file, 140)}: no identity` };
  return { snap };
}

// The same agent dir named twice (a junction, a trailing `.`) is read once.
function uniqueRoots(roots) {
  const seen = new Set();
  return roots.filter((root) => {
    let real;
    try {
      real = fs.realpathSync(root);
    } catch {
      real = path.resolve(root);
    }
    if (seen.has(samePath(real))) return false;
    seen.add(samePath(real));
    return true;
  });
}

function sessionFiles(root, warnings, clip) {
  const dir = path.join(root, 'desktop', 'sessions');
  try {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!stat) return [];
    if (!stat.isDirectory()) {
      warnings.push(`${clip(root, 300)}: the feed is not a plain folder`);
      return [];
    }
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  } catch (err) {
    warnings.push(`${clip(root, 300)}: the feed could not be read (${err.code || 'error'})`);
    return [];
  }
}

// Every live snapshot of `roots` that belongs to one of `repos` (the deepest holding its folder) and that the panel does not host:
// { root, name, snap, repo }. `hosted` are the { sessionId, pid } of the sessions the panel runs itself.
function* liveSnapshots({ roots, repos, hosted, alive, text, warnings }) {
  const deepestFirst = [...repos].sort((a, b) => path.resolve(b.path).length - path.resolve(a.path).length);
  const hostedIds = new Set(hosted.map((h) => h && h.sessionId).filter((s) => typeof s === 'string' && s));
  const hostedPids = new Set(hosted.map((h) => h && h.pid).filter((p) => Number.isInteger(p) && p > 0));
  for (const root of uniqueRoots(roots)) {
    const dir = path.join(root, 'desktop', 'sessions');
    for (const file of sessionFiles(root, warnings, text)) {
      let read;
      try {
        read = readSnapshot(dir, file, text);
      } catch (err) {
        read = { warning: `${text(file, 140)}: could not be read (${err.code || 'error'})` };
      }
      if (!read) continue;
      if (read.warning) {
        warnings.push(read.warning);
        continue;
      }
      const { identity } = read.snap;
      if (!alive(identity.pid)) continue;
      if (hostedIds.has(identity.sessionId) || hostedPids.has(identity.pid)) continue;
      const cwds = [identity.cwd, identity.realCwd].filter((c) => typeof c === 'string' && c && path.isAbsolute(c));
      const repo = deepestFirst.find((r) => cwds.some((c) => inside(c, r.path)));
      if (!repo) continue;
      yield { root, name: file.slice(0, -'.json'.length), snap: read.snap, repo };
    }
  }
}

// { sessions: { <repo id>: [summary] }, warnings }. `repos` are { id, path }; a session belongs to the deepest repo holding its folder.
// `hosted` sessions are shown by the chat, never again here.
// `scrub` removes what only the caller knows (the panel token) from every text before it is redacted and cut.
function readFeed({ roots = feedRoots(), repos = [], hosted = [], alive = isAlive, scrub = (s) => s } = {}) {
  const text = cleanText(scrub);
  const sessions = Object.fromEntries(repos.map((r) => [r.id, []]));
  const warnings = [];
  for (const { name, snap, repo } of liveSnapshots({ roots, repos, hosted, alive, text, warnings })) {
    try {
      sessions[repo.id].push(summary(snap, name, text));
    } catch {
      warnings.push(`${text(name, 140)}: could not be read (bad fields)`); // one snapshot never takes the whole feed down
    }
  }
  return { sessions, warnings };
}

// RP257b: the session `sessionId` of `repo` as a target of an action, or null when it is not live, not of that repo or hosted.
// The inbox is looked for under the agent dir the snapshot was READ from, never the one it claims (identity.agentDir).
// `question` keeps the raw option labels: the consent check must see them before any cleaning.
// RP301: `repos` (default [repo]) are every repo the caller knows; a snapshot whose deepest repo is another one is never `repo`'s.
function findSession({ roots = feedRoots(), repo, repos = [repo], sessionId, hosted = [], alive = isAlive } = {}) {
  if (!repo || typeof sessionId !== 'string' || !sessionId) return null;
  for (const { root, name, snap, repo: owner } of liveSnapshots({ roots, repos, hosted, alive, text: clip, warnings: [] })) {
    if (owner.id !== repo.id || snap.identity.sessionId !== sessionId) continue;
    const q = snap.pendingQuestion;
    const mode = snap.permission && typeof snap.permission.mode === 'string' ? snap.permission.mode : null;
    return {
      root,
      name,
      sessionId,
      mode,
      question: q && typeof q === 'object' ? {
        id: typeof q.toolCallId === 'string' ? q.toolCallId : null,
        kind: typeof q.kind === 'string' ? q.kind : '',
        terminalOnly: q.terminalOnly !== false,
        options: Array.isArray(q.options) ? q.options.map((o) => (o && typeof o.label === 'string' ? o.label : '')) : [],
      } : null,
    };
  }
  return null;
}

module.exports = { readFeed, findSession, feedRoots, FEED_SCHEMA };
