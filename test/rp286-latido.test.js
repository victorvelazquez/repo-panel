'use strict';
// RP286: the heartbeat (latido) and the hourly summary (resumen) run in the server, without a model, with the format of upen-ceo's latido.mjs and
// vigia.mjs resumen. Every 30 minutes each room with members gets one estado event with origen latido in its log (members' sessions, open PRs,
// merges since the last heartbeat, free RAM and roadmap progress); every hour a resumen event, only when something changed since the last one.
// The cadence is read from the log, so a restart of the panel does not write a second heartbeat.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp286-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');
fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ port: 4313, groups: [] }));

const { createLatido } = require('../server/latido.js');
const { createBitacora, roomLogDir } = require('../server/bitacora.js');
const { createServer } = require('../server/http.js');

const GB = 1024 ** 3;
const A = 'aaaaaaaaaa';
const B = 'bbbbbbbbbb';
const ROOMS = [{ name: 'Upen', path: '/room', repos: [A, B] }, { name: 'Empty', path: '/empty', repos: [] }];
const row = (id, name, state, completada, total) => ({ id, name, session: { state }, progress: { total, completada, enRevision: 0, bloqueada: 0, pendiente: total - completada, enCurso: 0 } });

function rig({ rows, prs, freeGB = 8, usage = null } = {}) {
  const dir = fs.mkdtempSync(path.join(scratch, 'l-'));
  const box = {
    t: new Date('2026-12-07T10:00:00Z'),
    rows: rows || [row(A, 'erp', 'busy', 3, 10), row(B, 'web', 'idle', 1, 4)],
    prs: prs || { [A]: [{ number: 7, title: 'Add login', checks: { state: 'success' } }], [B]: [] },
    freeGB,
    usage,
  };
  const latido = createLatido({
    dir,
    rooms: () => ROOMS,
    rows: async () => box.rows,
    prsOf: (id) => box.prs[id] ?? null,
    freeMem: () => box.freeGB * GB,
    usage: async () => box.usage,
    now: () => box.t,
    offsetMinutes: -180,
  });
  const log = (name = 'Upen') => createBitacora({ dir: roomLogDir(path.join(dir, 'bitacora'), name), now: () => box.t, offsetMinutes: -180 });
  const advance = (min) => { box.t = new Date(box.t.getTime() + min * 60e3); };
  return { box, latido, log, advance, dir };
}
const latidos = (ev) => ev.filter((e) => e.tipo === 'estado' && e.origen === 'latido');
const resumenes = (ev) => ev.filter((e) => e.tipo === 'resumen');

test('rp286-a: one tick writes one heartbeat with sessions, PRs, RAM and progress, in the upen-ceo format', async () => {
  const { latido, log } = rig({ freeGB: 2.5 });
  await latido.tick();
  const [e, ...rest] = latidos(log().leer({ todo: true }));
  assert.equal(rest.length, 0);
  assert.equal(e.carril, 'todos');
  assert.equal(e.hora, '2026-12-07T07:00:00');
  assert.deepEqual(e.carriles, { erp: 'busy', web: 'idle' });
  assert.deepEqual(e.prs, { erp: [{ number: 7, title: 'Add login' }], web: [] });
  assert.equal(e.ramLibreGB, 2.5);
  assert.equal(e.ramBaja, true);
  assert.deepEqual(e.fusiones, []);
  assert.equal(e.avance.total.hecha, 4);
  assert.equal(e.avance.total.total, 14);
  assert.equal(e.avance.total.porcentaje, 29);
  assert.deepEqual(e.avance.repos.map((r) => [r.repo, r.porcentaje]), [['erp', 30], ['web', 25]]);
  assert.match(e.texto, /^Latido · carriles: erp busy, web idle · PR abiertos: 1 · fusiones: 0 · RAM libre: 2.5 GB \(baja\) · avance: 29 %/);
});

test('rp286-b: a room without members gets no heartbeat', async () => {
  const { latido, log } = rig();
  await latido.tick();
  assert.deepEqual(log('Empty').leer({ todo: true }), []);
});

test('rp286-c: the next heartbeat waits 30 minutes, read from the log (a new instance, like a restart, does not write again)', async () => {
  const { latido, log, advance, box, dir } = rig();
  await latido.tick();
  advance(29);
  await latido.tick();
  const again = createLatido({ dir, rooms: () => ROOMS, rows: async () => box.rows, prsOf: () => [], freeMem: () => 8 * GB, usage: async () => null, now: () => box.t, offsetMinutes: -180 });
  await again.tick();
  assert.equal(latidos(log().leer({ todo: true })).length, 1);
  advance(1);
  await latido.tick();
  assert.equal(latidos(log().leer({ todo: true })).length, 2);
});

