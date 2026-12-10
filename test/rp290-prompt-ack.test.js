'use strict';
// RP290: pi answers a prompt only after its preflight (input hooks, templates, the start of the run), which can take longer than a caller waits.
// POST /api/rpc/prompt (host.promptWithin) then answers `sent` after a bounded wait and the rest goes on behind it; nothing is sent twice and a late refusal is told
// with a fixed message. The client is a fake: nothing is spawned.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRpcHost } = require('../server/rpchost.js');
const { RpcError } = require('../server/rpc.js');

const ACTIVE = { id: 'gentle-shell', command: 'C:\\L\\gentle-shell\\bin\\gentle-shell.cmd', agentDir: 'C:\\Users\\u\\.gentle-shell\\agent' };
const repos = { aaa: { id: 'aaa', path: 'C:\\repos\\alpha' }, bbb: { id: 'bbb', path: 'C:\\repos\\beta' }, ccc: { id: 'ccc', path: 'C:\\repos\\gamma' } };
const repoOf = (id) => { if (!repos[id]) { const e = new Error('Unknown repository'); e.status = 404; throw e; } return repos[id]; };

// A client whose prompt answer is held until the test settles it.
function hostWith(over = {}) {
  const made = [];
  const published = [];
  const createClient = () => {
    const c = {
      reqs: [], held: [], st: 'idle',
      start: () => Promise.resolve({}),
      request(type, fields) {
        c.reqs.push([type, fields]);
        if (type !== 'prompt') return Promise.resolve({});
        return new Promise((resolve, reject) => c.held.push({ resolve, reject }));
      },
      pendingDialogs: () => [], state: () => c.st, close() {},
    };
    made.push(c);
    return c;
  };
  const host = createRpcHost({ resolve: async () => ({ active: ACTIVE }), repoOf, publish: (id, p) => published.push([id, p]), createClient, adoptedOf: () => null, ackMs: 40, ...over });
  return { host, made, published };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const prompts = (c) => c.reqs.filter(([t]) => t === 'prompt');

test('a1: three prompts to fresh sessions whose pi has not answered all answer `sent` within the bounded wait', async () => {
  const { host, made } = hostWith();
  for (const id of ['aaa', 'bbb', 'ccc']) await host.start(id);
  const t0 = Date.now();
  const out = await Promise.all(['aaa', 'bbb', 'ccc'].map((id) => host.promptWithin(id, 'do it')));
  assert.ok(Date.now() - t0 < 1000, 'answered without waiting for pi');
  assert.deepEqual(out, [{ disposition: 'sent' }, { disposition: 'sent' }, { disposition: 'sent' }]);
  for (const c of made) assert.deepEqual(prompts(c), [['prompt', { message: 'do it' }]], 'each order went to pi once');
});

test('a2: an answer of pi within the wait is returned as before', async () => {
  const { host, made } = hostWith();
  await host.start('aaa');
  const p = host.promptWithin('aaa', 'x');
  await tick();
  made[0].held[0].resolve({ disposition: 'started' });
  assert.deepEqual(await p, { disposition: 'started' });
});

test('a3: a refusal within the wait is still an HTTP error with a fixed message', async () => {
  const { host, made, published } = hostWith();
  await host.start('aaa');
  const p = host.promptWithin('aaa', 'x');
  await tick();
  made[0].held[0].reject(new Error('C:\\secret raw'));
  await assert.rejects(p, (e) => e.status >= 500 && !/secret/.test(e.message));
  await tick();
  assert.deepEqual(published.filter(([, m]) => m.kind === 'prompt-failed'), [], 'the caller already has it: nothing is published');
});

test('a4: past the wait, a busy refusal still sends the message once as followUp', async () => {
  const { host, made } = hostWith();
  await host.start('aaa');
  assert.deepEqual(await host.promptWithin('aaa', 'x'), { disposition: 'sent' });
  const busy = new RpcError('The agent rejected the command');
  busy.reason = 'Agent is already processing. Specify streamingBehavior';
  made[0].held[0].reject(busy);
  await tick(); await tick();
  assert.deepEqual(prompts(made[0]), [['prompt', { message: 'x' }], ['prompt', { message: 'x', streamingBehavior: 'followUp' }]]);
});

test('a5: past the wait, a refusal is published with its fixed message only and nothing is sent again', async () => {
  const { host, made, published } = hostWith();
  await host.start('aaa');
  await host.promptWithin('aaa', 'x');
  const refused = new RpcError('The agent rejected the command');
  refused.reason = 'C:\\secret raw from pi'; // pi's own text: it never leaves the server
  made[0].held[0].reject(refused);
  await tick(); await tick();
  const told = published.filter(([, p]) => p.kind === 'prompt-failed');
  assert.deepEqual(told, [['aaa', { kind: 'prompt-failed', error: 'The agent rejected the command' }]]);
  assert.ok(!JSON.stringify(published).includes('secret'));
  assert.equal(prompts(made[0]).length, 1);
});

test('a6: what is refused before pi (no session, a bad text) is still refused at once', async () => {
  const { host } = hostWith();
  await assert.rejects(host.promptWithin('aaa', 'x'), (e) => e.status === 409);
  await host.start('aaa');
  await assert.rejects(host.promptWithin('aaa', '   '), (e) => e.status === 400);
});

test('a7: the internal callers still wait for pi: an order on its way keeps the send lock and a second one is refused', async () => {
  const { piSend, sendLock } = require('../server/pi.js');
  const { host, made } = hostWith();
  await host.start('aaa');
  const lock = sendLock();
  const p1 = piSend(repos.aaa, 'flow-commit', host, async () => [], { lock });
  await new Promise((r) => setTimeout(r, 100));
  await assert.rejects(piSend(repos.aaa, 'flow-commit', host, async () => [], { lock }), (e) => e.status === 409);
  assert.equal(prompts(made[0]).length, 1);
  made[0].held[0].resolve({ disposition: 'started' });
  await p1;
});

test('a8: a command behind a saved queue that is still being delivered is refused at once, not answered sent', async () => {
  const saved = { steering: [], followUp: [{ text: 'left from before', at: Date.now() }], confirmed: false };
  const { host, made } = hostWith({ queues: { get: (id) => (id === 'aaa' ? saved : null), put() {} } });
  await host.start('aaa');
  await host.promptWithin('aaa', 'x'); // the saved message goes first and pi has not answered it
  assert.equal(prompts(made[0])[0][1].message, 'left from before');
  await assert.rejects(host.promptWithin('aaa', '/flow-next'), (e) => e.status === 409);
});

test('a9: the route POST /api/rpc/prompt is the one with the bounded wait', async () => {
  const { rpcApi } = require('../server/rpchost.js');
  const { host } = hostWith();
  await host.start('aaa');
  assert.deepEqual(await rpcApi(host).prompt({ id: 'aaa', text: 'x' }), { disposition: 'sent' });
});
