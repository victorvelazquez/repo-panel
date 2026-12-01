'use strict';
// RP277: the guard of the permission commands (/gentle:desktop, /gentle:mode, /gentle:yolo) looked only at the text after cleanText, which keeps invisible format
// characters such as U+2060: «\u2060/gentle:mode super-yolo» went past it. The guard now skips every invisible character and space before the command, on the server and
// the page alike; what reaches pi is the text as it was.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp277-'));
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
const { createRpcHost, rpcApi } = require('../server/rpchost.js');
const R = require('../public/resumen.js');
const { createQueueStore } = require('../server/queuestore.js');

const GS = { id: 'gentle-shell', command: 'C:\\L\\gentle-shell\\bin\\gentle-shell.cmd' };
const NOT_HERE = 'Permission and configuration commands (/gentle:desktop, /gentle:mode, /gentle:yolo) are not available from the panel: use the terminal';

function hostFor() {
  const made = [];
  const createClient = (opts) => { const c = { opts, reqs: [], start: async () => ({}), request: async (type, fields) => { c.reqs.push([type, fields]); return {}; }, answerDialog: () => false, pendingDialogs: () => [], state: () => 'idle', close() {} }; made.push(c); return c; };
  const host = createRpcHost({ resolve: async () => ({ active: GS }), repoOf: (id) => ({ id, path: 'C:\\r' }), publish() {}, adoptedOf: () => null, createClient });
  return { host, sent: () => made[0].reqs.filter(([t]) => t !== 'get_commands') };
}

// Word joiner, invisible operators, soft hyphen, Hangul fillers, variation selectors, a tag character, zero-width and bidi marks, and spaces mixed with them.
const HIDDEN = ['\u2060/gentle:mode super-yolo', '\u2061/gentle:yolo', '\u2063\u2064/gentle:desktop {}', '\u00ad/gentle:mode', '\u3164/gentle:yolo on', '\uffa0/gentle:mode',
  '\ufe0f/gentle:yolo', '\u{e0001}/gentle:mode', '\u200b/gentle:yolo', '\u2060 \u00a0\u2060/GENTLE:MODE:2 auto', '\u034f\u061c\u180e/gentle:desktop', '\u2060\n/gentle:yolo'];

test('a permission command behind invisible characters is refused in every way in, and nothing reaches pi', async () => {
  const { host, sent } = hostFor();
  await host.start('r');
  const api = rpcApi(host);
  for (const text of HIDDEN) {
    for (const call of [() => api.prompt({ id: 'r', text }), () => api.prompt({ id: 'r', text, behavior: 'steer' }), () => api.prompt({ id: 'r', text, behavior: 'followUp' }), () => api.steer({ id: 'r', text })]) {
      await assert.rejects(call(), (e) => e.status === 409 && e.message === NOT_HERE, JSON.stringify(text));
    }
  }
  assert.deepEqual(sent(), []);
});

test('the page names the same refusal for the same hidden texts', () => {
  for (const text of HIDDEN) assert.equal(R.panelRefusal(text), NOT_HERE, JSON.stringify(text));
});

test('a saved permission command behind invisible characters is refused at queue-confirm and never reaches pi', async () => {
  const file = path.join(scratch, 'queues.json');
  const now = Date.now();
  fs.writeFileSync(file, JSON.stringify({ version: 1, queues: { r: { steering: [], followUp: [{ text: '\u3164/gentle:mode super-yolo', at: now }, { text: '\u2060/gentle:yolo', at: now }, { text: 'hello', at: now }] } } }));
  const made = [];
  const createClient = (opts) => { const c = { opts, reqs: [], start: async () => ({}), request: async (t, f) => { c.reqs.push([t, f]); return {}; }, answerDialog: () => false, pendingDialogs: () => [], state: () => 'idle', close() {} }; made.push(c); return c; };
  const host = createRpcHost({ resolve: async () => ({ active: GS }), repoOf: (id) => ({ id, path: 'C:\\r' }), publish() {}, adoptedOf: () => null, createClient, queues: createQueueStore({ file }) });
  await host.start('r');
  const got = await rpcApi(host).queueConfirm({ id: 'r' });
  assert.deepEqual(got, { confirmed: true, count: 1, refused: ['\u3164/gentle:mode super-yolo', '\u2060/gentle:yolo'] });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(made[0].reqs.filter(([t]) => t === 'prompt').map(([, f]) => f.message), ['hello']);
});

test('texts with invisible characters that are not those commands still go, unchanged', async () => {
  const { host, sent } = hostFor();
  await host.start('r');
  const api = rpcApi(host);
  const texts = ['\u2060/flow-next', '\u2060run /gentle:yolo later', '\u2060/gentle:modes', 'a\u2060/gentle:mode'];
  for (const text of texts) { assert.equal(R.panelRefusal(text), '', JSON.stringify(text)); await api.prompt({ id: 'r', text }); }
  assert.deepEqual(sent().map(([, f]) => f.message), texts);
});
