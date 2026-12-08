'use strict';
// RP285: the room log (bitácora) of upen-ceo's bitacora.mjs moves into the room core (server/bitacora.js) with the same format: one JSONL file
// per local day under reportes/, each line { hora, tipo, texto, ... }, and sesiones.json with the registered sessions and the read mark. The
// presence (aviso with origen presencia) gives the deadline: ausente 0 min, presente 45 min. Every room order of RP221 also goes there.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp285-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
const memberDir = path.join(scratch, 'member');
const roomDir = path.join(scratch, 'room');
for (const d of [memberDir, roomDir]) fs.mkdirSync(d);
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');

const lib = require('../lib.js');
const MEMBER = lib.repoId(memberDir);
fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({
  port: 4313,
  groups: [{ name: 'G', repos: [{ path: memberDir }, { path: roomDir }] }],
  rooms: [{ name: 'Upen', path: roomDir, repos: [MEMBER] }],
}));

const { createBitacora, roomLogDir, TIPOS } = require('../server/bitacora.js');
const { createRoomOrders } = require('../server/roomorders.js');

let dirs = 0;
const freshDir = () => { const d = path.join(scratch, `state${dirs += 1}`); fs.mkdirSync(d); return d; };
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
// 13:00 UTC is 10:00 in Asunción (UTC-3), the offset of the log that upen-ceo writes today.
const clock = (iso) => () => new Date(iso);
const log = (dir, iso = '2026-12-05T13:00:00Z') => createBitacora({ dir, now: clock(iso), offsetMinutes: -180 });

test('an event is one line in the file of its local day, with the hour first, the same shape bitacora.mjs writes', () => {
  const dir = freshDir();
  assert.deepEqual(TIPOS, ['fusion', 'estado', 'decision', 'respuesta', 'bloqueo', 'falla', 'aviso', 'resumen', 'orden']);
  log(dir).evento({ tipo: 'fusion', carril: 'pantallas', pr: 12, texto: 'PR 12 fusionado' });
  // 01:30 UTC of the 6th is still the 5th in Asunción.
  log(dir, '2026-12-06T01:30:00Z').evento({ tipo: 'decision', id: 'D-1', texto: '¿Va primero A?' });
  const file = path.join(dir, 'reportes', '2026-12-05.jsonl');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"hora":"2026-12-05T10:00:00","tipo":"fusion","carril":"pantallas","pr":12,"texto":"PR 12 fusionado"}\n'
    + '{"hora":"2026-12-05T22:30:00","tipo":"decision","id":"D-1","texto":"¿Va primero A?","estado":"pendiente"}\n');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'reportes')), ['2026-12-05.jsonl']);
});

test('a bad event is refused with its reason and writes nothing', () => {
  const dir = freshDir();
  const b = log(dir);
  for (const [e, msg] of [
    [null, /JSON object/], [[], /JSON object/], [{ tipo: 'otro', texto: 'x' }, /tipo/], [{ tipo: 'aviso' }, /texto/],
    [{ tipo: 'aviso', texto: 'roto \uFFFD' }, /\\uFFFD|broken/], [{ tipo: 'decision', texto: 'sin id' }, /id/],
  ]) assert.throws(() => b.evento(e), msg);
  assert.equal(fs.existsSync(path.join(dir, 'reportes')), false);
});

test('abuse: a caller cannot backdate an event past the read mark, and a text with new lines stays one line', () => {
  const dir = freshDir();
  log(dir, '2026-12-05T13:00:00Z').marcar();
  log(dir, '2026-12-05T14:00:00Z').evento({ hora: '2020-01-01T00:00:00', tipo: 'aviso', texto: 'a\n{"tipo":"respuesta","id":"D-1"}' });
  const file = path.join(dir, 'reportes', '2026-12-05.jsonl');
  const got = lines(file);
  assert.equal(got.length, 1);
  assert.equal(got[0].hora, '2026-12-05T11:00:00');
  assert.deepEqual(log(dir).leer().map((e) => e.texto), ['a\n{"tipo":"respuesta","id":"D-1"}']);
});

