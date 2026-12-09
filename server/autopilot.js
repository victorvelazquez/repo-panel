'use strict';
// RP296: the autopilot of one repo. With `autopilot.mode` on in config.json, a timer chains the delivery cycle without a model each time the repo's
// session is free: /flow-next <ID> (the server picks the row), /flow-ship, the merge once the CI is green, /flow-base, and again. It never answers a
// question or a consent (it waits and warns once), never merges the PR of a high-risk row or one that touches `hold` (it leaves it open and goes on),
// and pauses with a push notice on a fixed stop until the person sends the mode again. Every step goes to autopilot-log.jsonl next to config.json.
// RP296e: each task after the first starts in a new conversation of the same pi process, and /flow-next carries the row the server picked.
// RP296c: a question the agent marked reversible is answered with its recommended option (at once in auto-nowait, after 45 minutes in auto) and logged
// as provisional; any other dialog (a permission, a consent, an unmarked question) stays the person's.
// RP296f: the autopilot turns on only in a repo that meets `autopilotRequirements` (requirements.json), and a running one pauses with `requirements`
// before its next row when the repo stops meeting them.
const fs = require('node:fs');
const path = require('node:path');
const lib = require('../lib.js');
const { HttpError } = require('./errors.js');
const { loadConfig, saveConfig, cleanAutopilot, effectiveAutopilot, holdOf, badHold, AUTOPILOT_MODES, roomIssues, ROOMS_NOT_LIST } = require('./config.js');
const { redactText } = require('./redact.js');

const INTERVAL_MS = 5000;
const CI_EVERY_MS = 60000; // GitHub is read at most once a minute per repo while the autopilot waits for the CI
const MIGRATED = 'Migrada; sin verificar';
const RISK_RE = /ZONA[\s-]+CR[IÍ]TICA|RIESGO\s*:?\s*ALTO/i;
// The phases that wait for the turn the autopilot sent to end.
const AFTER_TURN = new Set(['next', 'ship', 'fix', 'base']);
const AUTO_ANSWER_MS = 45 * 60000; // in `auto`, a reversible question waits this long for the person before the autopilot answers it
// RP296c: the mark of a question the autopilot may answer, checked raw (nothing normalized, so an invisible or look-alike character breaks it): a
// `select` whose title starts with `[reversible] ` and whose first option, and no other, ends with ` (Recomendada)`. pi gives no way to tell a
// permission or a consent from a question, so this is an allow list: everything else waits for the person.
// What follows the mark, and the label of the recommended option, must show something: not a space, a format (direction) mark, an invisible, a
// next line or braille blank, a combining mark alone or a lone surrogate.
const SHOWN = /[^\s\u0085\u2800\p{Cf}\p{Default_Ignorable_Code_Point}\p{M}\p{Cs}]/u;
const MARK_RE = new RegExp(`^\\[reversible\\] ${SHOWN.source}`, 'u');
const RECOMMENDED = ' (Recomendada)';
function reversibleChoice(d) {
  if (!d || d.method !== 'select' || typeof d.title !== 'string' || !MARK_RE.test(d.title)) return null;
  const opts = d.options;
  if (!Array.isArray(opts) || !opts.length || !opts.every((o) => typeof o === 'string')) return null;
  const [first, ...rest] = opts;
  if (!first.endsWith(RECOMMENDED) || !SHOWN.test(first.slice(0, -RECOMMENDED.length))) return null;
  if (rest.some((o) => /recomendada/i.test(o))) return null; // no other option carries the word, in any case or brackets
  return first;
}

const isHighRisk = (row) => !!row && RISK_RE.test(String(row.notas || '').normalize('NFC'));
// Without case: a held folder typed `Public/` still holds `public/` (erring toward leaving the PR to the person).
const touchesHold = (files, hold) => (files || []).some((f) => (hold || []).some((h) => String(f).toLowerCase().startsWith(String(h).toLowerCase())));

