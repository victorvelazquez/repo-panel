'use strict';
// RP298a: the autopilot of a room, server side. A room's `autopilot` in config.json ('off', 'auto', 'auto-nowait') applies to all its members while
// it is set, over the repo's own mode; a value that is not a mode counts as 'off'. Setting it on asks every member's requirements first and logs one
// `mode` entry per member, so each member's report of RP297a keeps working; the room's report joins them. The presence of the room log comes from
// that mode. The exit of the room's orders lets a ship order go without the person only with the room's own `autopilot` exactly 'auto-nowait'.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-rp298a-'));
process.env.REPO_PANEL_CONFIG = path.join(dir, 'config.json');

const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../lib.js');
const { loadConfig, saveConfig, effectiveAutopilot } = require('../server/config.js');
const ap = require('../server/autopilot.js');
const { createRoomOrders } = require('../server/roomorders.js');
const { createBitacora } = require('../server/bitacora.js');
const { salaRoom } = require('../server/salaorden.js');

test.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

const A = path.join(dir, 'a');
const B = path.join(dir, 'b');
const ROOM = path.join(dir, 'room');
const IA = lib.repoId(A);
const IB = lib.repoId(B);
const LOG = path.join(dir, 'autopilot-log.jsonl');
const CONFIG = process.env.REPO_PANEL_CONFIG;
function writeConfig(room = {}, repoA = { mode: 'off' }) {
  fs.writeFileSync(CONFIG, JSON.stringify({
    groups: [{ name: 'g', repos: [{ path: A, autopilot: repoA }, { path: B }, { path: ROOM }] }],
    rooms: [{ name: 'Erp', path: ROOM, repos: [IA, IB], ...room }],
  }));
  fs.rmSync(LOG, { force: true });
}
const logLines = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// --- The mode of the room in config.json ---

test('the room mode survives a load and a save, as typed', () => {
  writeConfig({ autopilot: 'auto-nowait' });
  saveConfig(loadConfig());
  assert.equal(JSON.parse(fs.readFileSync(CONFIG, 'utf8')).rooms[0].autopilot, 'auto-nowait');
  writeConfig({ autopilot: 'typo' });
  saveConfig(loadConfig());
  assert.equal(JSON.parse(fs.readFileSync(CONFIG, 'utf8')).rooms[0].autopilot, 'typo');
});

test('effective mode: the room mode wins while set; a room without one leaves the repo its own; a bad room value is off', () => {
  const repo = { path: A, autopilot: { mode: 'auto', hold: ['docs/'] } };
  const room = (autopilot) => [{ name: 'Erp', repos: [IA], ...(autopilot !== undefined ? { autopilot } : {}) }];
  assert.deepEqual(effectiveAutopilot(repo, IA, room()), { mode: 'auto', hold: ['docs/'] });
  assert.deepEqual(effectiveAutopilot(repo, IA, room('off')), { mode: 'off', hold: ['docs/'], room: 'Erp' });
  assert.deepEqual(effectiveAutopilot({ path: A }, IA, room('auto-nowait')), { mode: 'auto-nowait', room: 'Erp' });
  for (const bad of ['AUTO-NOWAIT', 'yes', true, null, ['auto-nowait']]) assert.equal(effectiveAutopilot(repo, IA, room(bad)).mode, 'off', String(bad));
  assert.deepEqual(effectiveAutopilot(repo, IB, room('auto-nowait')), { mode: 'auto', hold: ['docs/'] }, 'a repo outside the room keeps its own');
});

// --- Setting the room mode ---

test('setting the room mode on asks every member; one that does not meet the requirements refuses it and nothing changes', async () => {
  writeConfig();
  const before = fs.readFileSync(CONFIG, 'utf8');
  const asked = [];
  const ready = (repo) => { asked.push(repo.id); return repo.id === IB ? { ready: false, missing: ['autopilot-block'] } : { ready: true }; };
  await assert.rejects(ap.setRoomModeChecked('Erp', 'auto', ready), (err) => err.status === 409 && err.message.includes(path.basename(B)) && err.message.includes('autopilot-block'));
  assert.deepEqual(asked.sort(), [IA, IB].sort());
  await assert.rejects(ap.setRoomModeChecked('Erp', 'auto', () => { throw new Error('boom'); }), (err) => err.status === 409);
  assert.equal(fs.readFileSync(CONFIG, 'utf8'), before);
  assert.deepEqual(logLines(), []);
});

