'use strict';
// RP248: an order the room sends to a member with no live session opens that session first, waits until it is idle and only then delivers the
// order. A session already live is used as is (one session per repo, RP99); a live Gentle Shell session of the repo outside the panel is never
// doubled (RP100): the order fails instead. A session that does not start, or is not ready in time, fails the order, and the log says so.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createSessionOpener } = require('../server/roomsession.js');
const { createRoomOrders } = require('../server/roomorders.js');
const { HttpError } = require('../server/errors.js');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp248-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
let dirs = 0;
const freshDir = () => { const d = path.join(scratch, `state${dirs += 1}`); fs.mkdirSync(d); return d; };
const logLines = (dir) => {
  const f = path.join(dir, 'room-orders.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const REPO = { id: 'member', path: '/work/member' };
// A fake rpc host: closed until started; a start reads as starting, comes up busy (commands still loading) and turns idle a little later.
// It never shares a launch, so two starts in flight are two processes: the opener must not ask for a second one.
function fakeHost({ state = 'closed', fail = null, upAfter = 10, idleAfter = 10, never = false, lazy = false } = {}) {
  const h = { state, starts: 0 };
  h.stateOf = (id) => { assert.equal(id, REPO.id); return h.state; };
  h.start = async (id) => {
    assert.equal(id, REPO.id);
    h.starts += 1;
    if (lazy) await pause(1); // a host that reads as closed for a moment after start() was called
    h.state = 'starting';
    await pause(upAfter);
    if (fail) { h.state = 'closed'; throw fail; }
    if (never) return { state: 'starting' };
    h.state = 'busy';
    setTimeout(() => { h.state = 'idle'; }, idleAfter);
    return { state: 'busy' };
  };
  return h;
}
const opener = (host, feed = () => [], extra = {}) => createSessionOpener({ host, feed, waitMs: 500, pollMs: 5, ...extra });

test('a member with no session gets one, and open() returns only once it is idle', async () => {
  const host = fakeHost();
  const r = await opener(host).open(REPO);
  assert.deepEqual(r, { opened: true });
  assert.equal(host.starts, 1);
  assert.equal(host.state, 'idle');
});

test('a live session of the panel is used as is: nothing is started', async () => {
  for (const state of ['idle', 'busy', 'asking']) {
    const host = fakeHost({ state });
    assert.deepEqual(await opener(host).open(REPO), { opened: false });
    assert.equal(host.starts, 0, state);
  }
});

test('a session that is still starting is waited for, never started again', async () => {
  const host = fakeHost({ state: 'starting' });
  setTimeout(() => { host.state = 'idle'; }, 20);
  assert.deepEqual(await opener(host).open(REPO), { opened: false });
  assert.equal(host.starts, 0);
});

test('a live session of the repo outside the panel is never doubled: the open fails and nothing is started', async () => {
  const host = fakeHost();
  await assert.rejects(opener(host, (id) => (id === REPO.id ? [{ sessionId: 'outside-1' }] : [])).open(REPO), { status: 409, message: /outside the panel/ });
  assert.equal(host.starts, 0);
});

test('a feed that cannot be read fails closed: nothing is started', async () => {
  const host = fakeHost();
  await assert.rejects(opener(host, () => { throw new Error('EACCES'); }).open(REPO), { status: 503 });
  await assert.rejects(opener(host, () => null).open(REPO), { status: 503 });
  assert.equal(host.starts, 0);
});

test('a session that cannot be started fails the open with the reason of the host', async () => {
  const host = fakeHost({ fail: new HttpError(502, 'The session could not be started: spawn ENOENT') });
  await assert.rejects(opener(host).open(REPO), { status: 502, message: 'The session could not be started: spawn ENOENT' });
});

test('a session that is not ready within the wait fails the open with 504', async () => {
  const slowStart = fakeHost({ upAfter: 2000 });
  await assert.rejects(opener(slowStart, () => [], { waitMs: 40 }).open(REPO), { status: 504 });
  const neverIdle = fakeHost({ never: true });
  await assert.rejects(opener(neverIdle, () => [], { waitMs: 40 }).open(REPO), { status: 504 });
});

test('a session that closes while it is awaited fails the open', async () => {
  const host = fakeHost({ state: 'starting' });
  setTimeout(() => { host.state = 'closed'; }, 15);
  await assert.rejects(opener(host).open(REPO), { status: 502 });
});

test('abuse: two opens at once for the same member start ONE session, and both wait for it', async () => {
  for (const lazy of [false, true]) {
    const host = fakeHost({ lazy });
    const o = opener(host);
    const [a, b] = await Promise.all([o.open(REPO), o.open(REPO)]);
    assert.equal(host.starts, 1, `lazy: ${lazy}`);
    assert.deepEqual([a.opened, b.opened].sort(), [false, true]);
    assert.equal(host.state, 'idle');
  }
});

// The order engine with a member whose session the opener must start.
const BRIEF = { objective: 'o', context: 'c', readings: 'r', delivery: 'd', limits: 'l' };
function engine({ host, feed = () => [], dir = freshDir(), extra = {} } = {}) {
  const sent = [];
  const orders = createRoomOrders({
    dir,
    rooms: () => [{ name: 'Upen', repos: [REPO.id] }],
    repoOf: () => REPO,
    tree: async () => ({ current: 'main', base: 'main', dirty: false }),
    prs: async () => ({ prs: [] }),
    open: opener(host, feed).open,
    send: async (repo, key) => { sent.push({ key, state: host.state }); return { sent: true, confirmed: true }; },
    ...extra,
  });
  return { orders, sent, dir };
}

test('an order to a member with no session opens it, is delivered once it is idle, and the log notes the opening', async () => {
  const host = fakeHost();
  const { orders, sent, dir } = engine({ host });
  assert.deepEqual(await orders.order({ room: 'Upen', member: REPO.id, kind: 'base', brief: BRIEF }), { sent: true, confirmed: true });
  assert.deepEqual(sent, [{ key: 'flow-base', state: 'idle' }]);
  assert.deepEqual(logLines(dir).map((l) => l.result), ['sending', 'opened', 'sent']);
  assert.deepEqual(orders.state('Upen').lastHour, { [REPO.id]: 1 });
});

test('an order to a member whose session is live opens nothing and logs no opening', async () => {
  const host = fakeHost({ state: 'idle' });
  const { orders, sent, dir } = engine({ host });
  await orders.order({ room: 'Upen', member: REPO.id, kind: 'base', brief: BRIEF });
  assert.equal(host.starts, 0);
  assert.equal(sent.length, 1);
  assert.deepEqual(logLines(dir).map((l) => l.result), ['sending', 'sent']);
});

test('a session that does not open fails the order, logged with its status and reason, and nothing is sent', async () => {
  const host = fakeHost({ fail: new HttpError(504, 'The session did not start in time') });
  const { orders, sent, dir } = engine({ host });
  await assert.rejects(orders.order({ room: 'Upen', member: REPO.id, kind: 'base', brief: BRIEF }), { status: 504 });
  assert.equal(sent.length, 0);
  const failed = logLines(dir).at(-1);
  assert.equal(failed.result, 'failed');
  assert.equal(failed.status, 504);
  assert.equal(failed.reason, 'The session did not start in time');
  const roomLog = fs.readdirSync(path.join(dir, 'bitacora'), { recursive: true }).map((f) => path.join(dir, 'bitacora', f)).filter((f) => fs.statSync(f).isFile());
  assert.match(roomLog.map((f) => fs.readFileSync(f, 'utf8')).join('\n'), /base to member: failed/);
});

test('a live session outside the panel fails the order without starting another one', async () => {
  const host = fakeHost();
  const { orders, sent, dir } = engine({ host, feed: () => [{ sessionId: 'outside-1' }] });
  await assert.rejects(orders.order({ room: 'Upen', member: REPO.id, kind: 'base', brief: BRIEF }), { status: 409 });
  assert.equal(host.starts, 0);
  assert.equal(sent.length, 0);
  assert.equal(logLines(dir).at(-1).result, 'failed');
});

test('a room paused while the session was opening sends nothing', async () => {
  const host = fakeHost({ upAfter: 30 });
  const { orders, sent, dir } = engine({ host });
  const pending = orders.order({ room: 'Upen', member: REPO.id, kind: 'base', brief: BRIEF });
  await pause(5);
  orders.setPaused('Upen', true);
  await assert.rejects(pending, { status: 409, message: /paused/ });
  assert.equal(sent.length, 0);
  assert.equal(logLines(dir).filter((l) => l.kind === 'base').at(-1).result, 'failed');
});

test('abuse: two orders at once to a member with no session open ONE session', async () => {
  const host = fakeHost();
  const { orders, dir } = engine({ host });
  await Promise.allSettled([
    orders.order({ room: 'Upen', member: REPO.id, kind: 'base', brief: BRIEF }),
    orders.order({ room: 'Upen', member: REPO.id, kind: 'base', brief: BRIEF }),
  ]);
  assert.equal(host.starts, 1);
  assert.equal(logLines(dir).filter((l) => l.result === 'opened').length, 1);
});

// The real feed reader turns every read problem into a warning and an empty list: the opener must read that as "cannot tell", never as "no session".
const { feedSessionsFor } = require('../server/roomsession.js');
const { readFeed, FEED_SCHEMA } = require('../server/desktopfeed.js');
function feedRoot() {
  const root = fs.mkdtempSync(path.join(scratch, 'feed-'));
  const repoPath = path.join(root, 'repo');
  fs.mkdirSync(repoPath);
  fs.mkdirSync(path.join(root, 'desktop', 'sessions'), { recursive: true });
  return { root, repoPath, read: () => readFeed({ roots: [root], repos: [{ id: REPO.id, path: repoPath }] }) };
}

test('abuse: a live snapshot that cannot be read (half written) fails the open closed, and nothing is started', async () => {
  const f = feedRoot();
  fs.writeFileSync(path.join(f.root, 'desktop', 'sessions', 'live.json'), `{"schema":"${FEED_SCHEMA}","identity":{"pid":${process.pid},"cwd":`);
  assert.equal(feedSessionsFor(f.read(), REPO.id), null);
  const host = fakeHost();
  await assert.rejects(opener(host, (id) => feedSessionsFor(f.read(), id)).open(REPO), { status: 503 });
  assert.equal(host.starts, 0);
});

test('a feed that is not a folder fails the open closed', async () => {
  const f = feedRoot();
  fs.rmSync(path.join(f.root, 'desktop', 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(f.root, 'desktop', 'sessions'), 'x');
  assert.equal(feedSessionsFor(f.read(), REPO.id), null);
  const host = fakeHost();
  await assert.rejects(opener(host, (id) => feedSessionsFor(f.read(), id)).open(REPO), { status: 503 });
  assert.equal(host.starts, 0);
});

test('a clean, empty feed lets the session open; a result of the wrong shape counts as unreadable', async () => {
  const f = feedRoot();
  const host = fakeHost();
  assert.deepEqual(await opener(host, (id) => feedSessionsFor(f.read(), id)).open(REPO), { opened: true });
  assert.equal(feedSessionsFor(null, REPO.id), null);
  assert.equal(feedSessionsFor({ sessions: {} }, REPO.id), null);
  assert.deepEqual(feedSessionsFor({ sessions: {}, warnings: [] }, REPO.id), []);
  assert.deepEqual(feedSessionsFor({ sessions: { [REPO.id]: [{ sessionId: 'outside-1' }] }, warnings: [] }, REPO.id), [{ sessionId: 'outside-1' }]);
});