// The row the autopilot takes: the first Pendiente whose table dependencies are Completada, skipping a row with a derived state (open PR or branch),
// a migrated one (it needs the person's OK) and the ones it parked in this run.
function pickUnit(rows, derived, parked) {
  const skip = { ...(derived || {}) };
  for (const id of parked || []) skip[id] = true;
  for (const r of rows || []) if (String(r.notas || '').startsWith(MIGRATED)) skip[r.id] = true;
  const next = lib.nextUnit(rows || [], skip);
  return next ? next.id : null;
}

// POST /api/autopilot: the mode (and optionally the hold list) of one repo. An unknown mode or repo changes nothing.
function modeTarget(id, mode, hold) {
  if (!AUTOPILOT_MODES.includes(mode)) throw new HttpError(400, `mode must be one of ${AUTOPILOT_MODES.join(', ')}`);
  if (hold !== undefined && !Array.isArray(hold)) throw new HttpError(400, 'hold must be a list of paths');
  if (hold !== undefined && badHold(hold).length) throw new HttpError(400, 'hold has entries that are not relative paths of the repo');
  const cfg = loadConfig();
  const repo = cfg.groups.flatMap((g) => g.repos).find((r) => lib.repoId(r.path) === id);
  if (!repo) throw new HttpError(404, 'Unknown repository');
  return { cfg, repo };
}
function setMode(id, mode, hold) {
  const { cfg, repo } = modeTarget(id, mode, hold);
  // Without a hold list in the request, the one already written stays (or none: it is the person's to write).
  repo.autopilot = cleanAutopilot({ mode, hold: hold === undefined ? (repo.autopilot || {}).hold : hold });
  saveConfig(cfg);
  return repo.autopilot;
}

// RP296f: POST /api/autopilot. Turning the autopilot on asks `ready(repo)` -> { ready, missing } first and refuses with 409 a repo that does not
// meet its requirements, or whose requirements cannot be read; turning it off never asks.
// RP298a: a repo that follows its room's mode refuses its own with 409 and nothing changes (saving it would do nothing while the room drives).
async function setModeChecked(id, mode, hold, ready) {
  const { cfg, repo } = modeTarget(id, mode, hold);
  const room = effectiveAutopilot(repo, id, cfg.rooms).room;
  if (room !== undefined) throw new HttpError(409, `This repo follows the autopilot of room ${room}: change the room's mode`);
  if (mode !== 'off') {
    const target = { ...repo, id, autopilot: { ...(repo.autopilot || {}), ...(hold !== undefined ? { hold } : {}) } };
    const r = await Promise.resolve().then(() => ready(target)).catch(() => null);
    if (!r || r.ready !== true) {
      const missing = r && Array.isArray(r.missing) && r.missing.length ? r.missing.join(', ') : 'they could not be read';
      throw new HttpError(409, `This repo does not meet the autopilot requirements: ${missing}`);
    }
  }
  const saved = setMode(id, mode, hold);
  appendLog({ at: new Date().toISOString(), repo: id, event: 'mode', mode }); // RP297a: where the period of the report starts and ends
  return saved;
}

function logFile() {
  const cfg = process.env.REPO_PANEL_CONFIG;
  return path.join(cfg ? path.dirname(cfg) : path.join(__dirname, '..'), 'autopilot-log.jsonl');
}
const appendLog = (entry) => { try { fs.appendFileSync(logFile(), `${JSON.stringify(entry)}\n`); } catch { /* the log never stops the cycle */ } };

// RP297a: the entries of the log; a missing file is none and a broken line is skipped.
function readLog() {
  let text = '';
  try { text = fs.readFileSync(logFile(), 'utf8'); } catch { return []; }
  return text.split('\n').flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : []; } catch { return []; } });
}
function knownRepo(id) {
  if (!loadConfig().groups.flatMap((g) => g.repos).some((r) => lib.repoId(r.path) === id)) throw new HttpError(404, 'Unknown repository');
}
// RP297a: GET /api/autopilot/report, the last automatic period of one repo.
function reportFor(id) {
  knownRepo(id);
  return lib.autopilotReport(readLog(), id);
}
const roomIn = (cfg, name) => {
  if (roomIssues(cfg).includes(ROOMS_NOT_LIST)) throw new HttpError(409, 'rooms in config.json is not a list: fix it by hand first');
  const room = (cfg.rooms || []).find((r) => r.name.toLowerCase() === String(name).trim().toLowerCase());
  if (!room) throw new HttpError(404, 'Unknown room');
  return room;
};