test('a bad mode or an unknown room is refused and nothing changes', async () => {
  writeConfig();
  const before = fs.readFileSync(CONFIG, 'utf8');
  await assert.rejects(ap.setRoomModeChecked('Erp', 'manual', () => ({ ready: true })), (err) => err.status === 400);
  await assert.rejects(ap.setRoomModeChecked('Nope', 'auto', () => ({ ready: true })), (err) => err.status === 404);
  assert.equal(fs.readFileSync(CONFIG, 'utf8'), before);
  assert.deepEqual(logLines(), []);
});

test('setting the room mode writes it in config.json and one mode entry per member; off never asks', async () => {
  writeConfig();
  const saved = await ap.setRoomModeChecked('erp', 'auto-nowait', () => ({ ready: true }));
  assert.deepEqual(saved, { room: 'Erp', mode: 'auto-nowait', members: [IA, IB] });
  assert.equal(JSON.parse(fs.readFileSync(CONFIG, 'utf8')).rooms[0].autopilot, 'auto-nowait');
  await ap.setRoomModeChecked('Erp', 'off', () => { throw new Error('off must not ask'); });
  assert.deepEqual(logLines().map((l) => [l.repo, l.event, l.mode, l.room]), [
    [IA, 'mode', 'auto-nowait', 'Erp'], [IB, 'mode', 'auto-nowait', 'Erp'], [IA, 'mode', 'off', 'Erp'], [IB, 'mode', 'off', 'Erp'],
  ]);
});

test('abuse: a repo that follows its room refuses its own mode with 409 and nothing changes; a room without a mode leaves it its own', async () => {
  writeConfig({ autopilot: 'off' });
  fs.writeFileSync(LOG, '');
  const before = [fs.readFileSync(CONFIG, 'utf8'), fs.readFileSync(LOG, 'utf8')];
  let asked = 0;
  await assert.rejects(ap.setModeChecked(IA, 'auto', undefined, () => { asked++; return { ready: true }; }), { status: 409, message: "This repo follows the autopilot of room Erp: change the room's mode" });
  await assert.rejects(ap.setModeChecked(IA, 'off', undefined, () => ({ ready: true })), { status: 409 });
  assert.equal(asked, 0);
  assert.deepEqual([fs.readFileSync(CONFIG, 'utf8'), fs.readFileSync(LOG, 'utf8')], before);
  writeConfig();
  assert.deepEqual(await ap.setModeChecked(IA, 'auto', undefined, () => ({ ready: true })), { mode: 'auto' });
  assert.deepEqual(logLines().map((l) => [l.repo, l.mode, l.room]), [[IA, 'auto', undefined]]);
});

test('unsetting the room mode (null) removes it without asking, logs each member back to its own mode, and frees their own mode', async () => {
  writeConfig({ autopilot: 'auto-nowait' }, { mode: 'auto', hold: ['docs/'] });
  const saved = await ap.setRoomModeChecked('erp', null, () => { throw new Error('null must not ask'); });
  assert.deepEqual(saved, { room: 'Erp', mode: null, members: [IA, IB] });
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(CONFIG, 'utf8')).rooms[0], 'autopilot'), false);
  assert.deepEqual(logLines().map((l) => [l.repo, l.event, l.mode, l.room, typeof l.at]), [[IA, 'mode', 'auto', 'Erp', 'string'], [IB, 'mode', 'off', 'Erp', 'string']]);
  assert.equal(effectiveAutopilot(loadConfig().groups[0].repos[0], IA, loadConfig().rooms).mode, 'auto');
  assert.deepEqual(await ap.setModeChecked(IA, 'off', undefined, () => ({ ready: true })), { mode: 'off', hold: ['docs/'] });
  await assert.rejects(ap.setRoomModeChecked('Erp', undefined, () => ({ ready: true })), { status: 400 });
});

