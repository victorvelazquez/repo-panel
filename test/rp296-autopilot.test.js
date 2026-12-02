'use strict';
// RP296: the autopilot of one repo. With `autopilot.mode` on, the server chains /flow-next <ID>, /flow-ship, the merge on green CI and /flow-base
// each time the session is free, without a model. It never answers a question, never merges a high-risk row or a PR that touches `hold`, and pauses
// with a push notice on a fixed stop (CI red twice, no row, a turn that did not end done, ...) until the person sends the mode again.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-rp296-'));
process.env.REPO_PANEL_CONFIG = path.join(dir, 'config.json');

const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../lib.js');
const { loadConfig, saveConfig } = require('../server/config.js');
const { piSend } = require('../server/pi.js');
const ap = require('../server/autopilot.js');

test.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

const refuses = (p, status, re) => assert.rejects(p, (e) => e.status === status && re.test(e.message));

// ---------- config ----------
test('rp296-a: the autopilot of a repo survives a save, and a value the panel does not understand is off', () => {
  fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ groups: [{ name: 'g', repos: [
    { path: 'C:\\dev\\a', autopilot: { mode: 'auto-nowait', hold: ['public/', 7, '../x', ''] } },
    { path: 'C:\\dev\\b', autopilot: { mode: 'AUTO' } },
    { path: 'C:\\dev\\c', autopilot: 'auto' },
    { path: 'C:\\dev\\d' },
  ] }] }));
  const repos = loadConfig().groups[0].repos;
  assert.deepEqual(repos[0].autopilot, { mode: 'auto-nowait', hold: ['public/'] });
  // RP296f: a hold list nobody wrote stays unwritten; the autopilot still holds public/ (holdOf).
  assert.deepEqual(repos[1].autopilot, { mode: 'off' });
  assert.deepEqual(repos[2].autopilot, { mode: 'off' });
  assert.deepEqual(ap.holdOf(repos[1].autopilot), ['public/']);
  assert.equal(repos[3].autopilot, undefined);
  saveConfig(loadConfig());
  assert.deepEqual(loadConfig().groups[0].repos[0].autopilot, { mode: 'auto-nowait', hold: ['public/'] });
});

test('rp296-b: setMode writes the mode of one repo, refuses an unknown mode or repo and leaves the file unchanged', () => {
  fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ groups: [{ name: 'g', repos: [{ path: 'C:\\dev\\a' }, { path: 'C:\\dev\\b', base: 'dev' }] }] }));
  const idA = lib.repoId('C:\\dev\\a');
  assert.deepEqual(ap.setMode(idA, 'auto', ['public/']), { mode: 'auto', hold: ['public/'] });
  assert.deepEqual(loadConfig().groups[0].repos[0].autopilot, { mode: 'auto', hold: ['public/'] });
  assert.equal(loadConfig().groups[0].repos[1].base, 'dev');
  const before = fs.readFileSync(process.env.REPO_PANEL_CONFIG, 'utf8');
  assert.throws(() => ap.setMode(idA, 'on'), (e) => e.status === 400 && /mode/.test(e.message));
  assert.throws(() => ap.setMode('nope', 'auto'), (e) => e.status === 404);
  assert.equal(fs.readFileSync(process.env.REPO_PANEL_CONFIG, 'utf8'), before);
  // Without hold, the one already saved is kept.
  assert.deepEqual(ap.setMode(idA, 'off'), { mode: 'off', hold: ['public/'] });
});

// ---------- piSend with the unit of /flow-next ----------
function fakeHost() {
  const sent = [];
  return { sent, status: async () => ({ state: 'idle' }), prompt: async (id, text) => { sent.push(text); return { disposition: 'started' }; } };
}
const REPO = { id: 'r1', path: 'C:\\dev\\a' };

test('rp296-c: /flow-next takes a roadmap ID and nothing else; no other command takes one', async () => {
  const h = fakeHost();
  assert.deepEqual(await piSend(REPO, 'flow-next', h, undefined, { unit: 'RP296b' }), { sent: true, confirmed: true });
  assert.deepEqual(h.sent, ['/flow-next RP296b']);
  for (const unit of ['RP1 --confirm', 'RP1\n/flow-ship', '1RP', '', 'RP1;rm', 'R'.repeat(65), 7]) await refuses(piSend(REPO, 'flow-next', h, undefined, { unit }), 400, /unit/i);
  await refuses(piSend(REPO, 'flow-ship', h, undefined, { unit: 'RP1' }), 400, /unit/i);
  assert.deepEqual(h.sent, ['/flow-next RP296b']);
});