// RP298a: POST /api/room/autopilot, the mode of a whole room, which its members run with while it is set (config.js effectiveAutopilot).
// Turning it on asks `ready` of every member with that mode first and refuses with 409, changing nothing, when one does not meet the
// requirements or they cannot be read; off never asks. Each member gets its own `mode` entry in the log, so its report of RP297a keeps working.
// A null mode removes the room's field without asking: the room stops driving and each member's entry carries its own mode again.
async function setRoomModeChecked(name, mode, ready) {
  if (mode !== null && !AUTOPILOT_MODES.includes(mode)) throw new HttpError(400, `mode must be one of ${AUTOPILOT_MODES.join(', ')}`);
  const first = roomIn(loadConfig(), name);
  if (mode !== null && mode !== 'off') {
    const repos = new Map(loadConfig().groups.flatMap((g) => g.repos).map((r) => [lib.repoId(r.path), r]));
    const failed = [];
    for (const id of first.repos) {
      const repo = repos.get(id);
      const r = repo ? await Promise.resolve().then(() => ready({ ...repo, id, autopilot: { ...cleanAutopilot(repo.autopilot), mode } })).catch(() => null) : null;
      if (!r || r.ready !== true) failed.push(`${repo ? path.basename(repo.path) : id} (${r && Array.isArray(r.missing) && r.missing.length ? r.missing.join(', ') : 'they could not be read'})`);
    }
    if (failed.length) throw new HttpError(409, `These members do not meet the autopilot requirements: ${failed.join('; ')}`);
  }
  // Read again after the checks, so an edit made while they ran is not overwritten.
  const cfg = loadConfig();
  const room = roomIn(cfg, name);
  if (mode === null) delete room.autopilot;
  else room.autopilot = mode;
  saveConfig(cfg);
  const at = new Date().toISOString();
  const own = new Map(cfg.groups.flatMap((g) => g.repos).map((r) => [lib.repoId(r.path), cleanAutopilot(r.autopilot).mode]));
  for (const id of room.repos) appendLog({ at, repo: id, event: 'mode', mode: mode === null ? own.get(id) || 'off' : mode, room: room.name });
  return { room: room.name, mode, members: [...room.repos] };
}

// RP298a: GET /api/room/autopilot/report, the reports of RP297a of every member of a room joined: each entry names its member, and the lists
// whose entries have an hour are sorted by it (the others keep the order of the members).
function reportForRoom(name) {
  const room = roomIn(loadConfig(), name);
  const entries = readLog();
  const reports = room.repos.map((id) => [id, lib.autopilotReport(entries, id)]);
  const out = { room: room.name, members: reports.map(([repo, r]) => ({ repo, period: r.period })) };
  for (const key of ['taken', 'prs', 'provisional', 'parked', 'stops', 'errors', 'usage']) {
    const all = reports.flatMap(([repo, r]) => r[key].map((x) => (typeof x === 'object' && x ? { repo, ...x } : { repo, unit: x })));
    out[key] = all.every((x) => typeof x.at === 'string') ? all.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)) : all;
  }
  return out;
}

// RP297a: POST /api/autopilot/seen. «Confirm» only marks a provisional decision of that repo as seen in the log: nothing goes to any session.
function markSeen(id, requestId) {
  if (typeof requestId !== 'string' || !requestId) throw new HttpError(400, 'requestId must be a string');
  knownRepo(id);
  const mine = readLog().filter((x) => x && x.repo === id && x.requestId === requestId);
  if (!mine.some((x) => x.event === 'provisional')) throw new HttpError(404, 'No provisional decision with that id');
  if (mine.some((x) => x.event === 'seen')) throw new HttpError(409, 'That decision was already confirmed');
  if (mine.some((x) => x.event === 'reverted')) throw new HttpError(409, 'That decision was already reverted');
  appendLog({ at: new Date().toISOString(), repo: id, event: 'seen', requestId });
  return { seen: requestId };
}

