'use strict';
// RP282: a session stopped by the usage limit («You've hit your session limit · resets 4:10pm (America/Asuncion)», a failed turn whose text pi saves) shows in GET /api/attention as
// `session-limit` with `resetsAt`, a failed turn as `turn-failed`, and the saved queue of that repo waits for the reset before it goes to the live session by itself.
// Critical zone (the host's concurrency, pi sessions): the abuse cases come first. The panel never starts a session for it (the person chose «live session only»).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp282-'));
const sessionsBase = path.join(scratch, 'sessions');
const A = path.join(scratch, 'alpha');
for (const d of [sessionsBase, A]) fs.mkdirSync(d);
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');
process.env.REPO_PANEL_SESSIONS_DIR = sessionsBase;
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));

const lib = require('../lib.js');
const { HttpError } = require('../server/errors.js');
const { createServer } = require('../server/http.js');
const { createRpcHost } = require('../server/rpchost.js');
const { createQueueStore } = require('../server/queuestore.js');
const { buildAttention } = require('../server/attention.js');
const S = require('../server/sessions.js');

const IA = lib.repoId(A);
const MIN = 60000;
const LIMIT = "You've hit your session limit · resets 4:10pm (America/Asuncion)";
const ACTIVE = { id: 'x', command: 'pi', args: [] };
const tick = async (n = 10) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let dirs = 0;
const fileIn = () => { const d = path.join(scratch, `q${dirs += 1}`); fs.mkdirSync(d); return path.join(d, 'queues.json'); };
const fixture = (file, followUp) => fs.writeFileSync(file, JSON.stringify({ version: 1, queues: { [IA]: { steering: [], followUp: followUp.map((text) => ({ text, at: Date.now() })) } } }));

// A fake pi: a prompt on a free session starts a run (it records every prompt); `idle()` says the session is free again.
function fakePi() {
  const made = [];
  const createClient = (opts) => {
    const c = {
      reqs: [], st: 'idle',
      start: async () => ({}),
      async request(type, f = {}) {
        if (type === 'get_commands') return {};
        if (type === 'prompt') { c.reqs.push(f.message); c.st = 'busy'; }
        return {};
      },
      idle() { c.st = 'idle'; opts.onEvent({ kind: 'state', state: 'idle' }); },
      state: () => c.st, pendingDialogs: () => [], answerDialog: () => false,
      close: async () => { if (!c.gone) { c.gone = true; setImmediate(() => opts.onExit({ reason: 'closed' })); } }, // once, as pi exits once
    };
    made.push(c);
    return c;
  };
  return { made, createClient };
}
const repoOf = (id) => { if (id !== IA) throw new HttpError(404, 'Unknown repository'); return { id, path: A }; };
const hostOn = (file, pi, limitOf) => createRpcHost({ resolve: async () => ({ active: ACTIVE }), repoOf, publish: () => {}, createClient: pi.createClient, adoptedOf: () => null, queues: createQueueStore({ file }), limitOf, limitSlackMs: 0 });

test('rp282-a (abuse): while the limit holds, a saved queue never reaches pi, not on start, not on a free session, not after queue-confirm; at the reset it goes once', async () => {
  const file = fileIn();
  fixture(file, ['one', 'two']);
  const until = Date.now() + 300;
  const pi = fakePi();
  const host = hostOn(file, pi, () => until);
  await host.start(IA);
  await tick();
  assert.deepEqual(pi.made[0].reqs, []);
  pi.made[0].idle();
  await tick();
  assert.deepEqual(pi.made[0].reqs, []);
  await host.queueConfirm(IA);
  await tick();
  assert.deepEqual(pi.made[0].reqs, []);
  assert.equal(host.attentionOf(IA).queued.length, 2); // still saved, still shown
  await sleep(450);
  await tick();
  assert.deepEqual(pi.made[0].reqs, ['one', 'two']); // in order: the first as a prompt, the rest as a follow-up
  pi.made[0].idle();
  await sleep(50);
  await tick();
  assert.deepEqual(pi.made[0].reqs, ['one', 'two']); // never twice
  await host.closeAll();
});

test('rp282-b (abuse): a session closed by the person while the limit holds sends nothing at the reset; a host shutdown leaves no timer behind', async () => {
  const file = fileIn();
  fixture(file, ['one']);
  const pi = fakePi();
  const host = hostOn(file, pi, () => Date.now() + 150);
  await host.start(IA);
  await host.close(IA);
  await sleep(250);
  await tick();
  assert.deepEqual(pi.made[0].reqs, []);
  fixture(file, ['two']);
  const pi2 = fakePi();
  const h2 = hostOn(file, pi2, () => Date.now() + 150);
  await h2.start(IA);
  await h2.closeAll();
  await sleep(250);
  await tick();
  assert.deepEqual(pi2.made[0].reqs, []);
});

