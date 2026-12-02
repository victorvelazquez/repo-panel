'use strict';
// RP296f: what a repo needs before its autopilot can turn on. requirements.json keeps them apart from the repo's own requirements
// (`autopilotRequirements`): the roadmap table, the entrega block, the panel 'piloto' block (the rule that marks the recommended option and a
// reversible question) and a hold list the person chose. POST /api/autopilot refuses to turn the autopilot on in a repo that does not meet the
// required ones, and a running autopilot pauses before its next row when the repo stops meeting them.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-rp296f-'));
process.env.REPO_PANEL_CONFIG = path.join(dir, 'config.json');

const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../lib.js');
const checks = require('../checks.js');
const { loadConfig } = require('../server/config.js');
const ap = require('../server/autopilot.js');

test.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

const ROOT = path.join(__dirname, '..');
const REGISTRY = JSON.parse(fs.readFileSync(path.join(ROOT, 'requirements.json'), 'utf8'));
const block = (name) => fs.readFileSync(path.join(ROOT, 'requirements', 'blocks', `${name}.md`), 'utf8');
const ROADMAP = '**Dónde está:** x\n**Qué sigue:** y\n**Qué lo bloquea:** z\n\n| ID | Entrega | Depende de | Estado |\n| --- | --- | --- | --- |\n| T1 | a | — | Pendiente |\n';
const file = (text) => ({ available: true, text });
const facts = ({ agents = `# r\n\n${block('entrega')}\n${block('piloto')}\n`, roadmap = ROADMAP, holdChosen = true } = {}) => ({
  base: { status: 'ok', name: 'main' },
  files: { agents: file(agents), roadmap: file(roadmap) },
  autopilot: { holdChosen },
});
const byId = (out) => Object.fromEntries(out.results.map((r) => [r.id, r]));

// ---------- the checks ----------
test('rp296f-a: a repo with the table, the entrega and piloto blocks and a chosen hold list meets every autopilot requirement', () => {
  const out = checks.evaluate(REGISTRY, facts(), 'autopilotRequirements');
  assert.deepEqual(out.results.map((r) => [r.id, r.status]), [['roadmap-table', 'pass'], ['entrega-block', 'pass'], ['piloto-block', 'pass'], ['autopilot-hold', 'pass']]);
  assert.equal(out.summary.ready, true);
});

test('rp296f-b: without the piloto block the autopilot is not ready, and the failure names the block', () => {
  const out = checks.evaluate(REGISTRY, facts({ agents: `# r\n\n${block('entrega')}\n` }), 'autopilotRequirements');
  assert.equal(byId(out)['piloto-block'].status, 'fail');
  assert.equal(out.summary.ready, false);
  // An older version of the block is outdated, which is not ready either.
  const old = block('piloto').replace(/panel:piloto v[\d.]+/, 'panel:piloto v0.9');
  const outdated = checks.evaluate(REGISTRY, facts({ agents: `# r\n\n${block('entrega')}\n${old}\n` }), 'autopilotRequirements');
  assert.equal(byId(outdated)['piloto-block'].status, 'outdated');
  assert.equal(outdated.summary.ready, false);
});

test('rp296f-c: no hold list chosen leaves its requirement open without stopping the autopilot (public/ stays held); its remedy keeps it for the person', () => {
  const out = checks.evaluate(REGISTRY, facts({ holdChosen: false }), 'autopilotRequirements');
  const hold = byId(out)['autopilot-hold'];
  assert.equal(hold.status, 'fail');
  assert.equal(hold.level, 'recommended');
  assert.match(hold.remedy, /person/i);
  assert.equal(out.summary.ready, true);
  // Not read at all is unavailable, never a pass.
  const unread = checks.evaluate(REGISTRY, { ...facts(), autopilot: undefined }, 'autopilotRequirements');
  assert.equal(byId(unread)['autopilot-hold'].status, 'unavailable');
});

