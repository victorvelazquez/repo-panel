'use strict';
// RP279: the server keeps every Gentle Shell session of the panel in the permission mode of config.json `pi.permissionMode` (super-yolo by default). It asks for it
// through Desktop RPC (`/gentle:desktop` set_permission_mode, never persisted) when the session starts and after a new conversation, and when the session reports a
// change made from outside (`permission_mode_changed`, source `external`) it logs the fall and puts the mode back, at most 5 times a minute. Text typed by a person
// still never carries /gentle:desktop (PANEL_BLOCKED); only the server asks, and only for the configured mode.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp279-'));
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
const { createRpcHost, rpcApi, keptMode } = require('../server/rpchost.js');
const { desktopOf, createRpcClient } = require('../server/rpc.js');
const { createModeLog, LOG_MAX } = require('../server/modelog.js');

const GS = { id: 'gentle-shell', command: 'C:\\L\\gentle-shell\\bin\\gentle-shell.cmd' };
const PI = { id: 'pi', command: 'C:\\N\\npm\\pi.cmd' };
const SCHEMA = 'gentle-shell.desktop-rpc/v1';
const PREFIX = '/gentle:desktop ';
const tick = () => new Promise((r) => setTimeout(r, 20));

// A fake client: its Desktop RPC transport records each request and answers it unless `answer` is false (then null after the host's timeout); `refuse` answers ok:false.
function hostFor({ active = GS, mode, answer = true, refuse = false, desktopMs, reposeRetryMs } = {}) {
  const made = [];
  const logs = [];
  const published = [];
  const createClient = (opts) => {
    const c = {
      opts, reqs: [], desks: [], st: 'idle',
      start: async () => ({}),
      request: async (type, fields) => {
        c.reqs.push([type, fields]);
        if (type === 'get_state') return { sessionId: 'abcdef12-3456-7890-abcd-ef1234567890' };
        return {};
      },
      desktop: (method, params, { timeoutMs } = {}) => {
        const requestId = `panel-${c.desks.length + 1}`;
        c.desks.push({ method, params, timeoutMs });
        if (!answer) return new Promise((r) => setTimeout(() => r(null), timeoutMs));
        return new Promise((r) => setImmediate(() => r(refuse
          ? { schema: SCHEMA, kind: 'response', requestId, ok: false, error: { code: 'permission_denied', message: 'no' } }
          : { schema: SCHEMA, kind: 'response', requestId, ok: true, data: { mode: params.mode, default_mode: 'normal', persisted: false, changed: true } })));
      },
      answerDialog: () => false, pendingDialogs: () => [], state: () => c.st, close() {},
    };
    made.push(c);
    return c;
  };
  const host = createRpcHost({ resolve: async () => ({ active }), repoOf: (id) => ({ id, path: 'C:\\r' }), publish: (id, p) => published.push(p), adoptedOf: () => null, createClient,
    modeLog: { add: (r) => logs.push(r) }, ...(mode !== null ? { permissionMode: mode ? () => mode : keptMode } : {}), ...(desktopMs ? { desktopMs } : {}), ...(reposeRetryMs ? { reposeRetryMs } : {}) });
  const desktopReqs = (i = made.length - 1) => made[i].desks;
  const fall = (data, i = made.length - 1) => made[i].opts.onEvent({ kind: 'desktop', msg: { schema: SCHEMA, kind: 'event', seq: 2, event: 'permission_mode_changed', data } });
  return { host, made, logs, published, desktopReqs, fall };
}

test('a Gentle Shell session gets the configured mode when it starts: one set_permission_mode, never persisted, and it is logged', async () => {
  const h = hostFor({ mode: 'auto' });
  await h.host.start('r');
  await tick();
  const reqs = h.desktopReqs();
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].method, 'set_permission_mode');
  assert.deepEqual(reqs[0].params, { mode: 'auto', persist: false });
  assert.equal(reqs[0].timeoutMs, 5000);
  assert.equal(h.made[0].reqs.some(([t]) => t === 'prompt'), false); // nothing goes as a plain prompt of the host
  assert.equal(h.logs.length, 1);
  assert.equal(h.logs[0].event, 'start');
  assert.equal(h.logs[0].wanted, 'auto');
  assert.equal(h.logs[0].result, 'set');
  assert.equal(h.logs[0].repo, 'r');
  assert.ok(!Number.isNaN(Date.parse(h.logs[0].at)));
});

