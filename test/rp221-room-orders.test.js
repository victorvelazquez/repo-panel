'use strict';
// RP221: every order of a room reaches a member's session through one exit (server/roomorders.js), in front of piSend. A paused room sends
// nothing, a member gets at most its cap of orders an hour (RP300), and every order goes to an append-only log that survives a restart: what the room ordered,
// to whom and what happened. The log records the kind of order (next, ship, base), never the command text.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp221-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
const memberDir = path.join(scratch, 'member');
const outsiderDir = path.join(scratch, 'outsider');
const roomDir = path.join(scratch, 'room');
for (const d of [memberDir, outsiderDir, roomDir]) fs.mkdirSync(d);
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');

const lib = require('../lib.js');
const MEMBER = lib.repoId(memberDir);
const OUTSIDER = lib.repoId(outsiderDir);
fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({
  port: 4312,
  groups: [{ name: 'G', repos: [{ path: memberDir }, { path: outsiderDir }, { path: roomDir }] }],
  rooms: [{ name: 'Upen', path: roomDir, repos: [MEMBER] }],
}));

const { createRoomOrders, HOURLY_CAP } = require('../server/roomorders.js');
const { createServer } = require('../server/http.js');

let dirs = 0;
const freshDir = () => { const d = path.join(scratch, `state${dirs += 1}`); fs.mkdirSync(d); return d; };
const logLines = (dir) => {
  const f = path.join(dir, 'room-orders.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
// A fake piSend: records what reached it and answers like pi.
function sender(answer = () => ({ sent: true, confirmed: true })) {
  const calls = [];
  return { calls, send: async (repo, key, extra) => { calls.push({ id: repo.id, key, extra }); return answer(repo, key); } };
}
const at = (iso) => () => new Date(iso);
// RP221b: these tests are about the exit itself, so the member is free and every order is confirmed by the person and carries its brief.
const OPEN = { tree: async () => ({ current: 'main', base: 'main', dirty: false }), prs: async () => ({ prs: [] }) };
const BRIEFED = { confirmedBy: 'person', brief: { objective: 'o', context: 'c', readings: 'r', delivery: 'd', limits: 'l' } };

test('a room order reaches piSend as the fixed command of its kind, and the log says who, what and what happened', async () => {
  const dir = freshDir();
  const s = sender();
  const orders = createRoomOrders({ ...OPEN, dir, send: s.send, now: at('2026-12-05T10:00:00') });
  const r = await orders.order({ ...BRIEFED, room: 'upen', member: MEMBER, kind: 'next', unit: 'RP9' });
  assert.deepEqual(r, { sent: true, confirmed: true });
  assert.deepEqual(s.calls, [{ id: MEMBER, key: 'flow-next', extra: { unit: 'RP9' } }]);
  await orders.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'ship' });
  await orders.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'base' });
  assert.deepEqual(s.calls.slice(1).map((c) => [c.key, c.extra]), [['flow-ship', {}], ['flow-base', {}]]);
  const lines = logLines(dir);
  assert.deepEqual(lines.map((l) => [l.room, l.member, l.kind, l.result]), [
    ['Upen', MEMBER, 'next', 'sending'], ['Upen', MEMBER, 'next', 'sent'],
    ['Upen', MEMBER, 'ship', 'sending'], ['Upen', MEMBER, 'ship', 'sent'],
    ['Upen', MEMBER, 'base', 'sending'], ['Upen', MEMBER, 'base', 'sent'],
  ]);
  assert.ok(lines.every((l) => l.origin === 'room' && l.at === new Date('2026-12-05T10:00:00').toISOString()));
  assert.equal(lines[1].unit, 'RP9');
  assert.ok(!JSON.stringify(lines).includes('/flow-'), 'the log keeps the kind, never the command text');
});

test('a failure of the session is logged with its status and reason and reaches the caller', async () => {
  const dir = freshDir();
  const { HttpError } = require('../server/errors.js');
  const orders = createRoomOrders({ ...OPEN, dir, send: async () => { throw new HttpError(409, 'The session is busy'); } });
  await assert.rejects(orders.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'ship' }), { status: 409, message: 'The session is busy' });
  assert.deepEqual(logLines(dir).map((l) => [l.result, l.status, l.reason]), [['sending', undefined, undefined], ['failed', 409, 'The session is busy']]);
});

