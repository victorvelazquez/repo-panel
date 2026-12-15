'use strict';
// HTTP layer: host and token checks, routes, static files and the server factory.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const lib = require('../lib.js');
const view = require('../public/view.js');
const { HttpError } = require('./errors.js');
const { firstLine, withContext, withPriority, singleFlight, stats, git, gh } = require('./exec.js');
const { createPerf, createStallWatch } = require('./perf.js');
const { fetchRepo } = require('./fetcher.js');
const { loadConfig, saveConfig, findRepo, roomIssues, cleanAutopilot, effectiveAutopilot, holdOf } = require('./config.js');
const { resolveRuntime, handshake } = require('./piruntime.js');
const { localState, diffText } = require('./local.js');
const { listFiles, readFile, readImage } = require('./files.js');
const { readNotes, saveNotes } = require('./notes.js');
const { prState, mergePr, rerunFailed } = require('./github.js');
const { roadmapState } = require('./roadmap.js');
const { addRepo, removeRepo, setSnoozed, setDismissed, scanFolder } = require('./repos.js');
const { piSend, rpcPiStatus, sendLock } = require('./pi.js');
const { readState } = require('./state.js');
const { requirementsFor, autopilotRequirementsFor, prerequisites } = require('./requirements.js');
const { roomsState, createRoom, removeRoom, assignRoom } = require('./rooms.js');
const { queueFor, conformityFor } = require('./queue.js');
const { summaryFor } = require('./summary.js');
const { jobsOf, jobNamesOf } = require('./jobs.js');
const { subagentsOf } = require('./presence.js');
const { createSummaryStore } = require('./summarystore.js');
const { createCodeWatch } = require('./codewatch.js'); // RP201
const { createEventHub } = require('./events.js');
const { createNotifier } = require('./notifier.js');
const { createRpcHost, rpcApi, keptMode } = require('./rpchost.js');
const { buildAttention, collect, createSeq, createMergedMemo, prKey, limitOf } = require('./attention.js'); // F1
const { terminalAnswer } = require('./terminal.js');
const { readUsage, usageFile } = require('./usage.js');
const { readFeed, findSession, feedRoots } = require('./desktopfeed.js'); // RP257a
const { sendAction } = require('./desktopaction.js'); // RP257b
const { sessionsState, chatState, chatResult, chatImage, adoptSession, releaseSession, adoptIfNone, replaceAdopted } = require('./sessions.js');
const { readSettings, writeSetting } = require('./settings.js');
const remote = require('./remote.js');
const push = require('./push.js');
const { createQueueStore } = require('./queuestore.js'); // F3
const { createModeLog } = require('./modelog.js'); // RP279
const { createAutopilot, setModeChecked, reportFor, markSeen, revertDecision, setRoomModeChecked, reportForRoom } = require('./autopilot.js'); // RP296, RP297a, RP297b, RP298a
const { createRoomOrders } = require('./roomorders.js'); // RP221
const { createSessionOpener, feedSessionsFor } = require('./roomsession.js'); // RP248
const { createRoomReport } = require('./roomreport.js'); // RP229
const { createRoomWake } = require('./roomwake.js'); // RP223
const { createLatido } = require('./latido.js'); // RP286
const { colaOfRoom } = require('./cola.js'); // RP256a
const { baseBranchOf } = require('./local.js');

const ROOT = path.join(__dirname, '..');
const TOKEN = crypto.randomBytes(24).toString('hex');
// F1, F3: an answer that carries text a session or a person wrote never carries the token.
const scrub = (s) => s.split(TOKEN).join('[token]');
const scrubbed = (v) => JSON.parse(scrub(JSON.stringify(v)));

// RP76: these POSTs only calculate; every other POST is an action of the person and goes through the interactive lane.
const READ_ONLY_POSTS = new Set(['POST /api/queue', 'POST /api/conformity']);
// RP291: the only body fields POST /api/pi takes.
const PI_BODY_KEYS = new Set(['id', 'command', 'pr', 'scope', 'args']);
// RP80b: after these actions end (success or failure) the store catches up that repo, fire-and-forget.
const CATCH_UP_POSTS = new Set(['POST /api/merge', 'POST /api/rerun', 'POST /api/fetch', 'POST /api/pi']);
// No client, no work: a store that has never been asked (awake() false) is left alone; a store without awake() is always called.
const catchUp = (store, id) => { if (store && (typeof store.awake !== 'function' || store.awake())) Promise.resolve().then(() => store.catchUp(id)).catch(() => {}); };
// F1: the text of the last agent message of a repo's chat, or null.
// The last agent item of the adopted session: { text, stop, at } (at in ms), or null. RP282: `stop` says whether that turn failed, `at` when.
const lastAgentItem = (id, base) => { const items = chatState(id, undefined, 5, base).items || []; for (let i = items.length - 1; i >= 0; i -= 1) if (items[i].role === 'assistant') { const it = items[i]; const at = Date.parse(it.at); return { text: it.text, stop: it.stop || null, at: Number.isFinite(at) ? at : null }; } return null; };
// RP282: until when (ms) the usage limit named by the last failed turn of a repo holds, or null; the host holds its saved queue until then.
const limitUntil = (id, base) => { const l = limitOf(lastAgentItem(id, base), Date.now(), 60000); return l ? l.resetsAt : null; }; // through the host's minute after the reset
const query = (u) => Object.fromEntries(new URL(u, 'http://x').searchParams);

// RP280: a merged PR leaves GET /api/attention at once: its key (from the cached list of that repo) is remembered until the store reads GitHub again.
// RP296: the autopilot merges through here too.
async function mergeAndMark(d, repo, number, method, deleteBranch) {
  const out = await (d.mergePr || mergePr)(repo, number, method, deleteBranch);
  let cached = null;
  try { cached = d.summaryStore && typeof d.summaryStore.cachedOf === 'function' ? d.summaryStore.cachedOf(repo.id) : null; } catch { cached = null; }
  const p = cached && Array.isArray(cached.prs) ? cached.prs.find((x) => x.number === number) : null;
  if (p) d.mergedPrs.mark(prKey(p), Date.now());
  return out;
}