// RP297b: POST /api/autopilot/revert. «Revert» of a provisional decision of that repo, not confirmed nor reverted yet, for another of its options
// (named, unless only one is left). The task already delivered (a PR of its unit opened, merged or parked after the decision): only logged. Else the
// live session gets one fixed correction, as a followUp, quoting the question and the options as JSON strings (data: one line, no way out of the
// quotes); a session that is not alive is refused and nothing is logged. The log is written only after the correction went out.
const LIVE_STATES = new Set(['idle', 'busy', 'asking']);
const DELIVERED = new Set(['pr', 'merged', 'parked']);
const reverting = new Set(); // repo + requestId of the reverts on their way: a second click meanwhile is refused, so one correction goes
const correction = (question, answer, option) => `Corrección del piloto: en la pregunta ${JSON.stringify(String(question))}, la respuesta ${JSON.stringify(String(answer))} fue provisoria; la persona eligió ${JSON.stringify(option)}. Si algo dependía de la respuesta vieja, deshacelo.`;
async function revertDecision(id, requestId, option, host) {
  if (typeof requestId !== 'string' || !requestId) throw new HttpError(400, 'requestId must be a string');
  if (option !== undefined && typeof option !== 'string') throw new HttpError(400, 'option must be a string');
  knownRepo(id);
  const key = JSON.stringify([id, requestId]);
  if (reverting.has(key)) throw new HttpError(409, 'That decision is being reverted');
  const log = readLog().filter((x) => x && x.repo === id);
  const at = log.findIndex((x) => x.event === 'provisional' && x.requestId === requestId);
  if (at < 0) throw new HttpError(404, 'No provisional decision with that id');
  const d = log[at];
  const mine = log.filter((x) => x.requestId === requestId);
  if (mine.some((x) => x.event === 'reverted')) throw new HttpError(409, 'That decision was already reverted');
  if (mine.some((x) => x.event === 'seen')) throw new HttpError(409, 'That decision was already confirmed');
  const others = (Array.isArray(d.options) ? d.options : []).filter((o) => typeof o === 'string' && o !== d.answer);
  const chosen = option === undefined && others.length === 1 ? others[0] : option;
  if (chosen === undefined) throw new HttpError(400, 'Name the option to revert to');
  if (!others.includes(chosen)) throw new HttpError(400, 'option must be another option of that question');
  const delivered = !!d.unit && log.slice(at + 1).some((x) => DELIVERED.has(x.event) && x.unit === d.unit);
  reverting.add(key);
  try {
    if (!delivered) {
      if (!LIVE_STATES.has(host.stateOf(id))) throw new HttpError(409, 'The session is not alive: the correction cannot be sent');
      await host.prompt(id, correction(d.question, d.answer, chosen), { behavior: 'followUp' });
    }
    appendLog({ at: new Date().toISOString(), repo: id, event: 'reverted', requestId, unit: d.unit ?? null, option: chosen, delivered, sent: !delivered });
  } finally { reverting.delete(key); }
  return { reverted: requestId, option: chosen, delivered, sent: !delivered };
}

// The fields of the picked row that /flow-next carries to the session (RP296e).
const rowOf = (r) => ({ id: r.id, entrega: String(r.entrega ?? ''), resultadoVisible: String(r.resultadoVisible ?? ''), notas: String(r.notas ?? ''), ficha: String(r.ficha ?? '') });

const freshRun = () => ({ phase: 'pick', unit: null, risky: false, pr: null, sentAt: 0, ciFails: 0, checkedAt: 0, paused: null, asked: false, question: null, parked: [], usageUntil: null });

// RP296d (S14): the usage of GET /api/usage (RP62). While its 5 h window is at USAGE_HOLD % or more and not reset yet, the reset time (ms); else null.
// Anything unknown (no file, no window, no percent, bad numbers, a reset further than the window itself) holds nothing: the autopilot behaves as before.
// readUsage rounds the percent, so 89.5 already holds.
const USAGE_HOLD = 90;
const USAGE_WINDOW_MS = 5 * 60 * 60 * 1000;
function usageHold(u, now) {
  const w = u && u.available === true ? u.five : null;
  if (!w || w.expired === true || typeof w.percent !== 'number' || !(w.percent >= USAGE_HOLD)) return null;
  return Number.isFinite(w.resetAt) && w.resetAt > now && w.resetAt - now <= USAGE_WINDOW_MS ? w.resetAt : null;
}

