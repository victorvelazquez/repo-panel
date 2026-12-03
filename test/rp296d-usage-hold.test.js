'use strict';
// RP296d (S14): at 90 % of the 5 h usage window the autopilot does not start a task nor a new delivery; what is under way ends (the CI, the merge,
// /flow-base and the new conversation) and it goes on by itself once the window resets. It is a wait, not a pause: the person sends nothing.
// An unknown usage (no file, a broken one, a reader that throws, a window with no percent) behaves as before.
const test = require('node:test');
const assert = require('node:assert/strict');
const ap = require('../server/autopilot.js');

const ID = 'r1';
const HOUR = 3600000;
const row = (id, o = {}) => ({ id, estado: 'Pendiente', dependsOn: [], notas: '', entrega: `Entrega ${id}`, resultadoVisible: `Visible ${id}`, ficha: '—', ...o });
const prOf = (o = {}) => ({ number: 9, title: 'feat: thing (T1)', head: 'feat/t1', checks: { state: 'success' }, ready: true, ...o });
const at = (percent, resetAt) => ({ available: true, five: { percent, resetAt, expired: false }, seven: null, updatedAt: 1, stale: false });

function world(o = {}) {
  const w = { state: 'idle', outcome: null, rows: [row('T1'), row('T2', { dependsOn: ['T1'] })], prs: [], events: [], notices: [], log: [], clock: 1000, usage: null, ...o };
  w.ap = ap.createAutopilot({
    repos: () => [{ id: ID, path: 'C:\\dev\\a', name: 'a', autopilot: { mode: 'auto-nowait', hold: ['public/'] } }],
    host: { stateOf: () => w.state, outcomeOf: () => w.outcome, renew: async () => { w.events.push('new-session'); return { state: 'idle' }; } },
    send: async (repo, key, opts = {}) => { w.events.push(opts.unit ? `${key} ${opts.unit}` : key); w.state = 'busy'; return { sent: true, confirmed: true }; },
    tree: async () => ({ current: 'main', base: 'main', dirty: false }),
    roadmap: async () => ({ available: true, rows: w.rows, derived: {} }),
    panelState: async () => ({ state: 'ready-to-commit', at: new Date(w.clock).toISOString() }),
    prs: async () => ({ prs: w.prs }),
    prFiles: async () => [],
    merge: async () => { w.events.push('merge'); },
    notify: (id, n) => w.notices.push(n.kind),
    log: (e) => w.log.push(e),
    now: () => w.clock,
    usage: async () => { if (w.usage instanceof Error) throw w.usage; return typeof w.usage === 'function' ? w.usage(w.clock) : w.usage; },
  });
  w.finish = () => { w.clock += 10; w.outcome = { kind: 'done', at: w.clock }; w.state = 'idle'; w.clock += 10; };
  return w;
}

test('rp296d-a: below 90 % a row is taken; at 90 % or more no /flow-next goes out, and nothing pauses', async () => {
  const below = world({ usage: at(89, 5000 + HOUR) });
  await below.ap.tick();
  assert.deepEqual(below.events, ['flow-next T1']);
  for (const p of [90, 100]) {
    const w = world({ usage: at(p, 5000 + HOUR) });
    await w.ap.tick(); await w.ap.tick();
    assert.deepEqual(w.events, [], `${p} %`);
    assert.equal(w.ap.status(ID).paused, null);
    assert.equal(w.ap.status(ID).phase, 'pick');
    assert.deepEqual(w.notices, []);
  }
});

test('rp296d-b: a task whose /flow-next turn ended does not start its delivery at 90 %: /flow-ship waits for the reset', async () => {
  const w = world();
  await w.ap.tick(); w.finish();
  w.usage = at(92, w.clock + HOUR);
  await w.ap.tick(); await w.ap.tick();
  assert.deepEqual(w.events, ['flow-next T1']);
  assert.equal(w.ap.status(ID).phase, 'next');
  assert.equal(w.ap.status(ID).paused, null);
  w.clock += HOUR + 1;
  w.usage = { available: true, five: { percent: null, resetAt: w.clock - 1, expired: true }, seven: null, updatedAt: 1, stale: false };
  await w.ap.tick();
  assert.deepEqual(w.events, ['flow-next T1', 'flow-ship']);
});