// ---------- pure helpers ----------
const row = (id, o = {}) => ({ id, estado: 'Pendiente', dependsOn: [], notas: '', ...o });

test('rp296-d: the row is the first Pendiente with its table dependencies Completada, skipping an open PR, a migrated row and a parked one', () => {
  const rows = [row('A', { estado: 'Completada' }), row('B'), row('C', { notas: 'Migrada; sin verificar. x' }), row('D', { dependsOn: ['B'] }), row('E'), row('F', { notas: 'texto sin verificar' })];
  assert.equal(ap.pickUnit(rows, {}, []), 'B');
  assert.equal(ap.pickUnit(rows, { B: { state: 'En revisión' } }, []), 'E');
  assert.equal(ap.pickUnit(rows, {}, ['B', 'E']), 'F');
  assert.equal(ap.pickUnit([row('A', { estado: 'Completada' })], {}, []), null);
});

test('rp296-e: high risk is read from the row Notas; hold matches path prefixes', () => {
  assert.equal(ap.isHighRisk(row('X', { notas: 'ZONA CRÍTICA (manda comandos)' })), true);
  assert.equal(ap.isHighRisk(row('X', { notas: 'algo. RIESGO ALTO: PR propio' })), true);
  assert.equal(ap.isHighRisk(row('X', { notas: 'zona critica' })), true);
  assert.equal(ap.isHighRisk(row('X', { notas: 'Pantalla: la aprueba la persona' })), false);
  assert.equal(ap.touchesHold(['server/a.js', 'public/x.css'], ['public/']), true);
  assert.equal(ap.touchesHold(['server/a.js', 'publicity.md'], ['public/']), false);
  assert.equal(ap.touchesHold(['public/x.css'], []), false);
});

// ---------- the driver ----------
const ID = 'r1';
const GREEN = { state: 'success' };
function world(o = {}) {
  const w = {
    mode: 'auto-nowait', hold: ['public/'], state: 'idle', outcome: null, tree: { current: 'main', base: 'main', dirty: false },
    rows: [row('T1'), row('T2', { dependsOn: ['T1'] }), row('T3')], derived: {}, panel: { state: 'ready-to-commit' },
    prs: [], files: [], sends: [], merges: [], notices: [], log: [], clock: 1000, dialogs: 0, ...o,
  };
  w.ap = ap.createAutopilot({
    // Like the server: a repo whose mode is off is not listed at all.
    repos: () => (w.mode === 'off' ? [] : [{ id: ID, path: 'C:\\dev\\a', name: 'a', autopilot: { mode: w.mode, hold: w.hold } }]),
    host: { stateOf: () => w.state, outcomeOf: () => w.outcome, dialog: () => { w.dialogs++; }, renew: async () => ({}) },
    send: async (repo, key, opts = {}) => { if (w.sendFails) throw Object.assign(new Error(w.sendFails), { status: 409 }); w.sends.push(opts.unit ? `${key} ${opts.unit}` : opts.pr ? `${key} #${opts.pr}` : key); w.state = 'busy'; return w.sendResult || { sent: true, confirmed: true }; },
    tree: async () => w.tree,
    // `gate`: a promise the GitHub and roadmap reads wait for, to turn the mode off while a pass is reading.
    roadmap: async () => { if (w.gate) await w.gate; return { available: true, rows: w.rows, derived: w.derived }; },
    panelState: async () => ({ at: new Date(w.clock).toISOString(), ...w.panel }),
    prs: async () => { if (w.gate) await w.gate; return { prs: w.prs }; },
    prFiles: async () => w.files,
    merge: async (repo, n) => { w.merges.push(n); },
    notify: (id, n) => w.notices.push(n.kind),
    log: (e) => w.log.push(e),
    now: () => w.clock,
  });
  // A turn the panel sent ends done (or as given) a bit later, and the session is free again.
  w.finish = (kind = 'done') => { w.clock += 10; w.outcome = { kind, at: w.clock }; w.state = 'idle'; w.clock += 10; };
  w.tick = () => w.ap.tick();
  return w;
}
const prOf = (o = {}) => ({ number: 9, title: 'feat: thing (T1)', head: 'feat/t1', checks: { state: 'pending' }, ready: false, ...o });