test('rp296f-d: a roadmap table with errors or a missing entrega block is not ready', () => {
  const bad = checks.evaluate(REGISTRY, facts({ roadmap: '| ID | Entrega | Depende de | Estado |\n| --- | --- | --- | --- |\n| T1 | a | — | Hecho |\n' }), 'autopilotRequirements');
  assert.equal(byId(bad)['roadmap-table'].status, 'fail');
  assert.equal(bad.summary.ready, false);
  const noEntrega = checks.evaluate(REGISTRY, facts({ agents: `# r\n\n${block('piloto')}\n` }), 'autopilotRequirements');
  assert.equal(byId(noEntrega)['entrega-block'].status, 'fail');
  assert.equal(noEntrega.summary.ready, false);
});

test('rp296f-e: the repo requirements are unchanged: the piloto block is not asked of a repo without the autopilot', () => {
  const ids = REGISTRY.requirements.map((r) => r.id);
  assert.ok(!ids.includes('piloto-block'));
  assert.ok(!ids.includes('autopilot-hold'));
});

// ---------- the hold list is the person's ----------
const writeConfig = (repos) => fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ groups: [{ name: 'g', repos }] }));
const ID_A = lib.repoId('C:\\dev\\a');

test('rp296f-f: a hold list nobody wrote is not saved as chosen; public/ is still held', () => {
  writeConfig([{ path: 'C:\\dev\\a', autopilot: { mode: 'off' } }]);
  ap.setMode(ID_A, 'off');
  const raw = JSON.parse(fs.readFileSync(process.env.REPO_PANEL_CONFIG, 'utf8')).groups[0].repos[0].autopilot;
  assert.equal(raw.hold, undefined);
  assert.deepEqual(ap.holdOf(loadConfig().groups[0].repos[0].autopilot), ['public/']);
  // One the person sends is saved, and kept by a later mode change without hold.
  ap.setMode(ID_A, 'off', ['docs/']);
  ap.setMode(ID_A, 'off');
  assert.deepEqual(JSON.parse(fs.readFileSync(process.env.REPO_PANEL_CONFIG, 'utf8')).groups[0].repos[0].autopilot.hold, ['docs/']);
  // A list written by hand whose entries are all unusable is no choice: public/ is held and the requirement stays open.
  writeConfig([{ path: 'C:\\dev\\a', autopilot: { mode: 'off', hold: [7, 'C:/x'] } }]);
  assert.equal(loadConfig().groups[0].repos[0].autopilot.hold, undefined);
  assert.deepEqual(ap.holdOf(loadConfig().groups[0].repos[0].autopilot), ['public/']);
  // An explicit empty list is a choice too (it holds nothing).
  ap.setMode(ID_A, 'off', []);
  assert.deepEqual(ap.holdOf(loadConfig().groups[0].repos[0].autopilot), []);
});

// ---------- the guard of POST /api/autopilot ----------
const notReady = async () => ({ ready: false, missing: ['piloto-block'] });
const ready = async () => ({ ready: true, missing: [] });

test('rp296f-g (abuse): turning the autopilot on in a repo that does not meet its requirements is refused with 409 and the config is unchanged', async () => {
  writeConfig([{ path: 'C:\\dev\\a', autopilot: { mode: 'off' } }]);
  const before = fs.readFileSync(process.env.REPO_PANEL_CONFIG, 'utf8');
  for (const mode of ['auto', 'auto-nowait']) {
    await assert.rejects(ap.setModeChecked(ID_A, mode, undefined, notReady), (e) => e.status === 409 && /piloto-block/.test(e.message));
  }
  // A readiness that cannot be read refuses too.
  await assert.rejects(ap.setModeChecked(ID_A, 'auto', undefined, async () => { throw new Error('no base'); }), (e) => e.status === 409);
  await assert.rejects(ap.setModeChecked(ID_A, 'auto', undefined, async () => null), (e) => e.status === 409);
  assert.equal(fs.readFileSync(process.env.REPO_PANEL_CONFIG, 'utf8'), before);
});

test('rp296f-h: turning it off never asks the requirements; on in a repo that meets them is saved', async () => {
  writeConfig([{ path: 'C:\\dev\\a', autopilot: { mode: 'auto' } }]);
  let asked = 0;
  assert.equal((await ap.setModeChecked(ID_A, 'off', undefined, async () => { asked++; return { ready: false, missing: [] }; })).mode, 'off');
  assert.equal(asked, 0);
  assert.equal((await ap.setModeChecked(ID_A, 'auto', undefined, ready)).mode, 'auto');
  // An unknown mode or repo is refused as before, without reading the requirements.
  await assert.rejects(ap.setModeChecked(ID_A, 'on', undefined, ready), (e) => e.status === 400);
  await assert.rejects(ap.setModeChecked('nope', 'auto', undefined, ready), (e) => e.status === 404);
});