test('the room report joins the reports of its members, each entry with its member, by hour', () => {
  writeConfig();
  const at = (m) => `2026-12-09T10:0${m}:00.000Z`;
  const entries = [
    { at: at(1), repo: IA, event: 'mode', mode: 'auto-nowait' }, { at: at(1), repo: IB, event: 'mode', mode: 'auto-nowait' },
    { at: at(3), repo: IB, event: 'sent', key: 'flow-next', unit: 'B1' }, { at: at(4), repo: IA, event: 'sent', key: 'flow-next', unit: 'A1' },
    { at: at(5), repo: IA, event: 'paused', reason: 'x' }, { at: at(2), repo: IB, event: 'paused', reason: 'y' },
    { at: at(6), repo: 'other', event: 'sent', key: 'flow-next', unit: 'Z9' },
  ];
  fs.writeFileSync(LOG, entries.map((x) => JSON.stringify(x)).join('\n'));
  const r = ap.reportForRoom('Erp');
  assert.equal(r.room, 'Erp');
  assert.deepEqual(r.members.map((m) => [m.repo, m.period && m.period.mode]), [[IA, 'auto-nowait'], [IB, 'auto-nowait']]);
  assert.deepEqual(r.taken, [{ repo: IA, unit: 'A1' }, { repo: IB, unit: 'B1' }]);
  assert.deepEqual(r.stops.map((s) => [s.repo, s.reason]), [[IB, 'y'], [IA, 'x']]);
  assert.throws(() => ap.reportForRoom('Nope'), (err) => err.status === 404);
});

// --- The presence of the room log ---

test('presence comes from the room mode; without a mode the last presence aviso still counts', () => {
  const logDir = fs.mkdtempSync(path.join(dir, 'log-'));
  createBitacora({ dir: logDir }).evento({ tipo: 'aviso', origen: 'presencia', presencia: 'ausente', texto: 'se fue' });
  const pres = (modo) => createBitacora({ dir: logDir, modo: () => modo }).presencia();
  assert.deepEqual(pres('auto-nowait'), { presencia: 'ausente', plazoMin: 0, desde: null, modo: 'auto-nowait' });
  assert.deepEqual(pres('auto'), { presencia: 'presente', plazoMin: 45, desde: null, modo: 'auto' });
  assert.deepEqual(pres('off'), { presencia: 'presente', plazoMin: 45, desde: null, modo: 'off' });
  assert.deepEqual(pres('typo'), { presencia: 'presente', plazoMin: 45, desde: null, modo: 'off' });
  assert.equal(pres(undefined).presencia, 'ausente');
  assert.equal(pres(undefined).modo, undefined);
});

// --- The exit of the room's orders: ship without the person ---