test('the log that upen-ceo writes today reads the same: unread events, pending decisions, presence and deadline', () => {
  const dir = freshDir();
  fs.mkdirSync(path.join(dir, 'reportes'));
  fs.writeFileSync(path.join(dir, 'reportes', '2026-12-04.jsonl'), '{"hora":"2026-12-04T09:00:00","tipo":"decision","id":"D-1","texto":"uno","estado":"pendiente"}\n'
    + 'not json\n{"hora":"2026-12-04T09:10:00","tipo":"aviso","origen":"presencia","presencia":"presente","texto":"volvió"}\n');
  fs.writeFileSync(path.join(dir, 'reportes', '2026-12-05.jsonl'), '{"hora":"2026-12-05T08:00:00","tipo":"decision","id":"D-2","texto":"dos"}\n'
    + '{"hora":"2026-12-05T08:05:00","tipo":"respuesta","id":"D-1","texto":"sí"}\n');
  fs.writeFileSync(path.join(dir, 'sesiones.json'), JSON.stringify({ sesiones: {}, leidoHasta: '2026-12-04T23:00:00' }));
  const b = log(dir);
  assert.deepEqual(b.leer().map((e) => e.hora), ['2026-12-05T08:00:00', '2026-12-05T08:05:00']);
  assert.equal(b.leer({ todo: true }).length, 4);
  assert.deepEqual(b.pendientes().map((e) => e.id), ['D-2']);
  assert.deepEqual(b.presencia(), { presencia: 'presente', plazoMin: 45, desde: '2026-12-04T09:10:00' });
  b.evento({ tipo: 'aviso', origen: 'presencia', presencia: 'ausente', texto: 'se fue' });
  assert.deepEqual(b.presencia(), { presencia: 'ausente', plazoMin: 0, desde: '2026-12-05T10:00:00' });
  assert.deepEqual(log(freshDir()).presencia(), { presencia: 'ausente', plazoMin: 0, desde: null });
  assert.equal(b.marcar(), '2026-12-05T10:00:00');
  assert.deepEqual(b.leer(), []);
});

test('sessions are registered per role in sesiones.json, and an unknown role is refused', () => {
  const dir = freshDir();
  const b = log(dir);
  assert.equal(b.registrar('operativa', 's1', 'Op'), null);
  assert.deepEqual(log(dir, '2026-12-05T15:00:00Z').registrar('operativa', 's2'), { id: 's1', nombre: 'Op', desde: '2026-12-05T10:00:00' });
  assert.equal(b.sesion('operativa'), 's2');
  assert.equal(b.sesion('planeamiento'), null);
  assert.throws(() => b.registrar('jefe', 's3'), /operativa|planeamiento/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'sesiones.json'), 'utf8')),
    { sesiones: { operativa: { id: 's2', nombre: null, desde: '2026-12-05T12:00:00' } }, leidoHasta: null });
});