test('rp296-f: the whole cycle: next <ID>, ship, merge on green, base, next', async () => {
  const w = world();
  await w.tick();
  assert.deepEqual(w.sends, ['flow-next T1']);
  await w.tick(); // busy: nothing
  assert.deepEqual(w.sends, ['flow-next T1']);
  w.finish(); await w.tick();
  assert.deepEqual(w.sends, ['flow-next T1', 'flow-ship']);
  w.finish(); w.prs = [prOf()]; await w.tick(); await w.tick(); // PR found, CI pending
  assert.deepEqual(w.merges, []);
  w.prs = [prOf({ checks: GREEN, ready: true })]; w.clock += 120000; await w.tick();
  assert.deepEqual(w.merges, [9]);
  assert.deepEqual(w.sends, ['flow-next T1', 'flow-ship', 'flow-base']);
  w.finish(); w.rows = [row('T1', { estado: 'Completada' }), row('T2', { dependsOn: ['T1'] }), row('T3')]; w.prs = [];
  await w.tick(); await w.tick();
  assert.deepEqual(w.sends.at(-1), 'flow-next T2');
  assert.deepEqual(w.log.filter((e) => e.event === 'merged').map((e) => [e.unit, e.pr]), [['T1', 9]]);
  assert.deepEqual(w.notices, []);
});

test('rp296-g (abuse): an open question is never answered; the autopilot waits, warns once and goes on after the answer', async () => {
  const w = world();
  await w.tick();
  w.state = 'asking';
  for (let i = 0; i < 3; i++) await w.tick();
  assert.equal(w.dialogs, 0);
  assert.deepEqual(w.sends, ['flow-next T1']);
  assert.deepEqual(w.notices, ['autopilot-question']);
  w.finish(); await w.tick();
  assert.deepEqual(w.sends, ['flow-next T1', 'flow-ship']);
});

test('rp296-h (abuse): the PR of a critical-zone row is never merged, even green; it stays open and the cycle goes on with a row that does not depend on it', async () => {
  const w = world({ rows: [row('T1', { notas: 'ZONA CRÍTICA: pruebas primero' }), row('T2', { dependsOn: ['T1'] }), row('T3')] });
  await w.tick(); w.finish(); await w.tick(); w.finish();
  w.prs = [prOf({ checks: GREEN, ready: true })];
  await w.tick(); w.clock += 120000; await w.tick();
  assert.deepEqual(w.merges, []);
  assert.equal(w.sends.at(-1), 'flow-base');
  assert.deepEqual(w.log.filter((e) => e.event === 'parked').map((e) => [e.unit, e.reason]), [['T1', 'high-risk']]);
  w.finish(); w.derived = { T1: { state: 'En revisión' } }; await w.tick(); await w.tick();
  assert.equal(w.sends.at(-1), 'flow-next T3');
});

test('rp296-i (abuse): a PR that touches a hold path is never merged', async () => {
  const w = world({ files: ['server/x.js', 'public/app.css'] });
  await w.tick(); w.finish(); await w.tick(); w.finish();
  w.prs = [prOf({ checks: GREEN, ready: true })];
  await w.tick(); w.clock += 120000; await w.tick();
  assert.deepEqual(w.merges, []);
  assert.deepEqual(w.log.filter((e) => e.event === 'parked').map((e) => e.reason), ['hold']);
});

