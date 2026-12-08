'use strict';
// RP300: the cap of a room's orders is per member and per hour, no longer per room and per day. A member that got `cap` orders (merges
// included) in the last hour is refused with `cap`, while the other members of the room keep getting theirs. The count is read from
// room-orders.jsonl, so a restart does not reset it. The cap is 20 by default; a room of config.json may set its own with a positive integer
// up to CAP_MAX, and anything else (zero, negative, a fraction, text, a huge number) falls back to the default: a bad value never opens the
// gate. The panel and the CLI (sala.js orden and fusionar) share it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp300-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
const roomDir = path.join(scratch, 'room');
fs.mkdirSync(roomDir);
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');

const { createRoomOrders, HOURLY_CAP, CAP_MAX } = require('../server/roomorders.js');
const { loadConfig, saveConfig } = require('../server/config.js');
const { createSalaOrders } = require('../server/salaorden.js');

let n = 0;
const fresh = () => { const d = path.join(scratch, `state${n += 1}`); fs.mkdirSync(d); return d; };
const logLines = (dir) => {
  const f = path.join(dir, 'room-orders.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const BRIEF = Object.freeze({ objective: 'o', context: 'c', readings: 'r', delivery: 'd', limits: 'l' });
const OPEN = { tree: async () => ({ current: 'main', base: 'main', dirty: false }), prs: async () => ({ prs: [] }) };

// A room Erp with two members; `clock.t` moves the time.
function rig({ cap, roomCap } = {}) {
  const dir = fresh();
  const sent = [];
  const merged = [];
  const clock = { t: new Date('2026-12-08T10:00:00Z').getTime() };
  const room = { name: 'Erp', repos: ['api', 'web'], ...(roomCap !== undefined ? { cap: roomCap } : {}) };
  const make = () => createRoomOrders({
    ...OPEN, dir, now: () => new Date(clock.t), rooms: () => [room], repoOf: (id) => ({ id, path: `/r/${id}` }),
    send: async (repo, key) => { sent.push([repo.id, key]); return { sent: true }; },
    merge: async (repo, number) => { merged.push([repo.id, number]); return { merged: true }; },
    ...(cap !== undefined ? { cap } : {}),
  });
  return { dir, sent, merged, clock, make, orders: make() };
}
const base = (orders, member) => orders.order({ room: 'Erp', member, kind: 'base', brief: { ...BRIEF } });

test('the cap is 20 orders per member and per hour by default: the 21st is refused with cap, the other member keeps getting its orders', async () => {
  assert.equal(HOURLY_CAP, 20);
  const r = rig();
  for (let i = 0; i < 20; i += 1) { r.clock.t += 60 * 1000; await base(r.orders, 'api'); }
  await assert.rejects(base(r.orders, 'api'), { status: 429, message: 'Member api of room Erp reached its cap of 20 orders an hour' });
  assert.deepEqual(logLines(r.dir).at(-1), { ...logLines(r.dir).at(-1), member: 'api', result: 'refused', reason: 'cap' });
  await base(r.orders, 'web');
  assert.deepEqual(r.sent.filter(([id]) => id === 'web'), [['web', 'flow-base']]);
  assert.equal(r.sent.length, 21);
  assert.deepEqual([r.orders.state('Erp').cap, r.orders.state('Erp').lastHour], [20, { api: 20, web: 1 }]);
});

test('abuse: a member in a loop does not spend the cap of another, a restart does not reset it, and an hour later it sends again', async () => {
  const r = rig({ roomCap: 3 });
  for (let i = 0; i < 3; i += 1) await base(r.orders, 'api');
  for (let i = 0; i < 10; i += 1) await assert.rejects(base(r.orders, 'api'), { status: 429 });
  const restarted = r.make();
  await assert.rejects(base(restarted, 'api'), { status: 429 });
  for (let i = 0; i < 3; i += 1) await base(restarted, 'web');
  await assert.rejects(base(restarted, 'web'), { status: 429 });
  assert.equal(r.sent.length, 6, 'refused orders never reach the session');
  r.clock.t += 60 * 60 * 1000 - 1;
  await assert.rejects(base(restarted, 'api'), { status: 429 }, 'still inside the hour');
  r.clock.t += 1;
  await base(restarted, 'api');
  assert.equal(r.sent.length, 7);
});

test('abuse: a cap of config.json that is not a positive integer up to CAP_MAX never opens the gate: the default holds', async () => {
  assert.ok(Number.isInteger(CAP_MAX) && CAP_MAX >= HOURLY_CAP);
  for (const bad of [0, -1, -20, 1.5, '5', '', null, true, NaN, Infinity, 1e9, CAP_MAX + 1, [5], { n: 5 }]) {
    assert.equal(rig({ roomCap: bad }).orders.state('Erp').cap, HOURLY_CAP, `cap ${JSON.stringify(bad)}`);
  }
  const huge = rig({ roomCap: 1e9 });
  for (let i = 0; i < HOURLY_CAP; i += 1) await base(huge.orders, 'api');
  await assert.rejects(base(huge.orders, 'api'), { status: 429 });
  assert.equal(huge.sent.length, HOURLY_CAP);
  assert.equal(rig({ roomCap: 1 }).orders.state('Erp').cap, 1);
  assert.equal(rig({ roomCap: CAP_MAX }).orders.state('Erp').cap, CAP_MAX);
});

test('abuse: a merge counts as an order of its member, and log lines from the future or with a broken time count too (fail closed)', async () => {
  const r = rig({ roomCap: 2 });
  await r.orders.merge({ room: 'Erp', member: 'api', number: 7, brief: { ...BRIEF }, confirmedBy: 'person' });
  await base(r.orders, 'api');
  await assert.rejects(r.orders.merge({ room: 'Erp', member: 'api', number: 8, brief: { ...BRIEF }, confirmedBy: 'person' }), { status: 429 });
  assert.deepEqual(r.merged, [['api', 7]]);
  const w = rig({ roomCap: 2 });
  const line = (at) => `${JSON.stringify({ at, origin: 'room', room: 'Erp', member: 'web', kind: 'base', result: 'sending' })}\n`;
  fs.writeFileSync(path.join(w.dir, 'room-orders.jsonl'), line('2027-01-01T00:00:00Z') + line('not a time'));
  await assert.rejects(base(w.orders, 'web'), { status: 429 });
  assert.equal(w.sent.length, 0);
});

test('config.json keeps the cap of a room as typed, so a save never erases it', () => {
  fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ rooms: [{ name: 'Erp', path: roomDir, repos: [], cap: 5 }, { name: 'Ops', path: roomDir, repos: [], cap: 'x' }] }));
  const cfg = loadConfig();
  assert.deepEqual(cfg.rooms.map((r) => r.cap), [5, 'x']);
  saveConfig(cfg);
  assert.deepEqual(JSON.parse(fs.readFileSync(process.env.REPO_PANEL_CONFIG, 'utf8')).rooms.map((r) => r.cap), [5, 'x']);
});

