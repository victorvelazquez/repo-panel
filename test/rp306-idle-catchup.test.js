'use strict';
// RP306: a session the panel hosts that goes back to idle (it may have just opened a PR with /flow-pr) makes the Summary store read that repo
// at once, instead of waiting up to 60 s for the next due read of `prs`. The real store and rpc host run with fake readers and a fake pi
// client: no git, no gh, no process. A session that flaps between busy and idle must not multiply the reads (the store's catchUp joins them).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp306-'));
const REPO = path.join(scratch, 'Repo');
fs.mkdirSync(REPO);
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');
fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ groups: [{ name: 'g', repos: [{ path: REPO }] }] }));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));

const lib = require('../lib.js');
const { createServer } = require('../server/http.js');
const { createEventHub } = require('../server/events.js');

const ID = lib.repoId(REPO);
const ACTIVE = { id: 'gentle-shell', command: 'C:\\L\\gentle-shell.cmd', agentDir: 'C:\\a' };
const flush = async () => { for (let i = 0; i < 25; i++) await new Promise((r) => setImmediate(r)); };
const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const call = (port, method, p, { token, body } = {}) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : JSON.stringify(body);
  const headers = { host: `127.0.0.1:${port}`, ...(token ? { 'x-token': token } : {}), ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) };
  const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers }, (res) => {
    let text = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { text += c; });
    res.on('end', () => resolve({ status: res.statusCode, body: text }));
  });
  req.on('error', reject);
  req.end(data);
});

// A server with the real store and host; `prsReads` counts the reads of `prs`, `emit` sends a raw event from the hosted pi of the repo.
async function withSession(fn, { pageAsked = true } = {}) {
  const clients = [];
  const createClient = (opts) => { const c = { opts, start: async () => ({}), close: async () => {}, state: () => 'idle', answerDialog: () => false, pendingDialogs: () => [], request: async () => ({}) }; clients.push(c); return c; };
  const reads = { prs: 0 };
  const fakes = {
    prs: async () => { reads.prs++; return { prs: [] }; },
    local: async () => ({ branch: 'main', files: [] }),
    roadmap: async () => ({ rows: [] }),
    state: async () => null,
    requirements: async () => ({ available: false }),
    fetch: async () => ({ skipped: true }),
    git: async () => ({ code: 0, stdout: '', stderr: '' }),
  };
  const port = await freePort();
  const server = createServer(port, { ...fakes, hub: createEventHub(), rpcResolve: async () => ({ active: ACTIVE }), rpcClient: createClient, sessionsDir: path.join(scratch, 'sessions') });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  try {
    const token = /name="?token"? content="([0-9a-f]+)"/.exec((await call(port, 'GET', '/')).body)[1];
    if (pageAsked) assert.equal((await call(port, 'GET', '/api/board?since=0', { token })).status, 200);
    assert.equal((await call(port, 'POST', '/api/rpc/start', { token, body: { id: ID } })).status, 200);
    await flush();
    reads.prs = 0;
    await fn({ reads, emit: (e) => clients[0].opts.onEvent(e) });
  } finally { server.close(); server.closeAllConnections(); }
}

test('a hosted session that goes back to idle makes the store read the PRs of its repo at once', async () => {
  await withSession(async ({ reads, emit }) => {
    emit({ kind: 'state', state: 'busy' });
    await flush();
    assert.equal(reads.prs, 0, 'a session that starts working changes no PR yet');

    emit({ kind: 'state', state: 'idle' });
    await flush();

    assert.equal(reads.prs, 1);
  });
});

test('a session that flaps between busy and idle does not multiply the reads', async () => {
  await withSession(async ({ reads, emit }) => {
    for (let i = 0; i < 20; i++) { emit({ kind: 'state', state: 'busy' }); emit({ kind: 'state', state: 'idle' }); }
    await flush();

    assert.equal(reads.prs, 1);
  });
});

test('with no page that ever asked, an idle session starts no read', async () => {
  await withSession(async ({ reads, emit }) => {
    emit({ kind: 'state', state: 'idle' });
    await flush();

    assert.equal(reads.prs, 0);
  }, { pageAsked: false });
});
