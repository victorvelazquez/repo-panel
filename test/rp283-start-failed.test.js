'use strict';
// RP283: a session that never gets past `starting` says why. The error of the process (its category) or the time running out stays on the repo's
// session state and comes out in GET /api/attention with its own kind, until the repo starts again. Critical zone (the host): the abuse cases come first.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp283-'));
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));

const { createRpcHost } = require('../server/rpchost.js');
const { buildAttention } = require('../server/attention.js');

const ID = 'r283';
const tick = () => new Promise((r) => setImmediate(r));
const SECRET = 'sk-ant-api03-' + 'x'.repeat(40);

// A fake client: `start` follows `plan` (ok, an error with pi's text, the time running out, or a start that waits on `release`).
function host(plan) {
  const sent = [];
  let made = 0;
  let release = null;
  const createClient = (opts) => {
    made += 1;
    const n = made;
    const how = typeof plan === 'function' ? plan(n) : plan;
    let gone = false;
    const end = () => { if (!gone) { gone = true; setImmediate(() => opts.onExit({ reason: 'exit' })); } };
    return {
      start: async () => {
        if (how.kind === 'wait') await new Promise((r) => { release = r; });
        if (how.kind === 'timeout') { end(); throw new Error('The session did not start in time'); }
        if (how.kind === 'error') { if (!how.stay) end(); throw new Error(`pi wrote: ${SECRET} <img src=x onerror=alert(1)>`); }
        return {};
      },
      request: async () => ({}),
      pendingDialogs: () => [],
      state: () => 'idle',
      close: async () => end(),
      cause: async () => { if (how.slowCause) await new Promise((r) => { release = r; }); return how.cause || null; },
    };
  };
  const h = createRpcHost({ resolve: async () => ({ active: { id: 'x', command: 'pi', args: [] } }), repoOf: (id) => ({ id, path: scratch }), publish: (id, p) => sent.push([id, p]), createClient, adoptedOf: () => null });
  return { h, sent, made: () => made, release: () => release && release() };
}

const attentionOf = (s) => buildAttention({ repos: [{ id: ID, name: 'alpha', branch: 'main' }], sessions: { [ID]: s }, prs: {}, last: {}, now: Date.now(), stale: false }).items;

test('host ABUSE: a start that fails keeps only its category; the text pi wrote (a key, HTML) never reaches the session state or the attention', async () => {
  const { h } = host({ kind: 'error', cause: 'extension' });
  const t0 = Date.now();
  await assert.rejects(h.start(ID), (e) => e.status === 502);
  const s = h.attentionOf(ID);
  assert.equal(s.state, 'closed');
  assert.equal(s.startFailed.cause, 'extension');
  assert.ok(s.startFailed.at >= t0 && s.startFailed.at <= Date.now());
  assert.deepEqual(Object.keys(s.startFailed).sort(), ['at', 'cause']);
  const items = attentionOf(s);
  assert.deepEqual(items, [{ kind: 'session-start-failed', id: ID, name: 'alpha', cause: 'extension', since: new Date(s.startFailed.at).toISOString() }]);
  const all = JSON.stringify([s, items]);
  assert.ok(!all.includes(SECRET) && !all.includes('onerror') && !all.includes('pi wrote'));
  await h.closeAll();
});

test('host: a start that runs out of time says timeout; an error with no known category says no cause', async () => {
  const a = host({ kind: 'timeout' });
  await assert.rejects(a.h.start(ID), (e) => e.status === 504);
  assert.equal(a.h.attentionOf(ID).startFailed.cause, 'timeout');
  assert.equal(attentionOf(a.h.attentionOf(ID))[0].cause, 'timeout');
  await a.h.closeAll();
  const b = host({ kind: 'error', cause: 'not-a-known-cause' });
  await assert.rejects(b.h.start(ID), (e) => e.status === 502);
  assert.equal(b.h.attentionOf(ID).startFailed.cause, null);
  assert.equal(attentionOf(b.h.attentionOf(ID))[0].kind, 'session-start-failed');
  assert.equal(attentionOf(b.h.attentionOf(ID))[0].cause, null);
  await b.h.closeAll();
});