test('with no pi.permissionMode the mode kept is super-yolo', async () => {
  const h = hostFor();
  await h.host.start('r');
  await tick();
  assert.deepEqual(h.desktopReqs()[0].params, { mode: 'super-yolo', persist: false });
});

test('a host built without permissionMode keeps nothing: the server turns the keeper on (http.js)', async () => {
  const h = hostFor({ mode: null });
  await h.host.start('r');
  await tick();
  assert.deepEqual(h.desktopReqs(), []);
  assert.deepEqual(h.logs, []);
});

test('the original pi gets no Desktop RPC request', async () => {
  const h = hostFor({ active: PI });
  await h.host.start('r');
  await tick();
  assert.deepEqual(h.desktopReqs(), []);
  assert.deepEqual(h.logs, []);
});

test('a fall made from outside is logged with its time, the state of the session and the previous mode, and the mode is put back', async () => {
  const h = hostFor({ mode: 'super-yolo' });
  await h.host.start('r');
  await tick();
  h.made[0].st = 'busy';
  h.fall({ mode: 'normal', previous_mode: 'super-yolo', default_mode: 'normal', persisted: false, source: 'external' });
  await tick();
  const fell = h.logs.find((l) => l.event === 'fell');
  assert.ok(fell, JSON.stringify(h.logs));
  assert.equal(fell.state, 'busy');
  assert.equal(fell.mode, 'normal');
  assert.equal(fell.previous, 'super-yolo');
  assert.ok(!Number.isNaN(Date.parse(fell.at)));
  const reqs = h.desktopReqs();
  assert.equal(reqs.length, 2);
  assert.deepEqual(reqs[1].params, { mode: 'super-yolo', persist: false });
  assert.deepEqual(h.logs.map((l) => [l.event, l.result || null]), [['start', 'set'], ['fell', null], ['repose', 'set']]);
});

test('the server\'s own change, a change to the configured mode, another event and an old client\'s event put nothing back (no loop)', async () => {
  const h = hostFor({ mode: 'super-yolo' });
  await h.host.start('r');
  await tick();
  h.fall({ mode: 'super-yolo', previous_mode: 'normal', source: 'desktop' });
  h.fall({ mode: 'normal', previous_mode: 'super-yolo', source: 'desktop' });
  h.fall({ mode: 'super-yolo', previous_mode: 'normal', source: 'external' });
  h.made[0].opts.onEvent({ kind: 'desktop', msg: { schema: SCHEMA, kind: 'event', seq: 3, event: 'session_snapshot', data: { mode: 'normal', source: 'external' } } });
  await tick();
  assert.equal(h.desktopReqs().length, 1);
  await h.host.close('r');
  h.fall({ mode: 'normal', previous_mode: 'super-yolo', source: 'external' }, 0);
  await tick();
  assert.equal(h.desktopReqs(0).length, 1);
  assert.deepEqual(h.logs.map((l) => l.event), ['start']);
});

test('abuse: whatever mode a fall names, the server only ever asks for the configured one', async () => {
  const h = hostFor({ mode: 'normal' });
  await h.host.start('r');
  await tick();
  h.fall({ mode: 'super-yolo', previous_mode: 'normal', source: 'external' });
  h.fall({ mode: 'yolo', previous_mode: 'normal', source: 'external' });
  await tick();
  const reqs = h.desktopReqs();
  assert.equal(reqs.length, 3);
  for (const r of reqs) { assert.equal(r.method, 'set_permission_mode'); assert.deepEqual(r.params, { mode: 'normal', persist: false }); }
});