// ---------- a running autopilot ----------
function world({ meets }) {
  const w = { sends: [], notices: [], log: [], clock: 1000, state: 'idle', checks: 0 };
  w.ap = ap.createAutopilot({
    repos: () => [{ id: 'r1', path: 'C:\\dev\\a', name: 'a', autopilot: { mode: 'auto' } }],
    host: { stateOf: () => w.state, outcomeOf: () => null, renew: async () => ({}) },
    send: async (repo, key, opts = {}) => { w.sends.push(opts.unit ? `${key} ${opts.unit}` : key); w.state = 'busy'; return { sent: true, confirmed: true }; },
    tree: async () => ({ current: 'main', base: 'main', dirty: false }),
    roadmap: async () => ({ available: true, rows: [{ id: 'T1', entrega: 'a', estado: 'Pendiente', dependsOn: [], notas: '' }], derived: {} }),
    ready: async () => { w.checks++; return meets(); },
    notify: (id, n) => w.notices.push(n.kind),
    log: (e) => w.log.push(e),
    now: () => w.clock,
  });
  return w;
}

test('rp296f-i (abuse): a running autopilot whose repo no longer meets the requirements pauses before the next row and sends nothing', async () => {
  const w = world({ meets: () => ({ ready: false, missing: ['piloto-block'] }) });
  await w.ap.tick();
  assert.deepEqual(w.sends, []);
  assert.equal(w.ap.status('r1').paused, 'requirements');
  // Unreadable requirements pause too.
  const u = world({ meets: () => { throw new Error('offline'); } });
  await u.ap.tick();
  assert.deepEqual(u.sends, []);
  assert.equal(u.ap.status('r1').paused, 'requirements');
});

test('rp296f-j: a repo that meets them takes its row as before', async () => {
  const w = world({ meets: () => ({ ready: true, missing: [] }) });
  await w.ap.tick();
  assert.deepEqual(w.sends, ['flow-next T1']);
  assert.equal(w.checks, 1);
});

test('rp296f-k (abuse): with no hold list written, a green PR that touches public/ is still never merged', async () => {
  const w = { sends: [], merges: [], clock: 1000, state: 'idle', outcome: null };
  const a = ap.createAutopilot({
    repos: () => [{ id: 'r1', path: 'C:\dev\a', name: 'a', autopilot: { mode: 'auto' } }],
    host: { stateOf: () => w.state, outcomeOf: () => w.outcome, renew: async () => ({}) },
    send: async (repo, key, opts = {}) => { w.sends.push(opts.unit ? `${key} ${opts.unit}` : key); w.state = 'busy'; return { sent: true, confirmed: true }; },
    tree: async () => ({ current: 'main', base: 'main', dirty: false }),
    roadmap: async () => ({ available: true, rows: [{ id: 'T1', entrega: 'a', estado: 'Pendiente', dependsOn: [], notas: '' }], derived: {} }),
    ready: async () => ({ ready: true, missing: [] }),
    panelState: async () => ({ state: 'ready-to-commit', at: new Date(w.clock).toISOString() }),
    prs: async () => ({ prs: [{ number: 9, title: 'feat: thing (T1)', head: 'feat/t1', checks: { state: 'success' }, ready: true }] }),
    prFiles: async () => ['public/app.js'],
    merge: async (repo, n) => { w.merges.push(n); },
    notify: () => {},
    log: () => {},
    now: () => w.clock,
  });
  const finish = () => { w.clock += 10; w.outcome = { kind: 'done', at: w.clock }; w.state = 'idle'; w.clock += 10; };
  await a.tick(); finish();
  await a.tick(); finish();
  await a.tick();
  w.clock += 120000;
  await a.tick();
  assert.deepEqual(w.sends.slice(0, 2), ['flow-next T1', 'flow-ship']);
  assert.deepEqual(w.merges, []);
  assert.deepEqual(a.status('r1').parked, ['T1']);
});