test('host: the mark stays until the repo starts again; while that start runs and once it is up there is none, and a session that died is not a failed start', async () => {
  const t = host((n) => (n === 1 ? { kind: 'error', cause: 'no-model' } : n === 2 ? { kind: 'wait' } : { kind: 'ok' }));
  await assert.rejects(t.h.start(ID));
  assert.equal(t.h.attentionOf(ID).startFailed.cause, 'no-model');
  await tick();
  assert.equal(t.h.attentionOf(ID).startFailed.cause, 'no-model', 'the exit of the failed pi does not clear it');
  const second = t.h.start(ID);
  await tick();
  assert.equal(t.h.attentionOf(ID).state, 'starting');
  assert.equal(t.h.attentionOf(ID).startFailed, undefined, 'a new start is under way');
  t.release();
  await second;
  const up = t.h.attentionOf(ID);
  assert.equal(up.state, 'idle');
  assert.equal(up.startFailed, undefined);
  assert.deepEqual(attentionOf(up), []);
  await t.h.close(ID);
  await tick();
  assert.equal(t.h.attentionOf(ID).startFailed, undefined, 'closing the good session does not bring back the old failure');
  await t.h.closeAll();
});

test('host: a start the person closes while it runs is not a failed start', async () => {
  const t = host({ kind: 'wait' });
  const p = t.h.start(ID);
  await tick();
  const closing = t.h.close(ID);
  t.release();
  await assert.rejects(p, (e) => e.status === 409);
  await closing;
  await tick();
  assert.equal(t.h.attentionOf(ID).startFailed, undefined);
  assert.deepEqual(attentionOf(t.h.attentionOf(ID)), []);
  await t.h.closeAll();
});

test('host: a failed start closed by the person while its cause is read (pi not gone yet) leaves no mark', async () => {
  const t = host({ kind: 'error', cause: 'extension', slowCause: true, stay: true });
  const p = t.h.start(ID);
  await tick(); await tick();
  const closing = t.h.close(ID);
  await tick();
  t.release();
  await assert.rejects(p);
  await closing;
  await tick();
  assert.equal(t.h.attentionOf(ID).startFailed, undefined);
  await t.h.closeAll();
});

test('host: a new start taken while the failed one reads its cause owns the repo: the old failure never shows, not even after the new session closes', async () => {
  const t = host((n) => (n === 1 ? { kind: 'error', cause: 'extension', slowCause: true } : { kind: 'ok' }));
  const first = t.h.start(ID).catch((e) => e);
  await tick(); await tick();
  await t.h.start(ID);
  t.release();
  assert.equal((await first).status, 502);
  await t.h.close(ID);
  await tick();
  assert.equal(t.h.attentionOf(ID).startFailed, undefined);
  await t.h.closeAll();
});

test('attention: session-start-failed comes right before session-dead, after what waits on the person', () => {
  const items = buildAttention({
    repos: [{ id: 'a', name: 'a', branch: 'main' }, { id: 'b', name: 'b', branch: 'main' }, { id: 'c', name: 'c', branch: 'main' }],
    sessions: {
      a: { state: 'closed', since: null, mode: null, ended: { cause: 'crashed', at: 1 }, dialogs: [] },
      b: { state: 'closed', since: null, mode: null, ended: null, dialogs: [], startFailed: { cause: 'timeout', at: 2 } },
      c: { state: 'asking', since: 3, mode: 'super-yolo', ended: null, dialogs: [{ requestId: 'q', method: 'confirm', title: 'Sure?', options: [] }] },
    },
    prs: {}, last: {}, now: 10, stale: false,
  }).items.map((i) => i.kind);
  assert.deepEqual(items, ['asking', 'session-start-failed', 'session-dead']);
});

// Verification: with the REAL client, onExit runs inside teardown, before start() rejects; the mark must survive that order.
const { EventEmitter } = require('node:events');
const { createRpcClient } = require('../server/rpc.js');
function realHost(mode, extra = {}) {
  const pi = () => {
    const c = new EventEmitter(); c.pid = 1; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {};
    c.stdin = Object.assign(new EventEmitter(), { write: () => true, end() { setImmediate(() => { c.emit('exit', 0, null); c.stderr.emit('end'); c.emit('close', 0, null); }); } });
    if (mode === 'die') setImmediate(() => { c.emit('exit', 1, null); c.stderr.emit('data', Buffer.from(`${SECRET}\nNo models available.\n`)); setImmediate(() => { c.stderr.emit('end'); c.emit('close', 1, null); }); });
    return c;
  };
  const createClient = (opts) => createRpcClient({ ...opts, spawn: (f) => (f === 'taskkill' ? new EventEmitter() : pi()), platform: 'win32', graceMs: 50, killWaitMs: 50, causeWaitMs: 200, ...extra });
  return createRpcHost({ resolve: async () => ({ active: { id: 'x', command: 'C:/L/pi.exe' } }), repoOf: (id) => ({ id, path: scratch }), publish: () => {}, createClient, adoptedOf: () => null });
}

