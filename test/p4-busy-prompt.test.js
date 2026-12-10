'use strict';
// P4: a message sent while the page still thinks the session is free (right after a merge its /flow-base already runs) is queued, not refused.
// Critical zone (the host's concurrency, pi sessions): the abuse cases come first.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-p4-'));
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));

const lib = require('../lib.js');
const { HttpError } = require('../server/errors.js');
const { createRpcHost } = require('../server/rpchost.js');
const { RpcError } = require('../server/rpc.js');
const { createQueueStore } = require('../server/queuestore.js');

const A = path.join(scratch, 'alpha');
fs.mkdirSync(A);
const IA = lib.repoId(A);
fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ groups: [{ name: 'g', repos: [{ path: A }] }] }));
const repoOf = (id) => { if (id !== IA) throw new HttpError(404, 'Unknown repository'); return { id, path: A }; };
const BUSY = "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.";
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');

// A fake pi that works on a run: a prompt without a streamingBehavior is refused like pi refuses it (an RpcError whose reason is pi's text).
// `refuse(f, n)` may refuse the n-th prompt with another reason; `throwIt(n)` may fail it with an error of its own (a timeout has no reason).
function busyPi({ refuse = () => null, throwIt = () => null } = {}) {
  const prompts = [];
  const createClient = () => ({
    start: async () => ({}),
    async request(type, f = {}) {
      if (type !== 'prompt') return {};
      prompts.push({ ...f });
      const own = throwIt(prompts.length);
      if (own) throw own;
      const reason = refuse(f, prompts.length) || (f.streamingBehavior ? null : BUSY);
      if (reason) { const err = new RpcError('The agent rejected the command'); err.reason = reason; throw err; }
      return { disposition: 'queued' };
    },
    state: () => 'busy', pendingDialogs: () => [], answerDialog: () => false, close: async () => {},
  });
  return { prompts, createClient };
}
let files = 0;
async function hostWith(pi) {
  const dir = path.join(scratch, `q${files += 1}`);
  fs.mkdirSync(dir);
  const host = createRpcHost({ resolve: async () => ({ active: { id: 'x', command: 'pi', args: [] } }), repoOf, publish: () => {}, createClient: pi.createClient, adoptedOf: () => null, queues: createQueueStore({ file: path.join(dir, 'queues.json') }) });
  await host.start(IA);
  return host;
}
const refused = (status, message) => (e) => e instanceof HttpError && e.status === status && e.message === message;

test('P4 abuse: a command (/...) refused because pi works is never queued: one try, the same 409', async () => {
  const pi = busyPi();
  const host = await hostWith(pi);
  await assert.rejects(host.prompt(IA, '/flow-base'), refused(409, 'The agent rejected the command'));
  assert.deepEqual(pi.prompts, [{ message: '/flow-base' }]);
});

test('P4 abuse: a refusal for any other reason is not retried as a queued message', async () => {
  const pi = busyPi({ refuse: () => 'Cannot submit a prompt while compaction is in progress' });
  const host = await hostWith(pi);
  await assert.rejects(host.prompt(IA, 'hola'), refused(409, 'The agent rejected the command'));
  assert.equal(pi.prompts.length, 1);
});

test('P4 abuse: the queued retry happens once; refused again, the message fails with the same 409', async () => {
  const pi = busyPi({ refuse: (f, n) => (n === 2 ? BUSY : null) });
  const host = await hostWith(pi);
  await assert.rejects(host.prompt(IA, 'hola'), refused(409, 'The agent rejected the command'));
  assert.deepEqual(pi.prompts.map((f) => f.streamingBehavior || null), [null, 'followUp']);
});

test('P4 abuse: a message the person sent as a correction (steer) is never turned into a queued one', async () => {
  const pi = busyPi({ refuse: () => BUSY });
  const host = await hostWith(pi);
  await assert.rejects(host.prompt(IA, 'hola', { behavior: 'steer' }), refused(409, 'The agent rejected the command'));
  assert.deepEqual(pi.prompts, [{ message: 'hola', streamingBehavior: 'steer' }]);
});

test('P4 abuse: a prompt that got no answer in time is never sent again (pi may have taken it)', async () => {
  const pi = busyPi({ throwIt: () => new RpcError('The agent did not answer in time') });
  const host = await hostWith(pi);
  await assert.rejects(host.prompt(IA, 'hola'), refused(409, 'The agent did not answer in time'));
  assert.equal(pi.prompts.length, 1);
});

test('P4 abuse: the text of pi\'s refusal never reaches the error the page gets', async () => {
  const pi = busyPi({ refuse: () => 'Agent is already processing SECRET' });
  const host = await hostWith(pi);
  const err = await host.prompt(IA, 'hola').catch((e) => e);
  assert.equal(err.status, 409);
  assert.ok(!JSON.stringify({ message: err.message, ...err }).includes('SECRET'));
});

test('P4: a message sent to a session that already works is queued for the end of the run, with its images', async () => {
  const pi = busyPi();
  const host = await hostWith(pi);
  assert.deepEqual(await host.prompt(IA, 'hola', { images: [{ data: PNG, mimeType: 'image/png' }] }), { disposition: 'queued' });
  assert.equal(pi.prompts.length, 2);
  assert.deepEqual(pi.prompts[1], { ...pi.prompts[0], streamingBehavior: 'followUp' });
  assert.equal(pi.prompts[1].message, pi.prompts[0].message);
  assert.deepEqual(pi.prompts[1].images, pi.prompts[0].images);
  assert.equal(pi.prompts[0].images.length, 1);
});
