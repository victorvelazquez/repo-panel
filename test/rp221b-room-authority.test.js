'use strict';
// RP221b: what a room may order on its own (A9, A17 of odd/tasks/salas.md) and the five-field brief every order carries. A next order goes only
// to a free member (on its base branch, clean tree, no open pull request) and only the person picks its unit; a base order goes only to a member
// with no open pull request; a ship order needs the person's confirmation. An order outside those classes, or without its brief, is refused,
// logged and never reaches piSend. A member whose state cannot be read is refused too. The brief is logged; it never reaches the member.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createRoomOrders } = require('../server/roomorders.js');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp221b-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
let dirs = 0;
const freshDir = () => { const d = path.join(scratch, `state${dirs += 1}`); fs.mkdirSync(d); return d; };
const logLines = (dir) => {
  const f = path.join(dir, 'room-orders.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};

const MEMBER = 'member-id';
const rooms = () => [{ name: 'Upen', repos: [MEMBER] }];
const repoOf = (id) => ({ id, path: `/repos/${id}` });
const BRIEF = Object.freeze({
  objective: 'Take the next row of the roadmap',
  context: 'The person said: "seguí con lo que sigue"',
  readings: 'docs/ROADMAP.md',
  delivery: 'The row done in the working tree',
  limits: 'No commit, no push, no pull request',
});
const FREE = async () => ({ current: 'main', base: 'main', dirty: false });
const NO_PRS = async () => ({ prs: [] });
const ONE_PR = async () => ({ prs: [{ number: 7 }] });

function setup({ tree = FREE, prs = NO_PRS } = {}) {
  const dir = freshDir();
  const calls = [];
  const send = async (repo, key, extra) => { calls.push({ id: repo.id, key, extra }); return { sent: true, confirmed: true }; };
  return { dir, calls, orders: createRoomOrders({ dir, send, rooms, repoOf, tree, prs }) };
}
const refusedWith = (dir) => logLines(dir).map((l) => [l.kind, l.result, l.reason]);

test('a next order to a free member passes with its brief: the brief is logged and never reaches piSend', async () => {
  const { dir, calls, orders } = setup();
  assert.deepEqual(await orders.order({ room: 'Upen', member: MEMBER, kind: 'next', brief: { ...BRIEF } }), { sent: true, confirmed: true });
  assert.deepEqual(calls, [{ id: MEMBER, key: 'flow-next', extra: {} }]);
  const lines = logLines(dir);
  assert.deepEqual(lines.map((l) => l.result), ['sending', 'sent']);
  assert.deepEqual(lines[0].brief, BRIEF);
  assert.equal(lines[0].by, undefined, 'an order of the room alone carries no confirmation of the person');
});

test('abuse: an order without its five-field brief is refused and logged; nothing reaches piSend', async () => {
  const bad = [
    undefined, null, 'objective: x', [],
    { ...BRIEF, limits: undefined },
    { ...BRIEF, context: '   ' },
    { ...BRIEF, readings: ['docs/ROADMAP.md'] },
    { ...BRIEF, delivery: 'x'.repeat(501) },
    { ...BRIEF, command: '/flow-ship' },
  ];
  for (const brief of bad) {
    const { dir, calls, orders } = setup();
    await assert.rejects(orders.order({ room: 'Upen', member: MEMBER, kind: 'next', brief }), { status: 400, message: /brief with objective, context, readings, delivery and limits/ });
    assert.equal(calls.length, 0);
    assert.deepEqual(refusedWith(dir), [['next', 'refused', 'brief']]);
    assert.equal(logLines(dir)[0].brief, undefined, 'a malformed brief is not copied to the log');
  }
});

test('abuse: a next order to a member that is not free is refused and logged', async () => {
  const cases = [
    [async () => ({ current: 'feat/x', base: 'main', dirty: false }), NO_PRS, 'not-free'],
    [async () => ({ current: 'main', base: 'main', dirty: true }), NO_PRS, 'not-free'],
    [FREE, ONE_PR, 'pr-open'],
  ];
  for (const [tree, prs, reason] of cases) {
    const { dir, calls, orders } = setup({ tree, prs });
    await assert.rejects(orders.order({ room: 'Upen', member: MEMBER, kind: 'next', brief: BRIEF }), { status: 409 });
    assert.equal(calls.length, 0);
    assert.deepEqual(refusedWith(dir), [['next', 'refused', reason]]);
  }
});

test('abuse: the room alone cannot pick the unit of a next order; with the person it can', async () => {
  const { dir, calls, orders } = setup();
  await assert.rejects(orders.order({ room: 'Upen', member: MEMBER, kind: 'next', unit: 'RP9', brief: BRIEF }), { status: 403, message: 'Only the person can pick the unit of a next order' });
  assert.equal(calls.length, 0);
  await orders.order({ room: 'Upen', member: MEMBER, kind: 'next', unit: 'RP9', brief: BRIEF, confirmedBy: 'person' });
  assert.deepEqual(calls, [{ id: MEMBER, key: 'flow-next', extra: { unit: 'RP9' } }]);
  assert.deepEqual(logLines(dir).map((l) => [l.result, l.reason, l.by]), [['refused', 'needs-person', undefined], ['sending', undefined, 'person'], ['sent', undefined, 'person']]);
});

test('abuse: a ship order without the person is refused and logged; a confirmation that is not exactly the person does not count', async () => {
  const { dir, calls, orders } = setup({ tree: async () => ({ current: 'main', base: 'main', dirty: true }) });
  for (const confirmedBy of [undefined, true, 'room', 'Person']) {
    await assert.rejects(orders.order({ room: 'Upen', member: MEMBER, kind: 'ship', brief: BRIEF, confirmedBy }), { status: 403, message: "A ship order needs the person's confirmation" });
  }
  assert.equal(calls.length, 0);
  assert.ok(refusedWith(dir).every(([kind, result, reason]) => kind === 'ship' && result === 'refused' && reason === 'needs-person'));
  await orders.order({ room: 'Upen', member: MEMBER, kind: 'ship', brief: BRIEF, confirmedBy: 'person' });
  assert.deepEqual(calls.map((c) => c.key), ['flow-ship']);
});

test('abuse: a base order to a member with an open pull request is refused and logged; with none it passes, off the base branch too', async () => {
  const blocked = setup({ prs: ONE_PR });
  await assert.rejects(blocked.orders.order({ room: 'Upen', member: MEMBER, kind: 'base', brief: BRIEF }), { status: 409, message: 'The member has an open pull request' });
  assert.equal(blocked.calls.length, 0);
  assert.deepEqual(refusedWith(blocked.dir), [['base', 'refused', 'pr-open']]);
  const free = setup({ tree: async () => ({ current: 'feat/x', base: 'main', dirty: false }) });
  await free.orders.order({ room: 'Upen', member: MEMBER, kind: 'base', brief: BRIEF });
  assert.deepEqual(free.calls.map((c) => c.key), ['flow-base']);
});

test('abuse: a member whose state cannot be read is refused and logged (fails closed)', async () => {
  const unknown = [
    { tree: async () => null },
    { tree: async () => { throw new Error('git failed'); } },
    { prs: async () => ({ error: 'gh pr list failed' }) },
    { prs: async () => { throw new Error('gh failed'); } },
    { tree: undefined, prs: undefined },
  ];
  for (const deps of unknown) {
    const dir = freshDir();
    const calls = [];
    const orders = createRoomOrders({ dir, send: async () => { calls.push(1); }, rooms, repoOf, tree: FREE, prs: NO_PRS, ...deps });
    await assert.rejects(orders.order({ room: 'Upen', member: MEMBER, kind: 'base', brief: BRIEF }), { status: 503, message: 'The state of the member could not be read' });
    assert.equal(calls.length, 0);
    assert.deepEqual(refusedWith(dir), [['base', 'refused', 'state-unknown']]);
  }
});

test('a ship order confirmed by the person still needs a readable member', async () => {
  const { dir, calls, orders } = setup({ tree: async () => null });
  await assert.rejects(orders.order({ room: 'Upen', member: MEMBER, kind: 'ship', brief: BRIEF, confirmedBy: 'person' }), { status: 503 });
  assert.equal(calls.length, 0);
  assert.deepEqual(refusedWith(dir), [['ship', 'refused', 'state-unknown']]);
});

// From the independent verification (L98): a brief that is not a plain object of exactly five own text fields, or whose fields cannot be read,
// is refused and logged; a pull request list that carries an error is not an empty one.
test('abuse: a brief with inherited or unreadable fields is refused and logged', async () => {
  const flips = { ...BRIEF };
  let reads = 0;
  Object.defineProperty(flips, 'limits', { enumerable: true, get: () => (reads += 1) > 1 ? {} : 'l' });
  const bad = [
    Object.assign(Object.create({ limits: 'l' }), { objective: 'o', context: 'c', readings: 'r', delivery: 'd', extra: 'X' }),
    Object.assign(Object.create({ extra: 1 }), { ...BRIEF }),
    Object.defineProperty({ ...BRIEF }, 'context', { enumerable: true, get: () => { throw new Error('boom'); } }),
    JSON.parse('{"objective":"o","context":"c","readings":"r","delivery":"d","__proto__":{"limits":"l"}}'),
  ];
  for (const brief of bad) {
    const { dir, calls, orders } = setup();
    await assert.rejects(orders.order({ room: 'Upen', member: MEMBER, kind: 'base', brief }), { status: 400 });
    assert.equal(calls.length, 0);
    assert.deepEqual(refusedWith(dir), [['base', 'refused', 'brief']]);
  }
  // A getter is read once: the value checked is the value logged.
  const { dir, orders } = setup();
  await orders.order({ room: 'Upen', member: MEMBER, kind: 'base', brief: flips });
  assert.equal(logLines(dir)[0].brief.limits, 'l');
  assert.equal(reads, 1);
});

test('abuse: a confirmation that only looks like the person does not count', async () => {
  const { calls, orders } = setup();
  for (const confirmedBy of [new String('person'), ' person', { toString: () => 'person' }]) {
    await assert.rejects(orders.order({ room: 'Upen', member: MEMBER, kind: 'ship', brief: BRIEF, confirmedBy }), { status: 403 });
  }
  await assert.rejects(orders.order(Object.assign(Object.create({ confirmedBy: 'person' }), { room: 'Upen', member: MEMBER, kind: 'ship', brief: BRIEF })), { status: 403 });
  assert.equal(calls.length, 0);
});

test('abuse: a pull request list with an error, or a member state of the wrong shape, fails closed', async () => {
  for (const deps of [
    { prs: async () => ({ error: 'gh pr list failed', prs: [] }) },
    { tree: async () => ({ current: 'main', base: 'main', dirty: 'false' }) },
    { prs: async () => ({ prs: '1' }) },
  ]) {
    const { dir, calls, orders } = setup(deps);
    await assert.rejects(orders.order({ room: 'Upen', member: MEMBER, kind: 'next', brief: BRIEF }), { status: 503 });
    assert.equal(calls.length, 0);
    assert.deepEqual(refusedWith(dir), [['next', 'refused', 'state-unknown']]);
  }
});

test('abuse: a pause set while the member state is being read still stops the order', async () => {
  const { dir, calls, orders } = setup({ tree: async () => { await new Promise((r) => setTimeout(r, 20)); return { current: 'main', base: 'main', dirty: false }; } });
  const p = orders.order({ room: 'Upen', member: MEMBER, kind: 'base', brief: BRIEF });
  orders.setPaused('Upen', true);
  await assert.rejects(p, { status: 409, message: 'Orders of room Upen are paused' });
  assert.equal(calls.length, 0);
  assert.equal(logLines(dir).at(-1).reason, 'paused');
});

test('abuse: with Object.prototype polluted, a brief missing one of its own fields is still refused', async () => {
  const { dir, calls, orders } = setup();
  Object.prototype.limits = 'polluted'; // eslint-disable-line no-extend-native
  try {
    await assert.rejects(orders.order({ room: 'Upen', member: MEMBER, kind: 'base', brief: { objective: 'o', context: 'c', readings: 'r', delivery: 'd', extra: 'X' } }), { status: 400 });
  } finally { delete Object.prototype.limits; }
  assert.equal(calls.length, 0);
  assert.deepEqual(refusedWith(dir), [['base', 'refused', 'brief']]);
});