test('abuse: a paused room sends nothing, the refusal is logged, and the pause survives a restart', async () => {
  const dir = freshDir();
  const s = sender();
  createRoomOrders({ ...OPEN, dir, send: s.send }).setPaused('upen', true);
  const restarted = createRoomOrders({ ...OPEN, dir, send: s.send });
  await assert.rejects(restarted.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'ship' }), { status: 409, message: 'Orders of room Upen are paused' });
  assert.equal(s.calls.length, 0);
  assert.deepEqual(logLines(dir).map((l) => [l.origin, l.kind, l.result, l.reason]), [['person', undefined, 'paused', undefined], ['room', 'ship', 'refused', 'paused']]);
  assert.equal(restarted.state('Upen').paused, true);
  restarted.setPaused('Upen', false);
  await restarted.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'ship' });
  assert.equal(s.calls.length, 1);
});

test('abuse: a pause file that cannot be read counts as paused', async () => {
  const dir = freshDir();
  fs.writeFileSync(path.join(dir, 'room-orders.json'), '{not json');
  const s = sender();
  await assert.rejects(createRoomOrders({ ...OPEN, dir, send: s.send }).order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'base' }), { status: 409 });
  assert.equal(s.calls.length, 0);
});

// RP221c: pausing or resuming a room over a pause file that cannot be read is refused and writes nothing, so every room stays paused.
test('abuse: pausing or resuming one room over an unreadable pause file is refused and does not resume the others', async () => {
  const dir = freshDir();
  const pauseFile = path.join(dir, 'room-orders.json');
  fs.writeFileSync(pauseFile, '{not json');
  const s = sender();
  const rooms = () => [{ name: 'Upen', repos: [MEMBER] }, { name: 'Other', repos: [OUTSIDER] }];
  const orders = createRoomOrders({ ...OPEN, dir, rooms, repoOf: (id) => ({ id }), send: s.send });
  for (const paused of [true, false]) {
    assert.throws(() => orders.setPaused('Upen', paused), { status: 500, message: 'The pause of room orders cannot be read; fix or remove room-orders.json' });
  }
  assert.equal(fs.readFileSync(pauseFile, 'utf8'), '{not json');
  await assert.rejects(orders.order({ ...BRIEFED, room: 'Other', member: OUTSIDER, kind: 'base' }), { status: 409 });
  await assert.rejects(orders.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'base' }), { status: 409 });
  assert.equal(s.calls.length, 0);
});

test('resuming one room keeps the pause of the others', async () => {
  const s = sender();
  const rooms = () => [{ name: 'Upen', repos: [MEMBER] }, { name: 'Other', repos: [OUTSIDER] }];
  const orders = createRoomOrders({ ...OPEN, dir: freshDir(), rooms, repoOf: (id) => ({ id }), send: s.send });
  orders.setPaused('Other', true);
  orders.setPaused('Upen', true);
  orders.setPaused('Upen', false);
  await assert.rejects(orders.order({ ...BRIEFED, room: 'Other', member: OUTSIDER, kind: 'base' }), { status: 409 });
  await orders.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'base' });
  assert.equal(s.calls.length, 1);
});

test('abuse: past its hourly cap the member gets nothing, a restart does not reset it, and an hour later it gets orders again', async () => {
  const dir = freshDir();
  const s = sender();
  const nine = at('2026-12-05T09:00:00');
  const orders = createRoomOrders({ ...OPEN, dir, send: s.send, now: nine, cap: 2 });
  await orders.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'base' });
  await orders.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'base' });
  const restarted = createRoomOrders({ ...OPEN, dir, send: s.send, now: nine, cap: 2 });
  await assert.rejects(restarted.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'base' }), { status: 429, message: `Member ${MEMBER} of room Upen reached its cap of 2 orders an hour` });
  assert.equal(s.calls.length, 2);
  assert.equal(logLines(dir).at(-1).reason, 'cap');
  assert.deepEqual(restarted.state('Upen').lastHour, { [MEMBER]: 2 });
  const ten = createRoomOrders({ ...OPEN, dir, send: s.send, now: at('2026-12-05T10:00:00'), cap: 2 });
  await ten.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'base' });
  assert.equal(s.calls.length, 3);
});

test('abuse: two orders at the same time cannot both pass the last free place of the cap', async () => {
  const dir = freshDir();
  const s = sender();
  const orders = createRoomOrders({ ...OPEN, dir, send: s.send, cap: 1 });
  const both = await Promise.allSettled([orders.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'base' }), orders.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'base' })]);
  assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(s.calls.length, 1);
});