test('host (real client): pi exits during the start -> its category stays, never its text', async () => {
  const h = realHost('die');
  await assert.rejects(h.start(ID), (e) => e.status === 502);
  const s = h.attentionOf(ID);
  assert.equal(s.startFailed && s.startFailed.cause, 'no-model');
  assert.equal(attentionOf(s)[0].kind, 'session-start-failed');
  assert.ok(!JSON.stringify([s, attentionOf(s)]).includes('sk-ant'));
  await h.closeAll();
});

test('host (real client): the start runs out of time -> timeout', async () => {
  const h = realHost('silent', { startTimeoutMs: 50 });
  await assert.rejects(h.start(ID), (e) => e.status === 504);
  assert.equal(h.attentionOf(ID).startFailed && h.attentionOf(ID).startFailed.cause, 'timeout');
  await h.closeAll();
});

test('host (real client): closeAll while starting leaves no mark', async () => {
  const h = realHost('silent', { startTimeoutMs: 2000 });
  const p = h.start(ID).catch((e) => e);
  await new Promise((r) => setTimeout(r, 20));
  await h.closeAll();
  await p;
  assert.equal(h.attentionOf(ID).startFailed, undefined);
});

// Verification: an OLD failed start still reading its cause never marks once a NEWER start of the repo has come and gone.
function syncHost(plan) {
  const rel = {}; let made = 0;
  const createClient = (opts) => {
    const n = ++made; const how = plan(n); let gone = false;
    const end = () => { if (!gone) { gone = true; opts.onExit({ reason: 'exit' }); } }; // like the real client: onExit before start rejects
    return {
      start: async () => { if (how.kind === 'error') { end(); throw new Error(`pi wrote: ${SECRET}`); } return {}; },
      request: async () => ({}), pendingDialogs: () => [], state: () => 'idle', close: async () => end(),
      cause: async () => { if (how.slowCause) await new Promise((r) => { rel[n] = r; }); return how.cause || null; },
    };
  };
  const h = createRpcHost({ resolve: async () => ({ active: { id: 'x', command: 'pi', args: [] } }), repoOf: (id) => ({ id, path: scratch }), publish: () => {}, createClient, adoptedOf: () => null });
  return { h, rel };
}

test('host: a newer start that came up and was closed before the old cause resolved leaves no stale mark', async () => {
  const t = syncHost((n) => (n === 1 ? { kind: 'error', cause: 'extension', slowCause: true } : { kind: 'ok' }));
  const first = t.h.start(ID).catch((e) => e);
  for (let i = 0; i < 5; i++) await tick();
  await t.h.start(ID);
  await t.h.close(ID);
  await tick();
  t.rel[1]();
  assert.equal((await first).status, 502);
  assert.equal(t.h.attentionOf(ID).startFailed, undefined);
  await t.h.closeAll();
});

test('host: a newer failed start keeps its own cause; the old one reading its cause never overwrites it', async () => {
  const t = syncHost((n) => (n === 1 ? { kind: 'error', cause: 'extension', slowCause: true } : { kind: 'error', cause: 'no-model' }));
  const first = t.h.start(ID).catch((e) => e);
  for (let i = 0; i < 5; i++) await tick();
  await assert.rejects(t.h.start(ID));
  t.rel[1]();
  await first;
  assert.equal(t.h.attentionOf(ID).startFailed.cause, 'no-model');
  await t.h.closeAll();
});

// Verification: with no room and no attentionRepos the scope is the repos with a signal; a failed start is one.
test('collect: with no room and no attentionRepos, a repo whose only signal is a failed start is in scope', () => {
  const { collect } = require('../server/attention.js');
  const host = { attentionOf: () => ({ state: 'closed', since: null, mode: null, ended: null, dialogs: [], startFailed: { cause: 'timeout', at: 1 } }), stateOf: () => 'closed' };
  const got = collect({ cfg: { groups: [{ repos: [{ path: 'C:/x/alpha', name: 'alpha' }] }] }, host, store: null, lastOf: () => null, repoId: () => 'alpha', now: 10 });
  assert.deepEqual(buildAttention({ ...got, stale: false }).items.map((i) => i.kind), ['session-start-failed']);
});