test('rp296d-c: what is under way ends at 90 %: the CI, the merge, /flow-base and the new conversation; the next row waits', async () => {
  const w = world();
  await w.ap.tick(); w.finish(); await w.ap.tick(); w.finish();
  w.usage = at(95, w.clock + HOUR);
  w.prs = [prOf()];
  await w.ap.tick(); w.clock += 120000; await w.ap.tick(); w.finish();
  w.rows = [row('T1', { estado: 'Completada' }), row('T2', { dependsOn: ['T1'] })]; w.prs = [];
  await w.ap.tick(); await w.ap.tick(); await w.ap.tick();
  assert.deepEqual(w.events, ['flow-next T1', 'flow-ship', 'merge', 'flow-base', 'new-session']);
  assert.equal(w.ap.status(ID).phase, 'pick');
});

test('rp296d-d: a fix of a red CI is part of the delivery under way and still goes out at 90 %', async () => {
  const w = world();
  await w.ap.tick(); w.finish(); await w.ap.tick(); w.finish();
  w.usage = at(97, w.clock + HOUR);
  w.prs = [prOf({ checks: { state: 'failed' } })];
  await w.ap.tick(); w.clock += 120000; await w.ap.tick(); w.finish(); await w.ap.tick();
  assert.deepEqual(w.events, ['flow-next T1', 'flow-ship', 'fix-pr', 'flow-ship']);
});

test('rp296d-e: it goes on by itself at the reset: once the reset time passes, even if the file still says 90 %; and once the percent drops', async () => {
  const w = world({ usage: at(90, 1000 + HOUR) });
  await w.ap.tick();
  assert.deepEqual(w.events, []);
  w.clock = 1000 + HOUR; // the reset itself: a stale file whose window already reset no longer holds
  await w.ap.tick();
  assert.deepEqual(w.events, ['flow-next T1']);
  const d = world({ usage: at(91, 1000 + HOUR) });
  await d.ap.tick();
  d.usage = at(40, 1000 + 6 * HOUR);
  await d.ap.tick();
  assert.deepEqual(d.events, ['flow-next T1']);
});

test('rp296d-f: an unknown usage behaves as before (no file, broken, a reader that throws, no 5 h window, no percent, bad numbers)', async () => {
  const unknown = [
    { available: false, five: null, seven: null, updatedAt: null, stale: false },
    null,
    undefined,
    new Error('boom'),
    { available: true, five: null, seven: null, updatedAt: 1, stale: false },
    { available: true, five: { percent: null, resetAt: 9e12, expired: false }, seven: null, updatedAt: 1, stale: false },
    { available: true, five: { percent: '95', resetAt: 9e12, expired: false }, seven: null, updatedAt: 1, stale: false },
    { available: true, five: { percent: 95, resetAt: 'x' }, seven: null, updatedAt: 1, stale: false },
    { available: true, seven: { percent: 99, resetAt: 9e12, expired: false }, five: null, updatedAt: 1, stale: false },
  ];
  for (const u of unknown) {
    const w = world({ usage: u });
    await w.ap.tick();
    assert.deepEqual(w.events, ['flow-next T1'], JSON.stringify(u === undefined ? 'undefined' : String(u && u.message) === 'boom' ? 'throws' : u));
  }
});

test('rp296d-g: the wait and the return are logged once each, with the reset time, for the report of RP297', async () => {
  const w = world({ usage: at(93, 1000 + HOUR) });
  await w.ap.tick(); await w.ap.tick(); await w.ap.tick();
  w.clock = 1000 + HOUR + 5;
  await w.ap.tick(); await w.ap.tick();
  const ev = w.log.filter((e) => e.event === 'usage-wait' || e.event === 'usage-resume');
  assert.deepEqual(ev.map((e) => e.event), ['usage-wait', 'usage-resume']);
  assert.equal(ev[0].percent, 93);
  assert.equal(ev[0].resetsAt, new Date(1000 + HOUR).toISOString());
  assert.equal(ev[0].phase, 'pick');
  assert.equal(w.ap.status(ID).usageUntil, null);
});