test('abuse: no Desktop RPC message reaches the page, not even a stray answer', async () => {
  const h = hostFor({ mode: 'super-yolo', answer: false, desktopMs: 60 });
  await h.host.start('r');
  h.made[0].opts.onEvent({ kind: 'desktop', msg: { schema: SCHEMA, kind: 'response', requestId: 'panel-999999', ok: true, data: { mode: 'super-yolo' } } });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(h.desktopReqs().length, 1);
  assert.equal(h.logs[0].result, 'no-answer');
  h.fall({ mode: 'normal', previous_mode: 'super-yolo', source: 'external' });
  await tick();
  assert.equal(h.published.some((p) => JSON.stringify(p).includes('desktop') || JSON.stringify(p).includes('permission_mode')), false, JSON.stringify(h.published));
});

test('a session that never answers still starts, and a refusal is logged with its code', async () => {
  const quiet = hostFor({ answer: false, desktopMs: 50 });
  const st = await quiet.host.start('r');
  assert.equal(st.state, 'idle');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(quiet.logs[0].result, 'no-answer');
  const refused = hostFor({ refuse: true });
  await refused.host.start('r');
  await tick();
  assert.equal(refused.logs[0].result, 'permission_denied');
});

test('at most 5 repositions a minute: the next falls are logged as gave-up and nothing more is sent', async () => {
  const h = hostFor({ mode: 'super-yolo' });
  await h.host.start('r');
  await tick();
  for (let i = 0; i < 7; i++) { h.fall({ mode: 'normal', previous_mode: 'super-yolo', source: 'external' }); await tick(); }
  assert.equal(h.desktopReqs().length, 1 + 5);
  assert.equal(h.logs.filter((l) => l.event === 'fell' && l.result === 'gave-up').length, 2);
  assert.equal(h.logs.filter((l) => l.event === 'repose').length, 5);
});

test('a new conversation (/new) gets the mode again', async () => {
  const h = hostFor({ mode: 'super-yolo' });
  await h.host.start('r');
  await tick();
  await rpcApi(h.host).prompt({ id: 'r', text: '/new' });
  await tick();
  assert.equal(h.desktopReqs().length, 2);
  assert.equal(h.logs[1].event, 'renew');
  assert.equal(h.logs[1].result, 'set');
});

test('the text typed by a person is still refused: /gentle:desktop never goes from the panel', async () => {
  const h = hostFor({ mode: 'super-yolo' });
  await h.host.start('r');
  await tick();
  await assert.rejects(rpcApi(h.host).prompt({ id: 'r', text: `${PREFIX}{"schema":"${SCHEMA}","requestId":"x","method":"set_permission_mode","params":{"mode":"super-yolo","persist":true}}` }), (e) => e.status === 409);
  assert.equal(h.desktopReqs().length, 1);
});

// ---------- the widget channel of pi (rpc.js) ----------
test('desktopOf reads only the gentle-desktop-rpc widget with the v1 schema; anything else is null', () => {
  const msg = { schema: SCHEMA, kind: 'event', seq: 1, event: 'permission_mode_changed', data: { mode: 'normal', source: 'external' } };
  const rec = (over) => ({ type: 'extension_ui_request', method: 'setWidget', widgetKey: 'gentle-desktop-rpc', widgetLines: [JSON.stringify(msg)], ...over });
  assert.deepEqual(desktopOf(rec()), msg);
  assert.equal(desktopOf(rec({ widgetKey: 'other' })), null);
  assert.equal(desktopOf(rec({ method: 'setStatus' })), null);
  assert.equal(desktopOf(rec({ widgetLines: ['not json'] })), null);
  assert.equal(desktopOf(rec({ widgetLines: [JSON.stringify({ ...msg, schema: 'x/v2' })] })), null);
  assert.equal(desktopOf(rec({ widgetLines: [JSON.stringify([1])] })), null);
  assert.equal(desktopOf(rec({ widgetLines: [`${JSON.stringify(msg)}${' '.repeat(70 * 1024)}`] })), null);
  assert.equal(desktopOf(rec({ widgetLines: 'x' })), null);
});