test('the CLI takes the cap of the config.json room with the name of its sala.json', async () => {
  fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ rooms: [{ name: 'erp', path: roomDir, repos: [], cap: 1 }] }));
  const merged = [];
  const sala = { nombre: 'Erp', dir: roomDir, miembros: [{ nombre: 'api', ruta: path.join(scratch, 'api'), carril: null }, { nombre: 'web', ruta: path.join(scratch, 'web'), carril: null }] };
  const cli = createSalaOrders({ sala, dir: fresh(), roots: [], merge: async (repo, number) => { merged.push([repo.id, number]); return { merged: true }; } });
  await cli.fusionar({ member: 'api', number: 1, brief: { ...BRIEF }, confirmedBy: 'person' });
  await assert.rejects(cli.fusionar({ member: 'api', number: 2, brief: { ...BRIEF }, confirmedBy: 'person' }), { status: 429, message: 'Member api of room Erp reached its cap of 1 orders an hour' });
  await cli.fusionar({ member: 'web', number: 3, brief: { ...BRIEF }, confirmedBy: 'person' });
  assert.deepEqual(merged, [['api', 1], ['web', 3]]);
});

test('abuse: a member named like an Object.prototype key is capped like any other', async () => {
  for (const m of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
    const dir = fresh();
    const sent = [];
    const orders = createRoomOrders({
      ...OPEN, dir, now: () => new Date('2026-12-08T10:00:00Z'), rooms: () => [{ name: 'Erp', repos: [m, 'web'], cap: 2 }],
      repoOf: (id) => ({ id, path: `/r/${id}` }), send: async (repo) => { sent.push(repo.id); return { sent: true }; },
    });
    await base(orders, m);
    await base(orders, m);
    await assert.rejects(base(orders, m), { status: 429 }, `member ${m}`);
    assert.equal(sent.length, 2, `member ${m}`);
    assert.equal(orders.state('Erp').lastHour[m], 2, `member ${m}`);
    assert.equal(JSON.parse(JSON.stringify(orders.state('Erp').lastHour))[m], 2, `member ${m} in the HTTP body`);
  }
});