test('rp296-j: CI red once sends fix-pr and ships again; red twice in the same task pauses with a push notice and sends nothing more', async () => {
  const w = world();
  await w.tick(); w.finish(); await w.tick(); w.finish();
  w.prs = [prOf({ checks: { state: 'failed' } })];
  await w.tick(); w.clock += 120000; await w.tick();
  assert.deepEqual(w.sends.slice(2), ['fix-pr #9']);
  w.finish(); await w.tick();
  assert.deepEqual(w.sends.slice(2), ['fix-pr #9', 'flow-ship']);
  w.finish(); await w.tick(); w.clock += 120000; await w.tick();
  assert.deepEqual(w.sends.slice(2), ['fix-pr #9', 'flow-ship']);
  assert.deepEqual(w.notices, ['autopilot-paused']);
  assert.equal(w.ap.status(ID).paused, 'ci-failed-twice');
  w.prs = [prOf({ checks: GREEN, ready: true })]; w.clock += 120000; await w.tick(); await w.tick();
  assert.deepEqual(w.merges, []);
});

test('rp296-k: fixed stops pause: no row left, not on a clean base, a turn that did not end done, not ready-to-commit, a refused send', async () => {
  const cases = [
    [{ rows: [row('T1', { estado: 'Completada' })] }, 'no-row'],
    [{ tree: { current: 'feat/x', base: 'main', dirty: false } }, 'not-on-clean-base'],
    [{ tree: { current: 'main', base: 'main', dirty: true } }, 'not-on-clean-base'],
    [{ sendFails: 'The session is busy' }, 'send-failed'],
  ];
  for (const [o, reason] of cases) {
    const w = world(o);
    await w.tick(); await w.tick();
    assert.equal(w.ap.status(ID).paused, reason, reason);
    assert.deepEqual(w.notices, ['autopilot-paused'], reason);
  }
  const failed = world(); await failed.tick(); failed.finish('failed'); await failed.tick();
  assert.equal(failed.ap.status(ID).paused, 'turn-failed');
  assert.deepEqual(failed.sends, ['flow-next T1']);
  const notReady = world({ panel: { state: 'needs-input' } }); await notReady.tick(); notReady.finish(); await notReady.tick();
  assert.equal(notReady.ap.status(ID).paused, 'not-ready-to-commit');
  assert.deepEqual(notReady.sends, ['flow-next T1']);
});

test('rp296-l: with the mode off nothing is sent; reset clears a pause and starts over', async () => {
  const off = world({ mode: 'off' });
  await off.tick(); await off.tick();
  assert.deepEqual(off.sends, []);
  const w = world({ rows: [] });
  await w.tick();
  assert.equal(w.ap.status(ID).paused, 'no-row');
  w.rows = [row('T1')]; await w.tick();
  assert.deepEqual(w.sends, []);
  w.ap.reset(ID); await w.tick();
  assert.deepEqual(w.sends, ['flow-next T1']);
  assert.equal(w.ap.status(ID).paused, null);
});

// A gate to hold a pass in the middle of a read; `open()` lets it go on.
const gate = (w) => { let open; w.gate = new Promise((r) => { open = r; }); return () => { w.gate = null; open(); }; };

test('rp296-n (abuse): the mode turned off while a pass reads GitHub or the roadmap: nothing is sent or merged after it', async () => {
  const w = world();
  await w.tick(); w.finish(); await w.tick(); w.finish();
  w.prs = [prOf({ checks: GREEN, ready: true })];
  await w.tick(); w.clock += 120000;
  let open = gate(w);
  let pass = w.tick();
  w.mode = 'off'; w.ap.reset(ID); open(); await pass;
  assert.deepEqual(w.merges, []);
  assert.deepEqual(w.sends, ['flow-next T1', 'flow-ship']);
  const p = world();
  open = gate(p); pass = p.tick();
  p.mode = 'off'; p.ap.reset(ID); open(); await pass;
  assert.deepEqual(p.sends, []);
  // Sending the mode again (reset) during a read starts a fresh run: the old pass does not act for it either.
  const r = world();
  open = gate(r); pass = r.tick();
  r.ap.reset(ID); open(); await pass;
  assert.deepEqual(r.sends, []);
});

test('rp296-o: hold prefixes are written the Git way, and a repo with no hold holds public/', () => {
  const { cleanAutopilot } = require('../server/config.js');
  assert.deepEqual(cleanAutopilot({ mode: 'auto', hold: ['public\\', './public/', 'docs\\img\\'] }).hold, ['public/', 'docs/img/']);
  assert.deepEqual(ap.holdOf(cleanAutopilot({ mode: 'auto' })), ['public/']);
  assert.deepEqual(ap.holdOf(cleanAutopilot('auto')), ['public/']);
  assert.deepEqual(ap.holdOf(cleanAutopilot({ mode: 'auto', hold: [] })), []);
});