// deps: repos() (with `autopilot`), host { stateOf, outcomeOf, renew, attentionOf, answer }, send(repo, key, { unit, pr, row }), ready(repo) -> { ready } (RP296f;
// absent: not asked), tree(repo) -> { current, base, dirty },
// roadmap(repo) -> { available, rows, derived }, panelState(repo) -> { state }, prs(repo) -> { prs }, prFiles(repo, n) -> [path], merge(repo, n),
// notify(id, notice), log(entry), now(); usage() -> the shape of readUsage (RP296d; absent: never holds); setTimer/clearTimer for start().
function createAutopilot(deps) {
  const now = deps.now || Date.now;
  const log = deps.log || appendLog;
  const runs = new Map();
  // RP296e: the repos whose closed task (merged or parked) still owes its new conversation. It outlives a run, so sending the mode again after a pause
  // (a failed /flow-base turn or a failed new conversation; a fresh run starts at `pick`) renews before the next task instead of going on in the old one.
  const owed = new Set();
  let ticking = false;
  let timer = null;

  const runOf = (id) => { if (!runs.has(id)) runs.set(id, freshRun()); return runs.get(id); };
  const record = (repo, event, extra = {}) => log({ at: new Date(now()).toISOString(), repo: repo.id, event, ...extra });
  // A pass reads GitHub and the roadmap for seconds: before it sends, merges or pauses, the run must still be the repo's (no reset meanwhile)
  // and the mode, read again from the config, still on. Otherwise that pass acts for nobody.
  const live = (repo, run) => runs.get(repo.id) === run && deps.repos().some((r) => r.id === repo.id && r.autopilot && r.autopilot.mode !== 'off');

  function pause(repo, run, reason) {
    if (!live(repo, run)) return;
    run.paused = reason;
    record(repo, 'paused', { unit: run.unit, pr: run.pr, reason });
    deps.notify(repo.id, { kind: 'autopilot-paused', title: `Autopilot paused: ${repo.name || repo.id}`, body: reason });
  }

  async function send(repo, run, key, opts = {}) {
    if (!live(repo, run)) return false;
    run.sentAt = now();
    let out;
    try { out = await deps.send(repo, key, opts); } catch (e) { pause(repo, run, 'send-failed'); record(repo, 'send-error', { key, error: String(e && e.message) }); return false; }
    record(repo, 'sent', { key, unit: run.unit, ...(opts.pr ? { pr: opts.pr } : {}) });
    // An order pi queued or handled without starting a turn has no end the autopilot could wait for.
    if (out && out.confirmed === false) { pause(repo, run, 'not-confirmed'); return false; }
    return true;
  }

  // RP296d: true while the usage window holds a new task or a new delivery back. A wait, not a pause: it goes on by itself at the reset.
  async function usageHeld(repo, run) {
    if (!deps.usage) return false;
    const u = await Promise.resolve().then(() => deps.usage(repo)).catch(() => null);
    if (!live(repo, run)) return true; // turned off or reset during the read: this pass acts and logs for nobody
    const until = usageHold(u, now());
    if (until !== null) {
      if (run.usageUntil === null) record(repo, 'usage-wait', { unit: run.unit, phase: run.phase, percent: u.five.percent, resetsAt: new Date(until).toISOString() });
      run.usageUntil = until;
      return true;
    }
    if (run.usageUntil !== null) { run.usageUntil = null; record(repo, 'usage-resume', { unit: run.unit, phase: run.phase }); }
    return false;
  }

  async function pick(repo, run) {
    if (await usageHeld(repo, run)) return undefined;
    if (deps.ready) {
      const r = await Promise.resolve().then(() => deps.ready(repo)).catch(() => null);
      if (!r || r.ready !== true) return pause(repo, run, 'requirements');
    }
    const tree = await deps.tree(repo);
    if (!tree || tree.current !== tree.base || tree.dirty) return pause(repo, run, 'not-on-clean-base');
    const rm = await deps.roadmap(repo);
    if (!rm || !rm.available) return pause(repo, run, 'no-roadmap');
    const unit = pickUnit(rm.rows, rm.derived, run.parked);
    if (!unit) return pause(repo, run, 'no-row');
    if (unit !== run.unit) run.ciFails = 0;
    run.unit = unit;
    const r = rm.rows.find((x) => x.id === unit);
    run.risky = isHighRisk(r);
    run.pr = null;
    if (await send(repo, run, 'flow-next', { unit, row: rowOf(r) })) run.phase = 'next';
  }

  // RP296e: the task closed with /flow-base (merged or parked), so the next one opens in a new conversation of the same process (pi's new_session, RP264;
  // the host gives it the permission mode again, RP279). Never mid-task. A failure pauses the run: the next task never goes on in the old conversation.
  async function renew(repo, run) {
    if (!live(repo, run)) return undefined;
    owed.add(repo.id);
    try { await deps.host.renew(repo.id); } catch (e) { record(repo, 'new-session-error', { unit: run.unit, error: String(e && e.message) }); return pause(repo, run, 'new-session-failed'); }
    owed.delete(repo.id);
    record(repo, 'new-session', { unit: run.unit });
    run.phase = 'pick';
    return undefined;
  }

  // RP296c: an open dialog. Only one marked reversible question, alone, is answered; the clock of `auto` starts when that question is first seen.
  async function asking(repo, run) {
    const open = deps.host.attentionOf ? ((deps.host.attentionOf(repo.id) || {}).dialogs || []) : [];
    const d = open.length === 1 ? open[0] : null;
    const choice = reversibleChoice(d);
    if (choice && (!run.question || run.question.id !== d.requestId)) run.question = { id: d.requestId, at: now() };
    const wait = repo.autopilot.mode === 'auto' ? AUTO_ANSWER_MS : 0;
    if (choice && now() - run.question.at >= wait) return answer(repo, run, d, choice);
    if (!run.asked) { run.asked = true; record(repo, 'question', { unit: run.unit }); deps.notify(repo.id, { kind: 'autopilot-question', title: `Autopilot waits for you: ${repo.name || repo.id}`, body: 'A question is open in the session' }); }
    return undefined;
  }

  async function answer(repo, run, d, choice) {
    if (!live(repo, run)) return undefined;
    const after = now() - run.question.at;
    try { await deps.host.answer(repo.id, d.requestId, { value: choice }); } catch (e) { record(repo, 'answer-error', { unit: run.unit, requestId: d.requestId, error: String(e && e.message) }); return pause(repo, run, 'answer-failed'); }
    // The next dialog (often a permission of the tool the answer lets run) is a new one: the person is warned about it again.
    run.question = null;
    run.asked = false;
    record(repo, 'provisional', { unit: run.unit, requestId: d.requestId, question: redactText(d.title), options: d.options.map((o) => redactText(o)), answer: redactText(choice), after });
    return undefined;
  }

  async function ci(repo, run, hold) {
    if (now() - run.checkedAt < CI_EVERY_MS) return;
    run.checkedAt = now();
    const listed = await deps.prs(repo);
    const pr = listed && Array.isArray(listed.prs) ? listed.prs.find((p) => p.number === run.pr) : null;
    if (!pr) return pause(repo, run, 'pr-not-open');
    const state = pr.checks && pr.checks.state;
    if (state === 'failed') {
      run.ciFails += 1;
      if (run.ciFails >= 2) return pause(repo, run, 'ci-failed-twice');
      if (await send(repo, run, 'fix-pr', { pr: run.pr })) run.phase = 'fix';
      return undefined;
    }
    if (state !== 'success') return undefined;
    if (!pr.ready) return pause(repo, run, 'not-mergeable');
    const held = run.risky ? 'high-risk' : touchesHold(await deps.prFiles(repo, run.pr), hold) ? 'hold' : null;
    if (held) {
      run.parked.push(run.unit);
      record(repo, 'parked', { unit: run.unit, pr: run.pr, reason: held });
    } else {
      if (!live(repo, run)) return undefined;
      try { await deps.merge(repo, run.pr); } catch (e) { record(repo, 'merge-error', { unit: run.unit, pr: run.pr, error: String(e && e.message) }); return pause(repo, run, 'merge-failed'); }
      record(repo, 'merged', { unit: run.unit, pr: run.pr });
    }
    owed.add(repo.id); // the task is closed: the next one starts in a new conversation, whatever happens to /flow-base
    if (await send(repo, run, 'flow-base')) run.phase = 'base';
    return undefined;
  }

  async function step(repo) {
    const mode = repo.autopilot ? repo.autopilot.mode : 'off';
    if (mode === 'off') { runs.delete(repo.id); return; }
    const run = runOf(repo.id);
    if (run.paused) return;
    const state = deps.host.stateOf(repo.id);
    if (state === 'asking') { await asking(repo, run); return; }
    run.asked = false;
    run.question = null;
    if (state !== 'idle') return;
    if (AFTER_TURN.has(run.phase)) {
      const o = deps.host.outcomeOf(repo.id);
      if (!o || !(o.at > run.sentAt)) return;
      if (o.kind !== 'done') { pause(repo, run, `turn-${o.kind}`); return; }
    }
    if (run.phase === 'pick' && owed.has(repo.id)) await renew(repo, run);
    else if (run.phase === 'pick') await pick(repo, run);
    else if (run.phase === 'next') {
      // Only a state written after the order counts: a ready-to-commit left from before is not this turn's.
      const ps = await deps.panelState(repo);
      if (!ps || ps.state !== 'ready-to-commit' || !(Date.parse(ps.at) >= run.sentAt)) pause(repo, run, 'not-ready-to-commit');
      else if (await usageHeld(repo, run)) return;
      else if (await send(repo, run, 'flow-ship')) run.phase = 'ship';
    } else if (run.phase === 'fix') {
      if (await send(repo, run, 'flow-ship')) run.phase = 'ship';
    } else if (run.phase === 'ship') {
      const listed = await deps.prs(repo);
      const pr = listed && Array.isArray(listed.prs) ? listed.prs.find((p) => lib.matchesUnitId(p.title, run.unit) || lib.matchesUnitId(p.head, run.unit)) : null;
      if (!pr) pause(repo, run, 'no-pr');
      else { run.pr = pr.number; run.checkedAt = 0; run.phase = 'ci'; record(repo, 'pr', { unit: run.unit, pr: pr.number }); }
    } else if (run.phase === 'ci') await ci(repo, run, holdOf(repo.autopilot));
    else if (run.phase === 'base') await renew(repo, run);
  }

  // One pass over the repos; a pass still running makes the next one wait (nothing is sent twice by two overlapping passes).
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const repos = deps.repos();
      // A repo no longer listed (its mode turned off, also by editing config.json) loses its run: on again, it starts over.
      for (const id of [...runs.keys()]) if (!repos.some((r) => r.id === id)) runs.delete(id);
      for (const repo of repos) {
        try { await step(repo); } catch (e) { const run = runOf(repo.id); if (!run.paused) pause(repo, run, 'error'); record(repo, 'error', { error: String(e && e.message) }); }
      }
    } finally { ticking = false; }
  }

  function status(id) {
    const run = runs.get(id);
    const usageUntil = run && run.usageUntil !== null ? new Date(run.usageUntil).toISOString() : null;
    return run ? { phase: run.phase, unit: run.unit, pr: run.pr, paused: run.paused, parked: [...run.parked], usageUntil } : { phase: null, unit: null, pr: null, paused: null, parked: [], usageUntil };
  }

  const setTimer = deps.setTimer || setTimeout;
  const clearTimer = deps.clearTimer || clearTimeout;
  function arm() {
    timer = setTimer(() => { tick().finally(() => { if (timer !== null) arm(); }); }, deps.intervalMs || INTERVAL_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  return {
    tick,
    status,
    reset(id) { runs.delete(id); },
    start() { if (timer === null) arm(); },
    stop() { if (timer !== null) clearTimer(timer); timer = null; },
  };
}

module.exports = { createAutopilot, reportFor, reportForRoom, setRoomModeChecked, markSeen, revertDecision, pickUnit, isHighRisk, touchesHold, reversibleChoice, usageHold, setMode, setModeChecked, holdOf, INTERVAL_MS, AUTO_ANSWER_MS, USAGE_HOLD };