// RP296: the branch and cleanliness of a repo's working tree for the autopilot; the panel's own `.panel/` never counts as a change.
async function treeOf(repo) {
  const [cur, st, base] = await Promise.all([git(repo.path, ['symbolic-ref', '--short', '-q', 'HEAD']), git(repo.path, ['status', '--porcelain']), baseBranchOf(repo)]);
  if (cur.code !== 0 || st.code !== 0) return null;
  const dirty = st.stdout.split('\n').map((l) => l.slice(3).replace(/^"/, '')).some((p) => p && !p.startsWith('.panel/'));
  return { current: cur.stdout.trim(), base, dirty };
}

// RP296: the files a PR changes, for the autopilot's `hold` rule; a failure throws, so the PR is never merged on a guess.
async function prFilesOf(repo, number) {
  const r = await gh(repo.path, ['pr', 'view', String(number), '--json', 'files'], { timeout: 20000 });
  if (r.code !== 0) throw new Error('gh pr view failed');
  const files = JSON.parse(r.stdout).files;
  // gh gives at most the first 100 files: a list that long may hide a held one, so it is never read as complete.
  if (!Array.isArray(files) || files.length >= 100) throw new Error('gh pr view gave no complete list of files');
  return files.map((f) => f.path);
}

// What the page may know of the runtimes: ids, labels, versions and state; never a command or a folder.
const piState = (r) => ({
  mode: r.mode,
  active: r.active ? r.active.id : null,
  ...(r.problem ? { problem: r.problem } : {}),
  candidates: r.candidates.map((c) => ({ id: c.id, label: c.label, version: c.version, available: c.available, ...(c.reason ? { reason: c.reason } : {}), active: !!(r.active && r.active.id === c.id) })),
});

// RPC1a: only `auto` or the id of a runtime detected as available can be chosen; the body carries nothing else (no command, no folder).
async function setPiRuntime(b, deps) {
  const found = await resolveRuntime(deps);
  const allowed = new Set(['auto', ...found.candidates.filter((c) => c.available).map((c) => c.id)]);
  const keys = b && typeof b === 'object' && !Array.isArray(b) ? Object.keys(b) : null;
  if (!keys || keys.length !== 1 || keys[0] !== 'runtime' || typeof b.runtime !== 'string' || !allowed.has(b.runtime)) throw new HttpError(400, 'runtime must be auto or a detected pi runtime');
  const cfg = loadConfig();
  saveConfig({ ...cfg, pi: { ...(cfg.pi || {}), runtime: b.runtime } });
  return piState(await resolveRuntime(deps));
}

// RP257a, RP260: the feed of the configured repos, redacted, without the token and without the sessions this server hosts. One reader for
// GET /api/feed, the attention list and the notifier, so none of them can show a hosted session twice.
const feedRepos = () => loadConfig().groups.flatMap((g) => g.repos).map((r) => ({ id: lib.repoId(r.path), path: r.path, name: r.name || path.basename(r.path) }));
const readFeedOf = (d, repos = feedRepos()) => scrubbed(readFeed({
  scrub,
  roots: d.feedRoots || feedRoots(),
  repos: repos.map(({ id, path: p }) => ({ id, path: p })),
  hosted: typeof d.rpcHost.hosted === 'function' ? d.rpcHost.hosted() : [],
}));
// The attention list must answer even when the feed cannot be read.
const feedSessionsOf = (d) => { try { return readFeedOf(d).sessions; } catch { return {}; } };

// F4: never throws; a store that cannot say is taken as working.
const storeOk = (store) => { try { return !store || typeof store.health !== 'function' || store.health().ok !== false; } catch { return true; } };

const routes = {
  // RP201: ONE boolean (never the fingerprint): true when the files of the server on disk are not the code it started with. It only informs; it is behind the token and the login like every API route.
  // F4, RP402: and `ok`, false when the Summary store has not finished reading any repo for more than 2 minutes (true without a store).
  'GET /api/server-state': (q, b, d) => ({ stale: d.codeWatch.stale() === true, ok: storeOk(d.summaryStore) }),
  // F1: everything a director must act on in one call, from memory only. The token is scrubbed from the answer, even when a session printed it.
  'GET /api/attention': (q, b, d) => {
    const now = Date.now();
    const input = collect({ cfg: loadConfig(), room: q.room, host: d.rpcHost, store: d.summaryStore, lastOf: (id) => lastAgentItem(id, d.sessionsDir), repoId: lib.repoId, now, merged: d.mergedPrs.keys(now), feed: feedSessionsOf(d) });
    const content = JSON.parse(scrub(JSON.stringify(buildAttention({ ...input, stale: d.codeWatch.stale() === true, ok: storeOk(d.summaryStore), scrub }))));
    return { seq: d.attentionSeq(content, q.room === undefined ? '' : `room:${q.room}`), at: new Date().toISOString(), ...content };
  },
  'GET /api/config': () => {
    const cfg = loadConfig();
    return {
      snoozed: cfg.snoozed,
      dismissed: cfg.dismissed || [],
      rooms: cfg.rooms || [],
      roomIssues: roomIssues(cfg),
      groups: cfg.groups.map((g) => ({
        name: g.name,
        repos: g.repos.map((r) => ({ id: lib.repoId(r.path), path: r.path, name: path.basename(r.path) })),
      })),
    };
  },
  'GET /api/local': (q) => localState(findRepo(q.id)),
  'GET /api/prs': (q) => prState(findRepo(q.id)),
  'GET /api/roadmap': (q) => roadmapState(findRepo(q.id)),
  'GET /api/requirements': (q) => requirementsFor(findRepo(q.id)),
  'GET /api/state': (q) => readState(findRepo(q.id)),
  'GET /api/pi-status': (q, b, d) => rpcPiStatus(findRepo(q.id), d.rpcHost), // RPC2-2: `tail` and `fresh` are accepted and ignored
  'GET /api/rooms': () => roomsState(),
  'GET /api/summary': (q, b, d) => summaryFor(d, q),
  // RP80: the board is answered from the store's memory (reads nothing); the refresh answers at once and reads in the background.
  'GET /api/board': (q, b, d) => {
    if (!d.summaryStore) throw new HttpError(404, 'No board');
    if (q.since !== undefined && !/^\d+$/.test(q.since)) throw new HttpError(400, 'since must be an integer >= 0');
    return d.summaryStore.board(q.since === undefined ? 0 : Number(q.since));
  },
  'POST /api/board/refresh': (q, b, d) => {
    const store = d.summaryStore;
    if (!store) throw new HttpError(404, 'No board');
    if (b.id !== undefined && typeof b.id !== 'string') throw new HttpError(400, 'id must be a string');
    if (b.id !== undefined) findRepo(b.id); // an unknown repo is a 404 before anything starts
    Promise.resolve().then(() => (b.id === undefined ? store.refreshAll() : store.catchUp(b.id))).catch(() => {});
    return { started: true };
  },
  'GET /api/sessions': (q, b, d) => sessionsState(q.id, d.sessionsDir, d.sessionOf),
  'GET /api/chat': (q, b, d) => chatState(q.id, q.session, q.limit, d.sessionsDir),
  // RP106b: the cleaned start of the text of one tool result; 403 unless `chat.showResults` is true in config.json, and never for `read`.
  'GET /api/chat/result': (q, b, d) => chatResult(q.id, q.call, d.sessionsDir),
  // RP240: the bytes of one image of a user message, not JSON (see RAW).
  'GET /api/chat/image': (q, b, d) => ({ [RAW]: chatImage(q.id, q.entry, q.n, d.sessionsDir) }),
  // RP111b: the options the page may read and write, a CLOSED list (server/settings.js); never the whole configuration.
  'GET /api/settings': () => readSettings(),
  // RP118: the line to open the session of a repo in a normal terminal (read only; the server writes it so a folder or an id can never become another command).
  'GET /api/terminal': (q, b, d) => terminalAnswer(d.rpcHost, q.id),
  'POST /api/settings': (q, b) => {
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'The body must be an object { key, value }');
    return writeSetting(b.key, b.value);
  },
  // RP62: the Claude usage file, read on every request (no cache); a missing or broken file is a normal 200 with available false.
  'GET /api/usage': (q, b, d) => readUsage({ file: d.usageFile || usageFile() }),
  // RP257a: what each Gentle Shell session of the machine does, per configured repo, redacted and without the ones this server hosts; the token is scrubbed too.
  'GET /api/feed': (q, b, d) => readFeedOf(d),
  // RP257b: one action of the closed list ({ id, session, kind, args }) to a feed session of that repo the panel does not host; the
  // answer of the session, redacted and without the token. Refusals and owner errors are { ok: false, error } (200).
  'POST /api/feed/action': async (q, b, d) => {
    if (!b || typeof b !== 'object' || Array.isArray(b) || typeof b.session !== 'string' || typeof b.kind !== 'string' || !('args' in b)) {
      throw new HttpError(400, 'The body must be { id, session, kind, args }');
    }
    const repo = findRepo(b.id);
    const target = findSession({
      roots: d.feedRoots || feedRoots(),
      repo: { id: lib.repoId(repo.path), path: repo.path },
      sessionId: b.session,
      hosted: typeof d.rpcHost.hosted === 'function' ? d.rpcHost.hosted() : [],
    });
    if (!target) throw new HttpError(404, 'No live session of that repo with that id in the feed');
    return scrubbed(await sendAction(target, b.kind, b.args, { scrub, ...(d.feedActionTimeoutMs ? { timeoutMs: d.feedActionTimeoutMs } : {}) }));
  },
  'GET /api/prerequisites': (q, b, d) => prerequisites(undefined, d.piRuntime ? () => resolveRuntime(d.piRuntime) : undefined),
  // RPC1a: spawns nothing unless ?check=1, which starts the active runtime once (`get_state`) and ends it.
  'GET /api/pi-runtime': async (q, b, d) => {
    const found = await resolveRuntime(d.piRuntime);
    const out = piState(found);
    if (q.check === '1') {
      // The last check is reused for 5 s (ok or failed): the page cannot make the panel spawn the runtime over and over.
      const now = d.now || Date.now;
      const id = found.active ? found.active.id : null;
      if (!d.piCheck || d.piCheck.id !== id || now() - d.piCheck.at >= 5000) {
        const check = found.active ? await handshake(found.active, d.piRuntime) : { ok: false, error: found.problem };
        d.piCheck = { at: now(), id, check };
      }
      out.check = d.piCheck.check;
    }
    return out;
  },
  'POST /api/pi-runtime': (q, b, d) => setPiRuntime(b, d.piRuntime),
  'GET /api/diff': (q) => diffText(findRepo(q.id)),
  // RP65: the file explorer; the repo comes only from the config by id, the path is validated and matched against git's own listing.
  'GET /api/files': (q) => listFiles(findRepo(q.id)),
  'GET /api/file': (q) => readFile(findRepo(q.id), q.path),
  // RP268: the bytes of one image of the repo (same guards as GET /api/file), not JSON (see RAW).
  'GET /api/file/image': async (q) => ({ [RAW]: await readImage(findRepo(q.id), q.path) }),
  // RP93: the notes of a repo, one fixed file (see server/notes.js); the repo comes from the config by id, never a path from the page.
  'GET /api/notes': (q) => readNotes(findRepo(q.id)),
  'POST /api/notes': (q, b) => saveNotes(findRepo(b && b.id), b),
  'POST /api/fetch': async (q, b) => {
    const repo = findRepo(b.id);
    const r = await fetchRepo(repo, { prune: true, lane: 'user' });
    if (r.code !== 0) throw new HttpError(502, firstLine(r.stderr) || 'git fetch failed');
    return { ok: true };
  },
  // RP280: a merged PR leaves GET /api/attention at once: its key (from the cached list of that repo) is remembered until the store reads GitHub again.
  'POST /api/merge': (q, b, d) => mergeAndMark(d, findRepo(b.id), Number(b.number), b.method, !!b.deleteBranch),
  // RP296: the autopilot of every configured repo (mode, hold and where its run is), and the mode of one repo; sending the mode again clears a pause.
  // RP296f: `hold` is what the autopilot holds (public/ until the person writes a list) and `holdChosen` whether they did.
  // RP298a: `mode` is the one the repo runs with; while its room has a mode set it is the room's, and `room` names it.
  'GET /api/autopilot': (q, b, d) => { const cfg = loadConfig(); return { repos: Object.fromEntries(cfg.groups.flatMap((g) => g.repos).map((r) => { const id = lib.repoId(r.path); const a = effectiveAutopilot(r, id, cfg.rooms); return [id, { ...a, hold: holdOf(a), holdChosen: Array.isArray(a.hold), ...d.autopilot.status(id) }]; })) }; },
  // RP296f: what one repo needs before its autopilot turns on ({ ready, missing, results, summary }).
  // RP297a: the report of the last automatic period of one repo, and «confirm» of a provisional decision (only marks it as seen in the log).
  'GET /api/autopilot/report': (q) => reportFor(q.id),
  'POST /api/autopilot/seen': (q, b) => markSeen(b && b.id, b && b.requestId),
  'POST /api/autopilot/revert': (q, b, d) => revertDecision(b && b.id, b && b.requestId, b && b.option, d.rpcHost), // RP297b
  'GET /api/autopilot/requirements': (q, b, d) => d.autopilotReady(findRepo(q.id)),
  // RP296f: turning the autopilot on in a repo that does not meet its requirements is refused with 409; off always works.
  'POST /api/autopilot': async (q, b, d) => {
    const id = b && b.id;
    const autopilot = await setModeChecked(id, b && b.mode, b && b.hold, d.autopilotReady);
    d.autopilot.reset(id);
    return { autopilot, ...d.autopilot.status(id) };
  },
  'POST /api/rerun': (q, b) => rerunFailed(findRepo(b.id), Number(b.number)),
  'POST /api/snooze': (q, b) => setSnoozed(b.id, Number(b.number), !!b.on, !!b.wasReady),
  'POST /api/dismiss': (q, b) => setDismissed(b.id, !!b.on),
  // RP291: a field the route does not know is a 400, never ignored: the browser cannot slip anything else into the order.
  'POST /api/pi': (q, b, d) => {
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some((k) => !PI_BODY_KEYS.has(k))) throw new HttpError(400, 'The body of /api/pi takes only id, command, pr, scope and args');
    return piSend(findRepo(b.id), b.command, d.rpcHost, d.requirements, { pr: b.pr, prs: d.prs, lock: d.lock, jobs: d.jobsOf, jobNames: d.jobNamesOf, args: b.args, ...(b.scope !== undefined ? { scope: b.scope, autopilotReqs: d.autopilotReady } : {}) });
  },
  // RP99: a session cannot be adopted while the repo has one live or starting (a start takes up to five minutes): it would end with the adopted session in the chat and another one running.
  'POST /api/sessions/adopt': (q, b, d) => {
    if (d.rpcHost && d.rpcHost.stateOf(b && b.id) !== 'closed') throw new HttpError(409, 'This repo has a session running: close it first');
    return adoptSession(b.id, b.session, d.sessionsDir, d.sessionOf);
  },
  'POST /api/sessions/release': (q, b, d) => releaseSession(b.id, d.sessionsDir, d.sessionOf),
  // RPC1b: pi sessions in RPC mode, one per repo; the repo comes from the config by id and no program, folder or argument comes from the page.
  'POST /api/rpc/start': (q, b, d) => rpcApi(d.rpcHost).start(b),
  // RP98: closes the session of ONE repo (the process is stopped, also while it starts) and releases its adoption, so the chat comes back to the list of sessions; the repo comes from the config by id.
  'POST /api/rpc/close': async (q, b, d) => { const status = await rpcApi(d.rpcHost).close(b); await releaseSession(b.id, d.sessionsDir, d.sessionOf); return status; },
  'POST /api/rpc/prompt': (q, b, d) => rpcApi(d.rpcHost).prompt(b),
  'POST /api/rpc/steer': (q, b, d) => rpcApi(d.rpcHost).steer(b),
  'POST /api/rpc/abort': (q, b, d) => rpcApi(d.rpcHost).abort(b),
  'POST /api/rpc/clear-queue': async (q, b, d) => scrubbed(await rpcApi(d.rpcHost).clearQueue(b)), // RP236; F3: with the session closed it empties the saved queue
  'POST /api/rpc/queue-confirm': async (q, b, d) => scrubbed(await rpcApi(d.rpcHost).queueConfirm(b)), // F3: a saved queue with messages older than 12 h may go
  'POST /api/rpc/bash': (q, b, d) => rpcApi(d.rpcHost).bash(b), // RP245b: ! and !! from the chat
  'POST /api/rpc/abort-bash': (q, b, d) => rpcApi(d.rpcHost).abortBash(b), // RP245b: Stop of a running shell command
  'POST /api/rpc/renew': (q, b, d) => rpcApi(d.rpcHost).renew(b), // RP264: a new session on the same pi
  'POST /api/rpc/dialog': (q, b, d) => rpcApi(d.rpcHost).dialog(b),
  // RPC2b-1: the state of EVERY configured repo (closed by default), from the host's memory: nothing starts and nothing is read.
  'GET /api/rpc/states': (q, b, d) => ({ states: Object.fromEntries(loadConfig().groups.flatMap((g) => g.repos).map((r) => { const id = lib.repoId(r.path); return [id, d.rpcHost.stateOf(id)]; })) }),
  'GET /api/rpc/status': (q, b, d) => rpcApi(d.rpcHost).status(q),
  // RP139: the share of the context window the session uses, as three clean numbers (read-only: it changes no setting of pi).
  'GET /api/rpc/context': (q, b, d) => rpcApi(d.rpcHost).context(q),
  // RP140: compacts the context of the session by hand (the server decides if it may; it changes no setting of pi).
  'POST /api/rpc/compact': (q, b, d) => rpcApi(d.rpcHost).compact(b),
  'POST /api/queue': (q, b) => queueFor(b),
  'POST /api/conformity': (q, b) => conformityFor(b),
  'POST /api/repos': (q, b) => addRepo(b.path, b.group),
  'POST /api/repos/remove': (q, b) => { removeRepo(b.id); return { ok: true }; },
  'POST /api/rooms/create': (q, b) => createRoom(b.name, b.path),
  'POST /api/rooms/remove': (q, b) => removeRoom(b.name),
  'POST /api/rooms/assign': (q, b) => assignRoom(b.id, b.room),
  // RP221: the pause, the cap per member and per hour (RP300) and the log of a room's orders. No route sends a room order: the room proposes them from RP244 on.
  'GET /api/room/orders': (q, b, d) => d.roomOrders.state(q.room),
  'POST /api/room/pause': (q, b, d) => d.roomOrders.setPaused(b.room, b.paused),
  // RP286: the last heartbeat and hourly summary the server wrote in a room's log.
  'GET /api/room/latido': (q, b, d) => d.latido.last(q.room),
  // RP256a: the queue of a room (sala.json in its folder): its open tasks in waves and why the others wait. Computed on each request.
  'GET /api/room/cola': (q) => colaOfRoom(q.room),
  // RP298a: the autopilot of a whole room (refused with 409 when a member does not meet its requirements; off always works; null stops the room
  // driving its members, who run with their own mode again) and its joined report.
  'POST /api/room/autopilot': async (q, b, d) => {
    const saved = await setRoomModeChecked(b && b.room, b && b.mode, d.autopilotReady);
    for (const id of saved.members) d.autopilot.reset(id);
    return saved;
  },
  'GET /api/room/autopilot/report': (q) => reportForRoom(q.room),
  // RP229: /informe in a room's chat: the state of its members, as data, to the room's own session; never to a member.
  'POST /api/room/report': (q, b, d) => d.roomReport.report(b.room),
  // RP179: Web Push. The key is the PUBLIC one; the private key stays in push.json. A device is only a push-service endpoint (see server/push.js).
  'GET /api/push/key': (q, b, d) => ({ key: d.pusher.store.vapid().publicKey }),
  'POST /api/push/subscribe': (q, b, d) => { if (!d.pusher.store.add(b)) throw new HttpError(400, 'Not a push service endpoint, or too many devices'); return { ok: true }; },
  'POST /api/push/unsubscribe': (q, b, d) => ({ ok: d.pusher.store.remove(b && b.endpoint) }),
  'POST /api/push/test': async (q, b, d) => ({ sent: await d.pusher.test() }),
  'GET /api/scan': (q) => ({ repos: scanFolder(q.dir) }),
};