test('rp282-c: with no limit, a reset already past, or a limitOf that throws, the saved queue goes at once as before', async () => {
  for (const limitOf of [() => null, () => Date.now() - MIN, () => { throw new Error('unreadable'); }, undefined]) {
    const file = fileIn();
    fixture(file, ['go']);
    const pi = fakePi();
    const host = hostOn(file, pi, limitOf);
    await host.start(IA);
    await tick();
    assert.deepEqual(pi.made[0].reqs, ['go']);
    await host.closeAll();
  }
});

test('rp282-d: limitResetAt reads «resets h[:mm]am|pm (Zone)» or «resets HH:MM» as the first such instant after the message', () => {
  const at = Date.parse('2026-11-26T13:20:00Z'); // 10:20 in Asunción (UTC-3)
  assert.equal(lib.limitResetAt(LIMIT, at), Date.parse('2026-11-26T19:10:00Z'));
  assert.equal(lib.limitResetAt(LIMIT, Date.parse('2026-11-26T20:00:00Z')), Date.parse('2026-11-27T19:10:00Z')); // past 4:10pm there: the next day
  assert.equal(lib.limitResetAt('resets 3pm (UTC)', at), Date.parse('2026-11-26T15:00:00Z'));
  assert.equal(lib.limitResetAt('resets 12am (UTC)', at), Date.parse('2026-11-27T00:00:00Z'));
  assert.equal(lib.limitResetAt('resets 12pm (UTC)', at), Date.parse('2026-11-27T12:00:00Z'));
  assert.equal(lib.limitResetAt('Limit reached, resets 16:10 (UTC)', at), Date.parse('2026-11-26T16:10:00Z'));
  assert.equal(lib.limitResetAt('resets 4am (America/New_York)', Date.parse('2026-03-08T05:00:00Z')), Date.parse('2026-03-08T08:00:00Z')); // the night clocks go forward: 4am is already EDT
  const local = new Date(2026, 10, 27, 9, 5).getTime(); // no zone, or one nobody knows: local time
  assert.equal(lib.limitResetAt('resets 9:05am', new Date(2026, 10, 26, 22, 0).getTime()), local);
  assert.equal(lib.limitResetAt('resets 9:05am (Mars/Base)', new Date(2026, 10, 26, 22, 0).getTime()), local);
  for (const bad of ['Turn failed', 'resets 25:00', 'resets 13pm', 'resets 4:61pm', 'presets 4pm', '', null, 42]) assert.equal(lib.limitResetAt(bad, at), null, String(bad));
  assert.equal(lib.limitResetAt(LIMIT, NaN), null);
});

const NOW = Date.parse('2026-11-26T13:30:00Z');
const one = (s, last) => buildAttention({ repos: [{ id: IA, name: 'alpha', branch: null }], sessions: { [IA]: s }, prs: {}, last: { [IA]: last }, now: NOW });
const free = { state: 'idle', since: NOW - 10 * MIN, mode: null, ended: null, dialogs: [] };
const deadOne = { state: 'closed', since: null, mode: null, ended: { cause: null, at: NOW - 5 * MIN }, dialogs: [] };

test('rp282-e: a free or dead session whose last message is the limit is session-limit with resetsAt (no waiting, idle-no-order or session-dead); after the reset it is gone', () => {
  const lim = { text: `${LIMIT}\nSiguiente: nada`, stop: 'error', at: NOW - MIN };
  const want = [{ kind: 'session-limit', id: IA, name: 'alpha', resetsAt: '2026-11-26T19:10:00.000Z', since: new Date(NOW - MIN).toISOString() }];
  assert.deepEqual(one(free, lim).items, want);
  assert.deepEqual(one(deadOne, lim).items, want);
  const after = buildAttention({ repos: [{ id: IA, name: 'alpha', branch: null }], sessions: { [IA]: free }, prs: {}, last: { [IA]: lim }, now: Date.parse('2026-11-26T19:11:00Z') });
  assert.deepEqual(after.items.map((i) => i.kind), ['turn-failed']); // the limit is over but nothing ran again: someone must act
});