test('rp296d-h: status says the run waits for the usage window and until when', async () => {
  const w = world({ usage: at(90, 1000 + HOUR) });
  await w.ap.tick();
  assert.equal(w.ap.status(ID).usageUntil, new Date(1000 + HOUR).toISOString());
  assert.equal(w.ap.status('other').usageUntil, null);
});

test('rp296d-i: usageHold is pure: the reset time in ms while the 5 h window is at 90 % or more and not reset yet, else null', () => {
  assert.equal(ap.usageHold(at(90, 2000), 1000), 2000);
  assert.equal(ap.usageHold(at(89, 2000), 1000), null);
  assert.equal(ap.usageHold(at(100, 2000), 2000), null);
  assert.equal(ap.usageHold({ ...at(99, 2000), available: false }, 1000), null);
  assert.equal(ap.usageHold({ available: true, five: { percent: 99, resetAt: 2000, expired: true } }, 1000), null);
  assert.equal(ap.usageHold({ available: true, five: { percent: 99, resetAt: Infinity, expired: false } }, 1000), null);
  assert.equal(ap.usageHold({ available: true, five: { percent: NaN, resetAt: 2000, expired: false } }, 1000), null);
});

test('rp296d-j: overlapping ticks with a slow usage reader send /flow-next once', async () => {
  let rel;
  const gate = new Promise((r) => { rel = r; });
  const w = world({ usage: async () => { await gate; return at(10, 9e12); } });
  const t1 = w.ap.tick(); const t2 = w.ap.tick(); rel(); await t1; await t2;
  w.usage = at(10, 9e12);
  await w.ap.tick();
  assert.deepEqual(w.events, ['flow-next T1']);
});

test('rp296d-k: a failed turn while /flow-ship waits for the usage window still pauses', async () => {
  const w = world();
  await w.ap.tick(); w.finish();
  w.usage = at(95, w.clock + HOUR);
  await w.ap.tick();
  w.clock += 10; w.outcome = { kind: 'failed', at: w.clock }; w.clock += 10;
  await w.ap.tick();
  assert.equal(w.ap.status(ID).paused, 'turn-failed');
  assert.deepEqual(w.events, ['flow-next T1']);
});

test('rp296d-l: many waiting ticks in phase next end in exactly one /flow-ship at the reset', async () => {
  const w = world();
  await w.ap.tick(); w.finish();
  const reset = w.clock + HOUR;
  w.usage = at(95, reset);
  for (let i = 0; i < 5; i++) { w.clock += 5000; await w.ap.tick(); }
  w.clock = reset + 1; await w.ap.tick(); await w.ap.tick();
  assert.deepEqual(w.events, ['flow-next T1', 'flow-ship']);
});

test('rp296d-m: a reset more than 5 h ahead cannot be a 5 h window: it holds nothing', async () => {
  assert.equal(ap.usageHold(at(95, 1000 + 5 * HOUR), 1000), 1000 + 5 * HOUR);
  assert.equal(ap.usageHold(at(95, 1000 + 5 * HOUR + 1), 1000), null);
  const w = world({ usage: at(95, 1000 + 100 * 24 * HOUR) });
  await w.ap.tick();
  assert.deepEqual(w.events, ['flow-next T1']);
});

test('rp296d-n: a run turned off while the usage is read logs no wait', async () => {
  let off = false;
  const w = world();
  const repos = [{ id: ID, path: 'C:\dev\a', name: 'a', autopilot: { mode: 'auto-nowait' } }];
  const a = ap.createAutopilot({
    repos: () => (off ? [] : repos), host: { stateOf: () => 'idle', outcomeOf: () => null, renew: async () => ({}) },
    send: async () => ({ confirmed: true }), tree: async () => ({ current: 'main', base: 'main', dirty: false }),
    roadmap: async () => ({ available: true, rows: [], derived: {} }), panelState: async () => null, prs: async () => ({ prs: [] }),
    prFiles: async () => [], merge: async () => {}, notify: () => {}, log: (e) => w.log.push(e), now: () => 1000,
    usage: async () => { off = true; return at(95, 1000 + HOUR); },
  });
  await a.tick();
  assert.deepEqual(w.log.filter((e) => e.event === 'usage-wait'), []);
});