const STATIC = {
  '/view.js': ['view.js', 'text/javascript; charset=utf-8'],
  '/highlight.js': ['highlight.js', 'text/javascript; charset=utf-8'],
  '/resumen.js': ['resumen.js', 'text/javascript; charset=utf-8'],
  '/notify.js': ['notify.js', 'text/javascript; charset=utf-8'], // RP178: the pure part of the notifications
  '/data.js': ['data.js', 'text/javascript; charset=utf-8'],
  '/feed.js': ['feed.js', 'text/javascript; charset=utf-8'],
  '/tabs.js': ['tabs.js', 'text/javascript; charset=utf-8'],
  '/chat.js': ['chat.js', 'text/javascript; charset=utf-8'],
  '/board.js': ['board.js', 'text/javascript; charset=utf-8'],
  '/actions.js': ['actions.js', 'text/javascript; charset=utf-8'],
  '/viewport.js': ['viewport.js', 'text/javascript; charset=utf-8'], // RP180: the visible height on a phone
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/kletus-dev.svg': ['kletus-dev.svg', 'image/svg+xml'], // RP102: the logo of the header
  '/icon.svg': ['icon.svg', 'image/svg+xml'], // RP102: the K of the logo, the icon of the tab
  '/K-icon.svg': ['K-icon.svg', 'image/svg+xml'], // RP185: the base of the person
  '/apple-touch-icon.png': ['apple-touch-icon.png', 'image/png'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
  '/icon-maskable-512.png': ['icon-maskable-512.png', 'image/png'],
  '/favicon.ico': ['favicon.ico', 'image/x-icon'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'], // RP179: the service worker of the push
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
};
// RP179: these carry no data, so the remote host serves them without the login (an installed app fetches them before it has a cookie).
// RP185: the same for the icons of the install (K-icon.svg is only the base and stays behind the login).
const OPEN_STATIC = new Set(['/sw.js', '/manifest.webmanifest', '/icon.svg', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/favicon.ico']);

// RP215: a message with images (up to 4 of 5 MB, in base64) needs more than the 1 MB of every other route; only the send routes get it.
const BIG_BODY = new Set(['POST /api/rpc/prompt', 'POST /api/rpc/steer']);
const BIG_BODY_MAX = 16 * 1024 * 1024;
function readBody(req, max = 1e6) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > max) { reject(new HttpError(413, 'Body too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new HttpError(400, 'Invalid JSON')); } });
  });
}

// RP240: a route that answers bytes returns { [RAW]: { type, body } }; they go with that fixed type, nosniff and a sandbox, so a page never runs them.
const RAW = Symbol('raw');
const RAW_HEADERS = { 'content-security-policy': "default-src 'none'; sandbox", 'content-disposition': 'inline' };
const send = (res, status, body, type = 'application/json; charset=utf-8', extra = {}) => {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};

function isPanelRunning(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 1500 }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => { try { resolve(JSON.parse(data).app === 'repo-panel'); } catch { resolve(false); } });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

// `deps` replaces what the pi routes talk to ({ wait, requirements, prs, lock, jobsOf, jobNamesOf, summaryStore, noSummaryStore }); tests inject fakes, the real server passes none.
function createServer(port, deps = {}) {
  // RP234: one send lock per server (tests may inject theirs).
  deps = { lock: sendLock(), ...deps };
  // RP201: the fingerprint of the code of the server is taken here, right after its modules were loaded; GET /api/server-state tells whether the disk has another code now (tests inject theirs).
  if (!deps.codeWatch) deps.codeWatch = createCodeWatch({ root: ROOT });
  const hostOk = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  // RP177: the remote host of config.json (read per request, so editing it needs no restart) and its login; 127.0.0.1 never goes through them.
  const clock = deps.now || Date.now;
  const limiter = remote.createLoginLimiter({ now: clock });
  const remoteCfg = () => remote.remoteOf(loadConfig());
  const hostKind = (req, rem) => remote.classify(req.headers.host, hostOk, rem, port);
  // null when the request may go on, else the refusal. A remote host with no valid cookie gets nothing but the login.
  const refusal = (req, rem) => {
    const kind = hostKind(req, rem);
    if (!kind) return { status: 403, error: 'Forbidden host' };
    if (kind === 'remote' && !remote.isAuthed(req, rem.secret, clock())) return { status: 401, error: 'Login required' };
    return null;
  };
  async function login(req, res, rem) {
    if (limiter.locked()) return send(res, 429, { error: 'Too many attempts' });
    const body = await readBody(req);
    // RP177b: checked again after the await, in the same tick as the evaluation, so parallel attempts and a connection opened before the lock stay bounded.
    if (limiter.locked()) return send(res, 429, { error: 'Too many attempts' });
    if (!remote.secretOk(body && body.secret, rem.secret)) { limiter.fail(); return send(res, 401, { error: 'Wrong secret' }); }
    limiter.success();
    return send(res, 200, { ok: true }, undefined, { 'set-cookie': remote.sessionCookie(remote.signSession(rem.secret, clock()), req.headers['x-forwarded-proto'] === 'https') });
  }
  const perf = createPerf();
  // RP290: when the process stops answering, for how long and with which routes in flight (GET /api/perf, `stalls`).
  const inFlight = new Map();
  const stallWatch = createStallWatch();
  const stallTimer = setInterval(() => stallWatch.tick([...inFlight.keys()]), 500);
  if (stallTimer.unref) stallTimer.unref();
  const flights = new Map();
  const hub = deps.hub || createEventHub();
  // RP306: a hosted session back to idle may have just opened a PR (/flow-pr): its repo is read now, not at the next due read (up to 60 s).
  // RPC1b: the pi sessions live in this process (a restart ends them; they come back with the same --session-id). Their events go to the hub as `rpc`.
  // F3: their queues are saved in queues.json, next to config.json like push.json, so «Restart panel» does not lose them.
  const configDir = process.env.REPO_PANEL_CONFIG ? path.dirname(process.env.REPO_PANEL_CONFIG) : ROOT;
  if (!deps.rpcHost) deps.rpcHost = createRpcHost({ resolve: deps.rpcResolve || (() => resolveRuntime(deps.piRuntime)), repoOf: findRepo, publish: (id, payload) => { hub.emit('rpc', id, payload); if (payload && payload.kind === 'state' && payload.state === 'idle') catchUp(deps.summaryStore, id); }, adopt: adoptIfNone, replaceAdopted, createClient: deps.rpcClient, queues: createQueueStore({ file: path.join(configDir, 'queues.json') }), modeLog: createModeLog({ file: path.join(configDir, 'mode-log.jsonl') }), permissionMode: keptMode, limitOf: (id) => limitUntil(id, deps.sessionsDir) }); // RP282: limitOf holds the saved queue // RP279: the server keeps the mode
  // RPC2b-1: the session state of every repo is the host's (a synchronous read of memory); an injected host with no stateOf leaves the session `unknown`.
  if (!deps.sessionOf && typeof deps.rpcHost.stateOf === 'function') deps.sessionOf = (id) => deps.rpcHost.stateOf(id);
  deps.attentionSeq = createSeq(); // F1: one counter per server
  deps.mergedPrs = createMergedMemo(); // RP280: the PRs this server merged, hidden from GET /api/attention until the store catches up
  // RP161: the background jobs a session waits for, counted from its session file; only for a session the panel started (`startedAtOf`); an injected host with none leaves them out.
  if (!deps.jobsOf && typeof deps.rpcHost.startedAtOf === 'function') deps.jobsOf = (id) => jobsOf(id, deps.rpcHost.startedAtOf(id), deps.sessionsDir);
  if (!deps.jobNamesOf && typeof deps.rpcHost.startedAtOf === 'function') deps.jobNamesOf = (id) => jobNamesOf(id, deps.rpcHost.startedAtOf(id), deps.sessionsDir);
  // RP164: what the subagents of that session do, read from the presence folder next to the sessions one (shown only, never a hold); only for a session the panel started, like the jobs.
  if (!deps.subagentsOf && typeof deps.rpcHost.startedAtOf === 'function') deps.subagentsOf = (id) => (typeof deps.rpcHost.startedAtOf(id) === 'number' ? subagentsOf(id, { base: deps.sessionsDir }) : null);
  // RP228: how the last task of a free session ended, from the host's events (memory only); an injected host with none leaves it out.
  if (!deps.outcomeOf && typeof deps.rpcHost.outcomeOf === 'function') deps.outcomeOf = (id) => deps.rpcHost.outcomeOf(id);
  // RP78: the Summary comes from a store kept in memory (server.js starts it); injected by tests, or off with noSummaryStore. Built AFTER the host: it reads its state.
  if (!deps.summaryStore && !deps.noSummaryStore) deps.summaryStore = createSummaryStore({ deps, now: deps.now, sessionOf: deps.sessionOf, jobsOf: deps.jobsOf, subagentsOf: deps.subagentsOf, outcomeOf: deps.outcomeOf });
  // RP178: tells the connected pages when a repo starts to need the person; started with the store by server.js, so a test server runs no timer.
  // RP179: push.json lives next to config.json; while a device is subscribed the notifier keeps reading with no page open.
  const pushFile = path.join(configDir, 'push.json');
  const pusher = push.createPusher({ store: push.createPushStore({ file: pushFile, now: deps.now }), post: deps.pushPost || push.post, now: deps.now, sub: () => { const r = remoteCfg(); return r ? `https://${r.host}` : undefined; } });
  deps.pusher = pusher;
  // RP296: started by server.js with the store, so a test server runs no timer; tests may inject their own.
  if (!deps.autopilotReady) deps.autopilotReady = autopilotRequirementsFor; // RP296f
  // RP221: every order of a room goes through here to piSend; its pause file and log live next to config.json.
  // RP221b: the member's tree and open pull requests decide what the room may order on its own.
  // RP248: a member with no session gets one from this host before the order; the feed tells whether the repo already has a live session
  // outside the panel, and a feed with any warning (a snapshot or folder that cannot be read) counts as unreadable, so nothing is started.
  if (!deps.roomOrders) deps.roomOrders = createRoomOrders({ dir: configDir, open: createSessionOpener({ host: deps.rpcHost, feed: (id) => feedSessionsFor(readFeedOf(deps), id) }).open, send: (repo, key, { unit } = {}) => piSend(repo, key, deps.rpcHost, deps.requirements, { unit, prs: deps.prs, lock: deps.lock, jobs: deps.jobsOf, jobNames: deps.jobNamesOf }), tree: treeOf, prs: (repo) => (deps.prs || prState)(repo) });
  // RP229: the report reads the members from the Summary and the cached PRs; the token never goes into it.
  if (!deps.roomReport) deps.roomReport = createRoomReport({ host: deps.rpcHost, lock: deps.lock, scrub, rows: async () => (await summaryFor(deps)).rows, prsOf: (id) => { const c = deps.summaryStore && typeof deps.summaryStore.cachedOf === 'function' ? deps.summaryStore.cachedOf(id) : null; return c ? c.prs : null; } });
  // RP223: a member's failing CI wakes its room with that report; the pause is the one of the room's orders, and the room's session is never started.
  if (!deps.roomWake) deps.roomWake = createRoomWake({ dir: configDir, host: deps.rpcHost, report: (room, opts) => deps.roomReport.report(room, opts), isPaused: (room) => deps.roomOrders.state(room.name).paused, rows: async () => (await summaryFor(deps)).rows });
  // RP286: the heartbeat and the hourly summary of every room, in its log; started by server.js, so a test server runs no timer.
  if (!deps.latido) deps.latido = createLatido({ dir: configDir, rows: async () => (await summaryFor(deps)).rows, prsOf: (id) => { const c = deps.summaryStore && typeof deps.summaryStore.cachedOf === 'function' ? deps.summaryStore.cachedOf(id) : null; return c ? c.prs : null; }, usage: () => readUsage({ file: deps.usageFile || usageFile() }) });
  if (!deps.autopilot) {
    deps.autopilot = createAutopilot({
      ready: (repo) => deps.autopilotReady(repo),
      // RP298a: each repo with the mode it runs with (its room's while the room has one set).
      repos: () => { const cfg = loadConfig(); return cfg.groups.flatMap((g) => g.repos).map((r) => { const id = lib.repoId(r.path); return { ...r, id, name: path.basename(r.path), autopilot: effectiveAutopilot(r, id, cfg.rooms) }; }).filter((r) => r.autopilot.mode !== 'off'); },
      host: deps.rpcHost,
      send: (repo, key, { unit, pr, row } = {}) => piSend(repo, key, deps.rpcHost, deps.requirements, { unit, pr, row, prs: deps.prs, lock: deps.lock, jobs: deps.jobsOf, jobNames: deps.jobNamesOf }),
      tree: treeOf,
      roadmap: roadmapState,
      panelState: (repo) => readState(repo),
      prs: (repo) => (deps.prs || prState)(repo),
      prFiles: prFilesOf,
      merge: (repo, number) => mergeAndMark(deps, repo, number, 'squash', true),
      usage: () => readUsage({ file: deps.usageFile || usageFile() }), // RP296d
      notify: (id, n) => { const notice = { ...n, at: new Date().toISOString() }; hub.emit('notify', id, notice); pusher.notify(id, notice); },
    });
  }
  const notifier = deps.summaryStore ? createNotifier({
    store: deps.summaryStore, hub, hasSubscribers: () => pusher.store.count() > 0,
    onNotice: (id, n) => { pusher.notify(id, n); Promise.resolve().then(() => deps.roomWake.notice(id, n)).catch(() => {}); }, // RP223
    // RP260: the feed sessions that ask or are blocked reach the phone too.
    feed: () => { const repos = feedRepos(); const { sessions } = readFeedOf(deps, repos); return repos.map((r) => ({ id: r.id, name: r.name, sessions: sessions[r.id] || [] })); },
  }) : null;
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url.split('?')[0] === '/api/events') return openStream(req, res);
    const t0 = Date.now();
    const ctx = { procs: 0, waitMs: 0 };
    // A URL the parser rejects (`//`, `http://[`) must answer an error, never throw outside the try below and take the panel down.
    let pathname = '/';
    let badUrl = false;
    try { pathname = new URL(req.url, 'http://x').pathname; } catch { badUrl = true; }
    const key = `${req.method} ${pathname}`;
    const priority = (req.method === 'POST' && !READ_ONLY_POSTS.has(key)) || (req.method === 'GET' && req.headers['x-priority'] === 'user') ? 'user' : 'background';
    inFlight.set(key, (inFlight.get(key) || 0) + 1);
    res.once('close', () => { const n = inFlight.get(key) - 1; if (n > 0) inFlight.set(key, n); else inFlight.delete(key); });
    let executed = true;
    // Every JSON answer is timed (errors too); GET /api/perf does not record itself.
    const reply = (status, body, type, extra = {}) => {
      const ms = Date.now() - t0;
      const json = !type;
      // The page, its assets and /health are not API calls; only API routes (and unknown /api/ paths) are timed.
      if (key !== 'GET /api/perf' && pathname.startsWith('/api/')) perf.record({ route: routes[key] ? key : `${req.method} (other)`, ms, waitMs: ctx.waitMs, procs: ctx.procs, priority, executed });
      const timing = json ? { 'server-timing': `total;dur=${ms}${ctx.waitMs > 0 ? `, queue;dur=${ctx.waitMs}` : ''}` } : {};
      return send(res, status, body, type, { ...timing, ...extra });
    };
    return withContext(ctx, () => withPriority(priority, async () => {
      try {
        // Blocks DNS-rebinding: only our own host names (and the configured remote one, behind its login) are served.
        const rem = remoteCfg();
        if (!hostKind(req, rem)) throw new HttpError(403, 'Forbidden host');
        // RP177: a POST that names another origin is a cross-site one.
        if (req.method === 'POST' && !remote.originOk(req)) throw new HttpError(403, 'Forbidden origin');
        if (badUrl) throw new HttpError(400, 'Bad request');
        if (hostKind(req, rem) === 'remote' && req.method === 'POST' && pathname === '/login') return await login(req, res, rem);
        const denied = pathname === '/health' || (req.method === 'GET' && OPEN_STATIC.has(pathname)) ? null : refusal(req, rem);
        if (denied) {
          if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) return reply(denied.status, remote.LOGIN_PAGE, 'text/html; charset=utf-8');
          throw new HttpError(denied.status, denied.error);
        }
        if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
          const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8').replace('__TOKEN__', TOKEN);
          return reply(200, html, 'text/html; charset=utf-8');
        }
        if (req.method === 'GET' && STATIC[pathname]) {
          const [file, type] = STATIC[pathname];
          return reply(200, fs.readFileSync(path.join(ROOT, 'public', file), type.startsWith('image/') && type !== 'image/svg+xml' ? undefined : 'utf8'), type);
        }
        // Lets a second launch tell "my own panel is already here" from "another project owns the port".
        if (req.method === 'GET' && pathname === '/health') return reply(200, { app: 'repo-panel', api: view.API_VERSION });
        // RP179: the service worker has no token; it is behind the Host and login gate above and only gets what was queued for its own endpoint.
        if (key === 'POST /push/pending') { const b = await readBody(req); return reply(200, { notices: pusher.store.take(b && b.endpoint) }); }
        const handler = routes[key];
        if (!handler && key !== 'GET /api/perf') throw new HttpError(404, 'Not found');
        if (req.headers['x-token'] !== TOKEN) throw new HttpError(401, 'Invalid token');
        if (!handler) return reply(200, { routes: perf.summary(), queue: stats(), stalls: stallWatch.stalls() });
        const body = req.method === 'POST' ? await readBody(req, BIG_BODY.has(key) ? BIG_BODY_MAX : undefined) : {};
        const run = async () => {
          executed = true;
          try { return await handler(query(req.url), body, deps); } finally { if (CATCH_UP_POSTS.has(key)) catchUp(deps.summaryStore, body && body.id); }
        };
        // Identical GETs in flight share one execution; POSTs never do.
        if (req.method !== 'GET') return reply(200, await run());
        executed = false;
        // The lane is part of the key: an interactive request never joins a background one that may have waited in the queue.
        const out = await singleFlight(flights, `${priority}|${req.url}`, run);
        return out && out[RAW] ? reply(200, out[RAW].body, out[RAW].type, RAW_HEADERS) : reply(200, out);
      } catch (e) {
        return reply(e.status || 500, { error: e.message || 'Internal error' });
      }
    }));
  });
  // RP77b: GET /api/events is long-lived, so it skips perf and singleFlight; the token is read ONLY from the x-token header (never the URL).
  function openStream(req, res) {
    const denied = refusal(req, remoteCfg());
    if (denied) return send(res, denied.status, { error: denied.error });
    if (req.headers['x-token'] !== TOKEN) return send(res, 401, { error: 'Invalid token' });
    for (const [k, v] of Object.entries({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })) res.setHeader(k, v);
    if (hub.add(res)) return undefined;
    res.removeHeader('connection');
    return send(res, 503, { error: 'Too many event streams open' });
  }
  const close = server.close.bind(server);
  // RP238: the callback waits for the pi sessions too (each one gets its grace to exit by itself).
  server.close = (cb) => {
    if (notifier) notifier.stop();
    clearInterval(stallTimer);
    deps.autopilot.stop();
    hub.closeAll();
    const gone = Promise.resolve(deps.rpcHost.closeAll({ final: true })).catch(() => {});
    if (deps.summaryStore) deps.summaryStore.stop();
    return close((err) => { gone.then(() => { if (cb) cb(err); }); });
  };
  server.hub = hub;
  server.rpcHost = deps.rpcHost;
  server.summaryStore = deps.summaryStore;
  server.notifier = notifier;
  server.autopilot = deps.autopilot;
  server.latido = deps.latido;
  server.pusher = pusher;
  return server;
}

module.exports = { createServer, isPanelRunning };