test('rp286-d: merges are the fusion events since the previous heartbeat; new done rows are counted against it', async () => {
  const { latido, log, advance, box } = rig();
  log().evento({ tipo: 'fusion', carril: 'erp', pr: 5, texto: 'old merge' });
  advance(1);
  await latido.tick();
  advance(10);
  log().evento({ tipo: 'fusion', carril: 'erp', pr: 7, texto: 'merged #7' });
  box.rows = [row(A, 'erp', 'idle', 5, 10), row(B, 'web', 'idle', 1, 4)];
  advance(20);
  await latido.tick();
  const [first, second] = latidos(log().leer({ todo: true }));
  assert.equal(first.fusiones.length, 1, 'without a previous heartbeat, the last 24 hours count');
  assert.deepEqual(second.fusiones.map((f) => f.pr), [7]);
  assert.equal(second.fusionesDesde, first.hora);
  assert.equal(second.avance.repos.find((r) => r.repo === 'erp').nuevasHechas, 2);
});

test('rp286-e: the summary is written once an hour and only when something changed', async () => {
  const { latido, log, advance, box } = rig({ usage: { available: true, stale: false, five: { percent: 40, resetAt: Date.parse('2026-12-07T12:00:00Z') }, seven: { percent: 20, resetAt: Date.parse('2026-12-10T12:00:00Z') } } });
  await latido.tick();
  let r = resumenes(log().leer({ todo: true }));
  assert.equal(r.length, 1);
  assert.match(r[0].texto, /^Carriles: erp busy, web idle\. PR abiertos: erp #7 Add login\. Consumo: 5 h 40 %/);
  advance(30);
  await latido.tick();
  advance(30);
  await latido.tick();
  assert.equal(resumenes(log().leer({ todo: true })).length, 1, 'nothing changed: no second summary');
  box.rows = [row(A, 'erp', 'idle', 3, 10), row(B, 'web', 'idle', 1, 4)];
  advance(30);
  await latido.tick();
  r = resumenes(log().leer({ todo: true }));
  assert.equal(r.length, 2);
  assert.match(r[1].texto, /erp idle/);
});

test('rp286-f: unread data stays visible as missing, and a failing source never throws nor writes a half event', async () => {
  const { latido, log } = rig({ prs: { [A]: null, [B]: [] }, freeGB: null });
  await latido.tick();
  const [e] = latidos(log().leer({ todo: true }));
  assert.equal(e.prs.erp, null);
  assert.equal(e.ramLibreGB, null);
  assert.match(e.texto, /PR abiertos: sin datos de erp · fusiones: 0 · RAM libre: sin datos/);

  const broken = rig();
  broken.box.rows = null;
  const bad = createLatido({ dir: broken.dir, rooms: () => ROOMS, rows: async () => { throw new Error('boom'); }, prsOf: () => [], freeMem: () => 8 * GB, usage: async () => null, now: () => broken.box.t });
  await bad.tick();
  assert.deepEqual(broken.log().leer({ todo: true }), []);
});

test('rp286-g: last() gives the last heartbeat and summary of a room, for the screen', async () => {
  const { latido } = rig();
  assert.deepEqual(latido.last('Upen'), { latido: null, resumen: null });
  await latido.tick();
  const got = latido.last('upen');
  assert.equal(got.latido.origen, 'latido');
  assert.equal(got.resumen.tipo, 'resumen');
  assert.throws(() => latido.last('Nope'), (e) => e.status === 404);
});

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const call = (port, p, headers = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: p, method: 'GET', agent: false, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
    let text = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { text += c; });
    res.on('end', () => resolve({ status: res.statusCode, body: text }));
  });
  req.on('error', reject);
  req.end();
});

test('rp286-h: GET /api/room/latido serves the last heartbeat with the token, and refuses without it', async () => {
  const port = await freePort();
  const summaryStore = { snapshot: () => ({ rows: [] }), start() {}, stop() {}, awake: () => true };
  const asked = [];
  const latido = { last: (room) => { asked.push(room); return { latido: { texto: 'Latido · x' }, resumen: null }; }, start() {}, stop() {} };
  const server = createServer(port, { summaryStore, latido });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  try {
    assert.equal(server.latido, latido);
    assert.notEqual((await call(port, '/api/room/latido?room=Upen')).status, 200);
    const token = (/name="?token"? content="([0-9a-f]+)"/.exec((await call(port, '/')).body) || [])[1];
    const r = await call(port, '/api/room/latido?room=Upen', { 'x-token': token });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { latido: { texto: 'Latido · x' }, resumen: null });
    assert.deepEqual(asked, ['Upen']);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