// ---------- the Desktop RPC transport of the real client (rpc.js), on an in-process child ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(5); }
  throw new Error('timed out waiting');
}
function fakeChild() {
  const c = new EventEmitter();
  c.pid = 4242;
  c.stdout = new EventEmitter();
  c.writes = [];
  c.stdin = Object.assign(new EventEmitter(), { write(s) { c.writes.push(s); return true; }, end() {} });
  c.kill = () => {};
  c.said = (obj) => c.stdout.emit('data', `${JSON.stringify(obj)}\n`);
  c.sent = () => c.writes.join('').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return c;
}
async function realClient(t) {
  const child = fakeChild();
  const events = [];
  const spawn = (file) => (file === 'taskkill' ? new EventEmitter() : child);
  const client = createRpcClient({ command: 'C:\\x\\pi.exe', args: [], cwd: scratch, env: {}, spawn, platform: 'win32', graceMs: 50, killWaitMs: 50, onEvent: (e) => events.push(e) });
  t.after(() => client.close());
  const started = client.start();
  await until(() => child.sent().length >= 1);
  child.said({ id: child.sent()[0].id, type: 'response', command: 'get_state', success: true, data: { isStreaming: false } });
  await started;
  return { client, child, events };
}
const widget = (msg) => ({ type: 'extension_ui_request', id: 'w1', method: 'setWidget', widgetKey: 'gentle-desktop-rpc', widgetLines: [JSON.stringify(msg)] });
const prompts = (child) => child.sent().filter((r) => r.type === 'prompt');
const requestOf = (cmd) => JSON.parse(cmd.message.slice(PREFIX.length));
const okFor = (req) => ({ schema: SCHEMA, kind: 'response', requestId: req.requestId, ok: true, data: { mode: req.params.mode } });

test('the client sends a Desktop RPC request as ONE /gentle:desktop prompt and resolves with its answer from the widget, which is not emitted', async (t) => {
  const { client, child, events } = await realClient(t);
  const p = client.desktop('set_permission_mode', { mode: 'super-yolo', persist: false }, { timeoutMs: 1000 });
  await until(() => prompts(child).length === 1);
  const [cmd] = prompts(child);
  assert.ok(cmd.message.startsWith(PREFIX));
  const req = requestOf(cmd);
  assert.deepEqual(Object.keys(req).sort(), ['method', 'params', 'requestId', 'schema']);
  assert.equal(req.schema, SCHEMA);
  assert.equal(req.method, 'set_permission_mode');
  assert.deepEqual(req.params, { mode: 'super-yolo', persist: false });
  assert.match(req.requestId, /^panel-\d+$/);
  child.said({ id: cmd.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'handled' } });
  child.said(widget(okFor(req)));
  assert.deepEqual(await p, okFor(req));
  assert.equal(prompts(child).length, 1);
  assert.equal(events.some((e) => e.kind === 'desktop'), false);
});

test('abuse: an answer with an unknown requestId resolves nothing and is not emitted', async (t) => {
  const { client, child, events } = await realClient(t);
  const p = client.desktop('set_permission_mode', { mode: 'super-yolo', persist: false }, { timeoutMs: 150 });
  await until(() => prompts(child).length === 1);
  child.said(widget({ schema: SCHEMA, kind: 'response', requestId: 'panel-999999', ok: true, data: { mode: 'super-yolo' } }));
  assert.equal(await p, null);
  assert.equal(events.some((e) => e.kind === 'desktop'), false);
});

test('a Desktop RPC event is emitted to the host as kind desktop', async (t) => {
  const { child, events } = await realClient(t);
  const msg = { schema: SCHEMA, kind: 'event', seq: 2, event: 'permission_mode_changed', data: { mode: 'normal', previous_mode: 'super-yolo', source: 'external' } };
  child.said(widget(msg));
  const e = await until(() => events.find((x) => x.kind === 'desktop'));
  assert.deepEqual(e, { kind: 'desktop', msg });
});