test('abuse: a failed order still uses a place of the cap', async () => {
  const dir = freshDir();
  const orders = createRoomOrders({ ...OPEN, dir, send: async () => { throw new Error('boom'); }, cap: 1 });
  await assert.rejects(orders.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'base' }), { status: 500 });
  await assert.rejects(orders.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'base' }), { status: 429 });
});

test('abuse: a repo that is not a member of the room is refused and logged; nothing reaches piSend', async () => {
  const dir = freshDir();
  const s = sender();
  const orders = createRoomOrders({ ...OPEN, dir, send: s.send });
  await assert.rejects(orders.order({ ...BRIEFED, room: 'Upen', member: OUTSIDER, kind: 'ship' }), { status: 403, message: 'That repo is not a member of room Upen' });
  assert.equal(s.calls.length, 0);
  assert.deepEqual(logLines(dir).map((l) => [l.member, l.result, l.reason]), [[OUTSIDER, 'refused', 'not-a-member']]);
});

test('an unknown room, a kind outside the closed list or a unit on a kind other than next is refused before anything is logged or sent', async () => {
  const dir = freshDir();
  const s = sender();
  const orders = createRoomOrders({ ...OPEN, dir, send: s.send });
  await assert.rejects(orders.order({ ...BRIEFED, room: 'Nope', member: MEMBER, kind: 'ship' }), { status: 404 });
  for (const kind of ['commit', 'flow-ship', 'merge', '__proto__', undefined]) await assert.rejects(orders.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind }), { status: 400 });
  await assert.rejects(orders.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'ship', unit: 'RP9' }), { status: 400 });
  assert.equal(s.calls.length, 0);
  assert.deepEqual(logLines(dir), []);
});

test('abuse: when the log cannot be written the order is not sent', async () => {
  const dir = freshDir();
  fs.mkdirSync(path.join(dir, 'room-orders.jsonl')); // a folder where the log should be: every append fails
  const s = sender();
  await assert.rejects(createRoomOrders({ ...OPEN, dir, send: s.send }).order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'ship' }), { status: 500 });
  assert.equal(s.calls.length, 0);
});

test('the hourly cap is 20 by default', () => {
  assert.equal(HOURLY_CAP, 20);
  assert.equal(createRoomOrders({ ...OPEN, dir: freshDir(), send: async () => ({}) }).state('Upen').cap, 20);
});

// The HTTP routes: read the pause, cap, last hour's count per member and log of a room, and switch its pause. There is no route that sends a room order.
test('GET /api/room/orders and POST /api/room/pause', async (t) => {
  const dir = freshDir();
  const s = sender();
  const roomOrders = createRoomOrders({ ...OPEN, dir, send: s.send });
  await roomOrders.order({ ...BRIEFED, room: 'Upen', member: MEMBER, kind: 'base' });
  const port = await new Promise((resolve) => { const n = net.createServer().listen(0, '127.0.0.1', () => { const p = n.address().port; n.close(() => resolve(p)); }); });
  const rpcHost = { stateOf: () => 'closed', startedAtOf: () => null, outcomeOf: () => null, closeAll: async () => {}, hosted: () => [] };
  const server = createServer(port, { noSummaryStore: true, rpcHost, roomOrders });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const raw = (method, p, headers, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, text, json: () => JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const token = /name="?token"? content="([0-9a-f]+)"/.exec((await raw('GET', '/', {})).text)[1];
  const call = (method, p, body) => raw(method, p, { 'x-token': token }, body);
  assert.equal((await raw('POST', '/api/room/pause', {}, { room: 'Upen', paused: true })).status, 401);
  let res = await call('GET', '/api/room/orders?room=upen');
  assert.equal(res.status, 200);
  let body = res.json();
  assert.deepEqual([body.room, body.paused, body.cap, body.lastHour], ['Upen', false, 20, { [MEMBER]: 1 }]);
  assert.deepEqual(body.entries.map((e) => e.result), ['sending', 'sent']);
  res = await call('POST', '/api/room/pause', { room: 'Upen', paused: true });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json(), { room: 'Upen', paused: true });
  body = (await call('GET', '/api/room/orders?room=Upen')).json();
  assert.equal(body.paused, true);
  assert.equal((await call('POST', '/api/room/pause', { room: 'Upen', paused: 'yes' })).status, 400);
  assert.equal((await call('POST', '/api/room/pause', { room: 'Nope', paused: true })).status, 404);
  assert.equal((await call('GET', '/api/room/orders?room=Nope')).status, 404);
  assert.equal((await call('POST', '/api/room/order', { room: 'Upen', member: MEMBER, kind: 'base' })).status, 404);
  assert.equal(s.calls.length, 1);
});