test('rp296-p: autopilot-log.jsonl is ignored by Git, so the log never dirties the tree the autopilot needs clean', () => {
  const r = require('node:child_process').spawnSync('git', ['check-ignore', '-q', 'autopilot-log.jsonl'], { cwd: path.join(__dirname, '..') });
  assert.equal(r.status, 0);
});

test('rp296-q: an order pi did not take at once (queued or handled) pauses; a ready-to-commit older than the order pauses', async () => {
  const q = world({ sendResult: { sent: true, confirmed: false } });
  await q.tick();
  assert.equal(q.ap.status(ID).paused, 'not-confirmed');
  const s = world({ panel: { state: 'ready-to-commit', at: '1970-01-01T00:00:00.500Z' } });
  await s.tick(); s.finish(); await s.tick();
  assert.equal(s.ap.status(ID).paused, 'not-ready-to-commit');
  assert.deepEqual(s.sends, ['flow-next T1']);
});

test('rp296-r: high risk is found however the Notas are written', () => {
  for (const notas of ['ZONA CRI\u0301TICA', 'zona  crítica', 'Riesgo: alto', 'riesgo\talto']) assert.equal(ap.isHighRisk(row('X', { notas })), true, notas);
});

test('rp296-s (abuse): a hold list the panel cannot use is refused, never saved as "hold nothing"; only an explicit [] holds nothing', () => {
  fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ groups: [{ name: 'g', repos: [{ path: 'C:\\dev\\a' }] }] }));
  const id = lib.repoId('C:\\dev\\a');
  const before = fs.readFileSync(process.env.REPO_PANEL_CONFIG, 'utf8');
  for (const hold of [[7], ['C:/x/'], ['../public/'], ['public/', '']]) assert.throws(() => ap.setMode(id, 'auto', hold), (e) => e.status === 400 && /hold/.test(e.message), JSON.stringify(hold));
  assert.equal(fs.readFileSync(process.env.REPO_PANEL_CONFIG, 'utf8'), before);
  // A leading / is a Git path from the root of the repo.
  assert.deepEqual(ap.setMode(id, 'auto', ['/public/']).hold, ['public/']);
  assert.deepEqual(ap.setMode(id, 'auto', []).hold, []);
  // By hand: a non-empty list that cleans down to nothing holds public/.
  const { cleanAutopilot } = require('../server/config.js');
  assert.deepEqual(ap.holdOf(cleanAutopilot({ mode: 'auto', hold: [7, 'C:/x'] })), ['public/']);
});

test('rp296-t: hold matches without case (Public/ holds public/) and zona-crítica is high risk', () => {
  assert.equal(ap.touchesHold(['public/app.css'], ['Public/']), true);
  assert.equal(ap.touchesHold(['PUBLIC/app.css'], ['public/']), true);
  assert.equal(ap.isHighRisk(row('X', { notas: 'zona-crítica' })), true);
});

test('rp296-u: a mode turned off by editing config.json (no reset) drops the run: on again, it starts from pick', async () => {
  const w = world();
  await w.tick(); w.finish(); await w.tick(); w.finish();
  w.prs = [prOf({ checks: GREEN, ready: true })]; await w.tick();
  w.mode = 'off'; await w.tick();
  w.mode = 'auto'; w.clock += 120000; await w.tick();
  assert.deepEqual(w.merges, []);
  assert.equal(w.ap.status(ID).phase, 'next');
  assert.equal(w.sends.at(-1), 'flow-next T1');
});

test('rp296-m: a turn that ended before the order was sent does not count as its end', async () => {
  const w = world({ outcome: { kind: 'done', at: 500 } });
  await w.tick();
  w.state = 'idle'; // free again before pi ran the order: the outcome is still the old one
  await w.tick(); await w.tick();
  assert.deepEqual(w.sends, ['flow-next T1']);
  w.finish(); await w.tick();
  assert.deepEqual(w.sends, ['flow-next T1', 'flow-ship']);
});
