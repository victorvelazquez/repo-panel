'use strict';
// RP281: a session that died by itself (for example after «You've hit your session limit») does not keep the repo taken. `POST /api/rpc/start { new: true }` is refused with 409 only while a
// session is live or starting, which is what `GET /api/rpc/states` shows; with only an adopted session that is not live, the new session starts and the adoption moves to it (the old one
// stays in the list). A start that is not new still resumes the adopted id.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp281-'));
const REPO = path.join(scratch, 'Limit Repo');
fs.mkdirSync(REPO);
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));

const lib = require('../lib.js');
const { createRpcHost } = require('../server/rpchost.js');
const { createServer } = require('../server/http.js');
const { loadConfig } = require('../server/config.js');
const { createEventHub } = require('../server/events.js');

const ID = lib.repoId(REPO);
const ACTIVE = { id: 'gentle-shell', command: 'C:\\L\\gentle-shell.exe', agentDir: 'C:\\a' };

// ---------- the host ----------
const REPOS = { aaa: { id: 'aaa', path: 'C:\\repos\\alpha' } };
const repoOf = (id) => { if (!REPOS[id]) { const e = new Error('Unknown repository'); e.status = 404; throw e; } return REPOS[id]; };
function hostWith(over = {}) {
  const made = [];
  const adopted = {};
  const createClient = (opts) => {
    let gone = false;
    const c = { opts, start: over.start || (async () => ({})), request: async () => ({}), answerDialog: () => false, pendingDialogs: () => [], state: () => 'idle',
      die: () => { gone = true; opts.onExit({ reason: 'exit' }); }, // pi ended by itself, as after the session limit
      close: async () => { if (!gone) { gone = true; setImmediate(() => opts.onExit({ reason: 'closed' })); } } };
    made.push(c);
    return c;
  };
  const host = createRpcHost({
    resolve: async () => ({ active: ACTIVE }), repoOf, createClient, publish() {}, suffix: () => 'new001', adoptedOf: (id) => adopted[id] || null,
    adopt: (id, sid) => { if (!adopted[id]) adopted[id] = { id: sid }; }, replaceAdopted: (id, sid) => { adopted[id] = { id: sid }; },
  });
  return { host, made, adopted };
}
const sidOf = (c) => c.opts.args[3];

test('h1: after the session died by itself the state is closed and a new session starts with its own id; the adoption moves to it', async () => {
  const { host, made, adopted } = hostWith();
  await host.start('aaa');
  const old = sidOf(made[0]);
  assert.equal(adopted.aaa.id, old);
  made[0].die();
  assert.equal(host.stateOf('aaa'), 'closed');
  const status = await host.start('aaa', { fresh: true });
  assert.equal(made.length, 2);
  assert.equal(sidOf(made[1]), 'panel-alpha-aaa-new001');
  assert.notEqual(sidOf(made[1]), old);
  assert.equal(status.state, 'idle');
  assert.equal(adopted.aaa.id, 'panel-alpha-aaa-new001');
  assert.equal(host.stateOf('aaa'), 'idle');
});

test('h2: a new session is still 409 while a session is live, and nothing is created or adopted', async () => {
  const { host, made, adopted } = hostWith();
  await host.start('aaa');
  const old = adopted.aaa.id;
  await assert.rejects(host.start('aaa', { fresh: true }), (e) => e.status === 409 && /already has a session/.test(e.message));
  assert.equal(made.length, 1);
  assert.equal(adopted.aaa.id, old);
});

test('h3: a new session is still 409 while another start of the repo is starting, and only one client is created', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { host, made } = hostWith({ start: () => gate });
  const first = host.start('aaa');
  await new Promise((r) => setImmediate(r));
  assert.equal(host.stateOf('aaa'), 'starting');
  await assert.rejects(host.start('aaa', { fresh: true }), (e) => e.status === 409);
  release({});
  await first;
  assert.equal(made.length, 1);
});

test('h4: a new session that fails to start leaves the old adoption as it was', async () => {
  const { host, adopted } = hostWith({ start: async () => { throw new Error('The session did not start in time'); } });
  adopted.aaa = { id: 'mine-1' };
  await assert.rejects(host.start('aaa', { fresh: true }), (e) => e.status === 504);
  assert.deepEqual(adopted.aaa, { id: 'mine-1' });
  assert.equal(host.stateOf('aaa'), 'closed');
});

test('h5: a start that is not new after the death resumes the adopted id, as before', async () => {
  const { host, made, adopted } = hostWith();
  adopted.aaa = { id: 'mine-1' };
  await host.start('aaa');
  made[0].die();
  await host.start('aaa');
  assert.deepEqual(made.map(sidOf), ['mine-1', 'mine-1']);
  assert.deepEqual(adopted.aaa, { id: 'mine-1' });
});

// ---------- the route ----------
const writeConfig = (sessions = {}) => fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ groups: [{ name: 'g', repos: [{ path: REPO }] }], sessions }));
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const call = (port, method, p, { token, body } = {}) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : JSON.stringify(body);
  const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { ...(token ? { 'x-token': token } : {}), ...(data ? { 'content-type': 'application/json' } : {}) } }, (res) => {
    let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => { let json = null; try { json = JSON.parse(d); } catch { /* not json */ } resolve({ status: res.statusCode, body: d, json }); });
  });
  req.on('error', reject);
  req.end(data);
});
async function withServer(fn) {
  const made = [];
  const createClient = (opts) => { const c = { opts, start: async () => ({}), request: async () => ({}), answerDialog: () => false, pendingDialogs: () => [], state: () => 'idle', close() {}, die: () => opts.onExit({ reason: 'exit' }) }; made.push(c); return c; };
  const port = await freePort();
  const server = createServer(port, { noSummaryStore: true, hub: createEventHub(), rpcResolve: async () => ({ active: ACTIVE }), rpcClient: createClient });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  try {
    const token = /name="?token"? content="([0-9a-f]+)"/.exec((await call(port, 'GET', '/')).body)[1];
    return await fn({ post: (p, body) => call(port, 'POST', `/api/rpc/${p}`, { token, body }), api: (method, p, body) => call(port, method, p, { token, body }), made });
  } finally { await new Promise((r) => server.close(r)); }
}
const adoptedId = () => (loadConfig().sessions || {})[ID] && loadConfig().sessions[ID].id;

test('r1: after the session died by itself, states says closed and start { new: true } agrees: 200 with a new id, and the adoption moves to it', async () => {
  writeConfig();
  await withServer(async ({ post, api, made }) => {
    const first = await post('start', { id: ID });
    assert.equal(first.status, 200);
    assert.equal(adoptedId(), first.json.sessionId);
    made[0].die();
    assert.equal((await api('GET', '/api/rpc/states')).json.states[ID], 'closed');
    const res = await post('start', { id: ID, new: true });
    assert.equal(res.status, 200, res.body);
    assert.notEqual(res.json.sessionId, first.json.sessionId);
    assert.equal(adoptedId(), res.json.sessionId);
    assert.equal(made.length, 2);
    assert.equal((await api('GET', '/api/rpc/states')).json.states[ID], 'idle');
  });
});

test('r2: with a live session start { new: true } is still 409 with the same message and changes nothing', async () => {
  writeConfig();
  await withServer(async ({ post }) => {
    const first = await post('start', { id: ID });
    const res = await post('start', { id: ID, new: true });
    assert.equal(res.status, 409);
    assert.equal(res.json.error, 'This repo already has a session: close it first');
    assert.equal(adoptedId(), first.json.sessionId);
  });
});