const BRIEF = Object.freeze({ objective: 'Ship the work', context: 'The room is on autopilot', readings: 'The tree', delivery: 'A PR', limits: 'No merge' });
function orders(room) {
  const sdir = fs.mkdtempSync(path.join(dir, 'orders-'));
  const calls = [];
  const send = async (repo, key) => { calls.push([repo.id, key]); return { sent: true }; };
  const o = createRoomOrders({ dir: sdir, send, rooms: () => [room], repoOf: (id) => ({ id, path: `/r/${id}` }), tree: async () => ({ current: 'feat', base: 'main', dirty: true }), prs: async () => ({ prs: [] }) });
  const lines = () => fs.readFileSync(path.join(sdir, 'room-orders.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { o, calls, lines };
}

test('abuse: a ship order without the person is refused unless the room itself is exactly in auto-nowait', async () => {
  const inherited = Object.create({ autopilot: 'auto-nowait' });
  Object.assign(inherited, { name: 'Erp', repos: ['api'] });
  for (const room of [{ name: 'Erp', repos: ['api'] }, ...['off', 'auto', 'AUTO-NOWAIT', 'yes', true].map((v) => ({ name: 'Erp', repos: ['api'], autopilot: v })), { name: 'Erp', repos: ['api'], autopilot: ['auto-nowait'] }, inherited]) {
    const { o, calls, lines } = orders(room);
    await assert.rejects(o.order({ room: 'Erp', member: 'api', kind: 'ship', brief: { ...BRIEF } }), { status: 403, message: "A ship order needs the person's confirmation" });
    assert.deepEqual(calls, []);
    assert.deepEqual(lines().map((l) => [l.kind, l.result, l.reason]), [['ship', 'refused', 'needs-person']]);
  }
});

test('with the room in auto-nowait a ship order goes without the person, logged as the autopilot; the other classes do not change', async () => {
  const room = { name: 'Erp', repos: ['api'], autopilot: 'auto-nowait' };
  const { o, calls, lines } = orders(room);
  await o.order({ room: 'Erp', member: 'api', kind: 'ship', brief: { ...BRIEF } });
  assert.deepEqual(calls, [['api', 'flow-ship']]);
  assert.deepEqual(lines().map((l) => [l.result, l.by]), [['sending', 'autopilot'], ['sent', 'autopilot']]);
  await assert.rejects(o.order({ room: 'Erp', member: 'web', kind: 'ship', brief: { ...BRIEF } }), { status: 403, message: /not a member/ });
  await assert.rejects(o.order({ room: 'Erp', member: 'api', kind: 'next', unit: 'T1', brief: { ...BRIEF } }), { status: 403, message: 'Only the person can pick the unit of a next order' });
  assert.equal(calls.length, 1);
});

test('the CLI room carries the mode of the config.json room with that name, and none when the room is not there', () => {
  writeConfig({ autopilot: 'auto-nowait', cap: 7 });
  const sala = (nombre) => ({ nombre, miembros: [{ nombre: 'api', ruta: A }] });
  assert.deepEqual(salaRoom(sala('erp')), { name: 'erp', repos: ['api'], cap: 7, autopilot: 'auto-nowait' });
  assert.deepEqual(salaRoom(sala('Otra')), { name: 'Otra', repos: ['api'] });
});

test('abuse: a sala.json named like a config.json room in auto-nowait, with a member outside that room, carries no mode (the cap stays)', () => {
  writeConfig({ autopilot: 'auto-nowait', cap: 7 }, { mode: 'off' });
  fs.writeFileSync(CONFIG, JSON.stringify({ ...JSON.parse(fs.readFileSync(CONFIG, 'utf8')), rooms: [{ name: 'Erp', path: ROOM, repos: [IA], autopilot: 'auto-nowait', cap: 7 }] }));
  const sala = (...rutas) => ({ nombre: 'erp', miembros: rutas.map((ruta, i) => ({ nombre: `m${i}`, ruta })) });
  assert.deepEqual(salaRoom(sala(A, path.join(dir, 'outsider'))), { name: 'erp', repos: ['m0', 'm1'], cap: 7 });
  assert.deepEqual(salaRoom(sala(B)), { name: 'erp', repos: ['m0'], cap: 7 }, 'B is in config but not in the room');
  assert.deepEqual(salaRoom(sala(A)), { name: 'erp', repos: ['m0'], cap: 7, autopilot: 'auto-nowait' });
});

test('abuse: sala-bitacora --dir takes the presence from the mode of the config.json room with the sala name, as --sala does', () => {
  const { spawnSync } = require('node:child_process');
  const CLI = path.join(__dirname, '..', 'scripts', 'sala-bitacora.js');
  const folder = fs.mkdtempSync(path.join(dir, 'sala-'));
  fs.writeFileSync(path.join(folder, 'sala.json'), JSON.stringify({ nombre: 'erp', miembros: [{ nombre: 'a', ruta: A }] }));
  const env = { ...process.env, REPO_PANEL_CONFIG: CONFIG, BITACORA_ESTADO: '' };
  const pres = (...flag) => { const r = spawnSync(process.execPath, [CLI, ...flag, 'presencia'], { env }); assert.equal(r.status, 0, r.stderr.toString()); return r.stdout.toString(); };
  writeConfig({ autopilot: 'auto-nowait' });
  assert.equal(pres('--dir', folder), 'ausente 0\n');
  assert.equal(pres('--sala', 'Erp'), 'ausente 0\n');
  writeConfig({ autopilot: 'off' });
  assert.equal(pres('--dir', folder), 'presente 45\n');
  writeConfig();
  assert.equal(pres('--dir', folder), pres('--sala', 'Erp'));
});