test('rp282-f: a free session whose last turn failed (not the limit) is turn-failed, with no text of it; a plain text and a dead one keep their old items', () => {
  assert.deepEqual(one(free, { text: 'boom TOKEN raw body', stop: 'error', at: NOW - MIN }).items, [{ kind: 'turn-failed', id: IA, name: 'alpha', since: new Date(NOW - MIN).toISOString() }]);
  assert.deepEqual(one(free, 'Listo.\nSiguiente: corré /flow-commit').items.map((i) => i.kind), ['waiting']);
  assert.deepEqual(one(free, { text: 'Listo.\nSiguiente: x', at: NOW }).items.map((i) => i.kind), ['waiting']);
  assert.deepEqual(one(free, { text: 'It said «resets 4pm (UTC)».\nSiguiente: x', at: NOW }).items.map((i) => i.kind), ['waiting']); // quoted in an answer: not a limit
  assert.deepEqual(one(deadOne, { text: 'boom', stop: 'error', at: NOW - MIN }).items.map((i) => i.kind), ['session-dead']);
  const kinds = buildAttention({ repos: [{ id: 'b', name: 'b', branch: null }, { id: IA, name: 'alpha', branch: null }], sessions: { b: free, [IA]: { ...free, state: 'asking', dialogs: [{ requestId: 'r', method: 'select', title: 't', options: [] }] } }, prs: {}, last: { b: { text: 'x', stop: 'error', at: NOW } }, now: NOW }).items.map((i) => i.kind);
  assert.deepEqual(kinds, ['asking', 'turn-failed']);
});

test('rp282-k: limitOf with a grace keeps the limit until reset + grace (the host waits one minute more); without it, it ends at the reset', () => {
  const { limitOf } = require('../server/attention.js');
  const it = { text: 'resets 3pm (UTC)', stop: 'error', at: Date.parse('2026-11-26T13:00:00Z') };
  const reset = Date.parse('2026-11-26T15:00:00Z');
  assert.equal(limitOf(it, reset + 30000), null);
  assert.deepEqual(limitOf(it, reset + 30000, 60000), { resetsAt: reset, since: it.at });
  assert.equal(limitOf(it, reset + 60000, 60000), null);
});

test('rp282-h: collect reads the last message of a dead session too, so its limit shows', () => {
  const { collect } = require('../server/attention.js');
  const host = { attentionOf: () => deadOne };
  const cfg = { groups: [{ name: 'g', repos: [{ path: A, name: 'alpha' }] }], attentionRepos: [IA] };
  const input = collect({ cfg, host, store: null, lastOf: () => ({ text: LIMIT, stop: 'error', at: NOW - MIN }), repoId: lib.repoId, now: NOW });
  assert.deepEqual(buildAttention(input).items.map((i) => i.kind), ['session-limit']);
});

// Through the server: the adopted session's file holds the limit; attention says so and the real host holds the saved queue.
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const get = (port, p, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p, headers }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, body: d })); }).on('error', reject);
});

test('rp282-g: GET /api/attention reads the limit from the adopted session file, and the server host holds the saved queue until then', async () => {
  const soon = new Date(Date.now() + 2 * 3600000);
  const h12 = soon.getUTCHours() % 12 || 12;
  const text = `You've hit your session limit · resets ${h12}:${String(soon.getUTCMinutes()).padStart(2, '0')}${soon.getUTCHours() < 12 ? 'am' : 'pm'} (UTC)`;
  const ts = Date.now() - MIN;
  const dir = S.sessionsDirFor(A, sessionsBase);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '2026-11-26T10-00-00-000Z_lim1.jsonl'), [
    JSON.stringify({ type: 'session', version: 3, id: 'lim1', timestamp: new Date(ts).toISOString(), cwd: A }),
    JSON.stringify({ type: 'message', timestamp: new Date(ts).toISOString(), message: { role: 'user', content: [{ type: 'text', text: 'go' }], timestamp: ts } }),
    JSON.stringify({ type: 'message', timestamp: new Date(ts).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'error', errorMessage: 'raw', timestamp: ts } }),
  ].join('\n') + '\n');
  fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ groups: [{ name: 'g', repos: [{ path: A }] }], attentionRepos: [IA], sessions: { [IA]: { id: 'lim1', name: 'lim1', adoptedAt: new Date(ts).toISOString() } } }));
  fixture(path.join(scratch, 'queues.json'), ['held']);
  const pi = fakePi();
  const port = await freePort();
  const server = createServer(port, { noSummaryStore: true, sessionsDir: sessionsBase, rpcClient: pi.createClient, rpcResolve: async () => ({ active: ACTIVE }) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  try {
    await server.rpcHost.start(IA);
    await tick();
    assert.deepEqual(pi.made[0].reqs, []);
    const token = /name="?token"? content="([0-9a-f]+)"/.exec((await get(port, '/')).body)[1];
    const r = JSON.parse((await get(port, '/api/attention', { 'x-token': token })).body);
    const lim = r.items.find((i) => i.kind === 'session-limit');
    assert.ok(lim, JSON.stringify(r.items));
    assert.equal(Date.parse(lim.resetsAt), lib.limitResetAt(text, ts));
    assert.ok(r.items.some((i) => i.kind === 'queue-lost'));
  } finally {
    await server.rpcHost.closeAll();
    await new Promise((r) => server.close(r));
  }
});