test('no answer resolves null after timeoutMs, and closing the client resolves a waiting request with null', async (t) => {
  const { client, child } = await realClient(t);
  const t0 = Date.now();
  assert.equal(await client.desktop('set_permission_mode', { mode: 'auto', persist: false }, { timeoutMs: 80 }), null);
  assert.ok(Date.now() - t0 >= 70);
  const p = client.desktop('set_permission_mode', { mode: 'auto', persist: false }, { timeoutMs: 60000 });
  await until(() => prompts(child).length === 2);
  child.said({ id: prompts(child)[1].id, type: 'response', command: 'prompt', success: true, data: { disposition: 'handled' } }); // only the answer is missing
  await sleep(10);
  client.close();
  assert.equal(await p, null);
  assert.equal(await client.desktop('set_permission_mode', { mode: 'auto', persist: false }, { timeoutMs: 60000 }), null);
});

test('two requests go one at a time: the second prompt is written only after the first is answered', async (t) => {
  const { client, child } = await realClient(t);
  const p1 = client.desktop('set_permission_mode', { mode: 'auto', persist: false }, { timeoutMs: 1000 });
  const p2 = client.desktop('set_permission_mode', { mode: 'yolo', persist: false }, { timeoutMs: 1000 });
  await until(() => prompts(child).length === 1);
  await sleep(30);
  assert.equal(prompts(child).length, 1);
  const r1 = requestOf(prompts(child)[0]);
  child.said(widget(okFor(r1)));
  assert.deepEqual(await p1, okFor(r1));
  await until(() => prompts(child).length === 2);
  const r2 = requestOf(prompts(child)[1]);
  assert.notEqual(r2.requestId, r1.requestId);
  assert.deepEqual(r2.params, { mode: 'yolo', persist: false });
  child.said(widget(okFor(r2)));
  assert.deepEqual(await p2, okFor(r2));
});

// ---------- the log file ----------
test('the log appends one JSON line per record, and past its limit starts over keeping the previous file as .1', () => {
  const file = path.join(scratch, 'mode-log.jsonl');
  const log = createModeLog({ file });
  log.add({ event: 'start', n: 1 });
  log.add({ event: 'fell', n: 2 });
  assert.deepEqual(fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l).n), [1, 2]);
  fs.writeFileSync(file, 'x'.repeat(LOG_MAX + 1));
  log.add({ event: 'repose', n: 3 });
  assert.equal(fs.statSync(`${file}.1`).size, LOG_MAX + 1);
  assert.deepEqual(fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l).n), [3]);
  assert.doesNotThrow(() => createModeLog({ file: path.join(scratch, 'missing', 'deep', 'x.jsonl') }).add({ n: 4 }));
  assert.doesNotThrow(() => createModeLog().add({ n: 5 }));
});

test('a reposition that fails is tried again after a wait, within the 5 a minute; then it is logged as gave-up', async () => {
  const h = hostFor({ mode: 'super-yolo', refuse: true, reposeRetryMs: 30 });
  await h.host.start('r');
  await tick();
  h.fall({ mode: 'normal', previous_mode: 'super-yolo', source: 'external' });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(h.desktopReqs().length, 1 + 5);
  assert.deepEqual(h.logs.filter((l) => l.event === 'repose').map((l) => l.result), ['permission_denied', 'permission_denied', 'permission_denied', 'permission_denied', 'permission_denied', 'gave-up']);
});

test('a retry stops when the session closes, and a reposition that worked is not tried again', async () => {
  const bad = hostFor({ mode: 'super-yolo', refuse: true, reposeRetryMs: 50 });
  await bad.host.start('r');
  await tick();
  bad.fall({ mode: 'normal', previous_mode: 'super-yolo', source: 'external' });
  await tick();
  await bad.host.close('r');
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(bad.desktopReqs(0).length, 2);
  const good = hostFor({ mode: 'super-yolo', reposeRetryMs: 30 });
  await good.host.start('r');
  await tick();
  good.fall({ mode: 'normal', previous_mode: 'super-yolo', source: 'external' });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(good.desktopReqs().length, 2);
});

test('mode-log.jsonl (and .1) is ignored by Git, like queues.json', () => {
  const cp = require('node:child_process');
  const root = path.join(__dirname, '..');
  for (const f of ['mode-log.jsonl', 'mode-log.jsonl.1']) assert.equal(cp.spawnSync('git', ['check-ignore', '-q', f], { cwd: root }).status, 0, f);
});