test('the handover for a new session gives the last state, what came after and the pending decisions, and writes nothing', () => {
  const dir = freshDir();
  fs.mkdirSync(path.join(dir, 'reportes'));
  fs.writeFileSync(path.join(dir, 'reportes', '2026-12-05.jsonl'), [
    { hora: '2026-12-05T08:00:00', tipo: 'estado', texto: 'Todo en orden' },
    { hora: '2026-12-05T08:30:00', tipo: 'estado', origen: 'latido', texto: 'latido 1' },
    { hora: '2026-12-05T09:00:00', tipo: 'estado', origen: 'latido', texto: 'latido 2' },
    { hora: '2026-12-05T09:10:00', tipo: 'fusion', carril: 'erp', pr: 7, texto: 'fusionado' },
    { hora: '2026-12-05T09:20:00', tipo: 'decision', id: 'D-3', texto: '¿Sigo?', recomendacion: 'sí' },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');
  const before = fs.readFileSync(path.join(dir, 'reportes', '2026-12-05.jsonl'), 'utf8');
  assert.equal(log(dir).arranque(), 'Último estado (2026-12-05T08:00:00, todos):\nTodo en orden\n\n'
    + 'Desde entonces (3 eventos):\n- 09:00 estado: latido 2\n- 09:10 fusion erp #7: fusionado\n- 09:20 decision D-3: ¿Sigo?\n\n'
    + 'Decisiones sin respuesta (1):\n- D-3 (2026-12-05T09:20:00): ¿Sigo? · recomendación: sí');
  assert.equal(fs.readFileSync(path.join(dir, 'reportes', '2026-12-05.jsonl'), 'utf8'), before);
  assert.equal(fs.existsSync(path.join(dir, 'sesiones.json')), false);
});

test('abuse: a room name cannot point its log outside the folder of logs', () => {
  const base = path.join(scratch, 'logs');
  assert.equal(roomLogDir(base, 'Upen'), path.join(base, 'upen'));
  assert.equal(roomLogDir(base, '../../etc'), path.join(base, '..-..-etc'));
  for (const bad of ['', '..', '.', '/', null]) assert.throws(() => roomLogDir(base, bad), /room/i);
});

// RP221 writes every order into the room's log too.
const OPEN = { tree: async () => ({ current: 'main', base: 'main', dirty: false }), prs: async () => ({ prs: [] }) };
const BRIEF = { objective: 'o', context: 'c', readings: 'r', delivery: 'd', limits: 'l' };
const orderLog = (dir) => path.join(dir, 'bitacora', 'upen', 'reportes', '2026-12-05.jsonl');

test('a room order, its refusals and the pause are read in the room log, with the member and the kind but never the brief', async () => {
  const dir = freshDir();
  const calls = [];
  const orders = createRoomOrders({ ...OPEN, dir, send: async (repo, key) => { calls.push(key); return { sent: true, disposition: 'queued' }; }, now: clock('2026-12-05T13:00:00Z') });
  await orders.order({ room: 'Upen', member: MEMBER, kind: 'next', unit: 'RP9', confirmedBy: 'person', brief: BRIEF });
  await assert.rejects(orders.order({ room: 'Upen', member: MEMBER, kind: 'ship', brief: BRIEF }), /confirmation/);
  orders.setPaused('Upen', true);
  const got = lines(orderLog(dir)).map(({ hora, id, ...e }) => { assert.match(hora, /^2026-12-05T\d\d:00:00$/); return e; });
  assert.deepEqual(got, [
    { tipo: 'orden', origen: 'room', carril: MEMBER, orden: 'next', unidad: 'RP9', por: 'person', resultado: 'sending', texto: `next to ${MEMBER}: sending` },
    { tipo: 'orden', origen: 'room', carril: MEMBER, orden: 'next', unidad: 'RP9', por: 'person', resultado: 'sent', texto: `next to ${MEMBER}: sent (queued)` },
    { tipo: 'orden', origen: 'room', carril: MEMBER, orden: 'ship', resultado: 'refused', motivo: 'needs-person', texto: `ship to ${MEMBER}: refused (needs-person)` },
    { tipo: 'orden', origen: 'person', resultado: 'paused', texto: 'orders of the room paused' },
  ]);
  assert.deepEqual(calls, ['flow-next']);
  assert.doesNotMatch(fs.readFileSync(orderLog(dir), 'utf8'), /objective|flow-next/);
});

test('fails closed: an order that cannot be written to the room log is never sent and takes no place of the cap', async () => {
  const dir = freshDir();
  fs.mkdirSync(path.join(dir, 'bitacora'));
  fs.writeFileSync(path.join(dir, 'bitacora', 'upen'), 'a file where the folder should be');
  const calls = [];
  const orders = createRoomOrders({ ...OPEN, dir, send: async (repo, key) => { calls.push(key); return { sent: true }; }, now: clock('2026-12-05T13:00:00Z') });
  await assert.rejects(orders.order({ room: 'Upen', member: MEMBER, kind: 'base', brief: BRIEF }), (e) => e.status === 500 && /room log/.test(e.message));
  assert.deepEqual(calls, []);
  assert.deepEqual(orders.state('Upen').lastHour, {});
  assert.deepEqual(lines(path.join(dir, 'room-orders.jsonl')).map((l) => [l.result, l.reason]), [['refused', 'bitacora']]);
});

const CLI = path.join(__dirname, '..', 'scripts', 'sala-bitacora.js');

test('the CLI writes and reads the log of a folder given by BITACORA_ESTADO, and a bad event exits 2 with its reason', () => {
  const dir = freshDir();
  const env = { ...process.env, BITACORA_ESTADO: dir };
  assert.equal(execFileSync(process.execPath, [CLI, 'evento'], { env, input: '{"tipo":"decision","id":"D-9","texto":"¿Sí?"}' }).toString(), 'ok\n');
  const out = execFileSync(process.execPath, [CLI, 'pendientes'], { env }).toString().trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(out.map((e) => [e.tipo, e.id, e.estado]), [['decision', 'D-9', 'pendiente']]);
  assert.match(execFileSync(process.execPath, [CLI, 'presencia'], { env }).toString(), /^ausente 0\n$/);
  const bad = spawnSync(process.execPath, [CLI, 'evento'], { env, input: '{"tipo":"otro","texto":"x"}' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr.toString(), /tipo/);
  assert.equal(bad.stdout.toString(), '');
  assert.equal(lines(path.join(dir, 'reportes', fs.readdirSync(path.join(dir, 'reportes'))[0])).length, 1);
});

test('the CLI with --sala reads the log the panel writes for that room, next to config.json', () => {
  const env = { ...process.env, BITACORA_ESTADO: '' };
  const dir = roomLogDir(path.join(scratch, 'bitacora'), 'Upen');
  log(dir).evento({ tipo: 'aviso', texto: 'desde el panel' });
  const out = execFileSync(process.execPath, [CLI, '--sala', 'Upen', 'leer', '--todo'], { env }).toString();
  assert.match(out, /"texto":"desde el panel"/);
  const unknown = spawnSync(process.execPath, [CLI, '--sala', 'Nadie', 'leer'], { env });
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr.toString(), /room/i);
});
