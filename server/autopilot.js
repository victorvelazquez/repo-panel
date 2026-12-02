'use strict';
// RP296: the autopilot of one repo. With `autopilot.mode` on in config.json, a timer chains the delivery cycle without a model each time the repo's
// session is free: /flow-next <ID> (the server picks the row), /flow-ship, the merge once the CI is green, /flow-base, and again. It never answers a
// question or a consent (it waits and warns once), never merges the PR of a high-risk row or one that touches `hold` (it leaves it open and goes on),
// and pauses with a push notice on a fixed stop until the person sends the mode again. Every step goes to autopilot-log.jsonl next to config.json.
// RP296e: each task after the first starts in a new conversation of the same pi process, and /flow-next carries the row the server picked.
const fs = require('node:fs');
const path = require('node:path');
const lib = require('../lib.js');
const { HttpError } = require('./errors.js');
const { loadConfig, saveConfig, cleanAutopilot, badHold, AUTOPILOT_MODES } = require('./config.js');

const INTERVAL_MS = 5000;
const CI_EVERY_MS = 60000; // GitHub is read at most once a minute per repo while the autopilot waits for the CI
const MIGRATED = 'Migrada; sin verificar';
const RISK_RE = /ZONA[\s-]+CR[IÍ]TICA|RIESGO\s*:?\s*ALTO/i;
// The phases that wait for the turn the autopilot sent to end.
const AFTER_TURN = new Set(['next', 'ship', 'fix', 'base']);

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
function setMode(id, mode, hold) {
  if (!AUTOPILOT_MODES.includes(mode)) throw new HttpError(400, `mode must be one of ${AUTOPILOT_MODES.join(', ')}`);
  if (hold !== undefined && !Array.isArray(hold)) throw new HttpError(400, 'hold must be a list of paths');
  if (hold !== undefined && badHold(hold).length) throw new HttpError(400, 'hold has entries that are not relative paths of the repo');
  const cfg = loadConfig();
  const repo = cfg.groups.flatMap((g) => g.repos).find((r) => lib.repoId(r.path) === id);
  if (!repo) throw new HttpError(404, 'Unknown repository');
  repo.autopilot = cleanAutopilot({ mode, hold: hold === undefined ? (repo.autopilot || {}).hold : hold });
  saveConfig(cfg);
  return repo.autopilot;
}

function logFile() {
  const cfg = process.env.REPO_PANEL_CONFIG;
  return path.join(cfg ? path.dirname(cfg) : path.join(__dirname, '..'), 'autopilot-log.jsonl');
}
const appendLog = (entry) => { try { fs.appendFileSync(logFile(), `${JSON.stringify(entry)}\n`); } catch { /* the log never stops the cycle */ } };

// The fields of the picked row that /flow-next carries to the session (RP296e).
const rowOf = (r) => ({ id: r.id, entrega: String(r.entrega ?? ''), resultadoVisible: String(r.resultadoVisible ?? ''), notas: String(r.notas ?? ''), ficha: String(r.ficha ?? '') });

const freshRun = () => ({ phase: 'pick', unit: null, risky: false, pr: null, sentAt: 0, ciFails: 0, checkedAt: 0, paused: null, asked: false, parked: [] });

// deps: repos() (with `autopilot`), host { stateOf, outcomeOf, renew }, send(repo, key, { unit, pr, row }), tree(repo) -> { current, base, dirty },
// roadmap(repo) -> { available, rows, derived }, panelState(repo) -> { state }, prs(repo) -> { prs }, prFiles(repo, n) -> [path], merge(repo, n),
// notify(id, notice), log(entry), now(); setTimer/clearTimer for start().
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

  async function pick(repo, run) {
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
    if (state === 'asking') {
      // A question or a consent is the person's: never answered here (RP296c may answer a marked reversible one).
      if (!run.asked) { run.asked = true; record(repo, 'question', { unit: run.unit }); deps.notify(repo.id, { kind: 'autopilot-question', title: `Autopilot waits for you: ${repo.name || repo.id}`, body: 'A question is open in the session' }); }
      return;
    }
    run.asked = false;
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
      else if (await send(repo, run, 'flow-ship')) run.phase = 'ship';
    } else if (run.phase === 'fix') {
      if (await send(repo, run, 'flow-ship')) run.phase = 'ship';
    } else if (run.phase === 'ship') {
      const listed = await deps.prs(repo);
      const pr = listed && Array.isArray(listed.prs) ? listed.prs.find((p) => lib.matchesUnitId(p.title, run.unit) || lib.matchesUnitId(p.head, run.unit)) : null;
      if (!pr) pause(repo, run, 'no-pr');
      else { run.pr = pr.number; run.checkedAt = 0; run.phase = 'ci'; record(repo, 'pr', { unit: run.unit, pr: pr.number }); }
    } else if (run.phase === 'ci') await ci(repo, run, repo.autopilot.hold);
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
    return run ? { phase: run.phase, unit: run.unit, pr: run.pr, paused: run.paused, parked: [...run.parked] } : { phase: null, unit: null, pr: null, paused: null, parked: [] };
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

module.exports = { createAutopilot, pickUnit, isHighRisk, touchesHold, setMode, INTERVAL_MS };
