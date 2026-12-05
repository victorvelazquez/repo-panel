'use strict';
// RP257a: the server reads the Gentle Shell desktop feed (gentle-shell.desktop-feed/v1) without tokens: one clean summary per live
// session, per configured repo, redacted, never the raw snapshot, and never a session the panel already hosts.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp257a-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
const repoDir = path.join(scratch, 'repo');
fs.mkdirSync(repoDir);
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');
fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ port: 4311, groups: [{ name: 'G', repos: [{ path: repoDir }] }], rooms: [] }));

const lib = require('../lib.js');
const { readFeed, feedRoots, FEED_SCHEMA } = require('../server/desktopfeed.js');
const { createServer } = require('../server/http.js');
const { createRpcHost } = require('../server/rpchost.js');

const REPO = { id: lib.repoId(repoDir), path: repoDir };
const SAMPLES = path.join(__dirname, 'fixtures', 'feed-v1');
const GH = `ghp_${'a'.repeat(36)}`;
let dirs = 0;
const agentDir = () => path.join(scratch, `agent${dirs += 1}`);
const deadPid = () => Number(spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout);
function put(dir, name, data) {
  const d = path.join(dir, 'desktop', 'sessions');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, `${name}.json`), typeof data === 'string' ? data : JSON.stringify(data));
}
// A real v1 sample moved to `cwd` (its `src` folder when the sample works there) and to this live process.
function sample(file, cwd = repoDir, pid = process.pid) {
  const snap = JSON.parse(fs.readFileSync(path.join(SAMPLES, file), 'utf8'));
  const dir = snap.identity.cwd.endsWith('\\src') ? path.join(cwd, 'src') : cwd;
  snap.identity = { ...snap.identity, cwd: dir, realCwd: dir, pid };
  return snap;
}

test('contract: the four v1 samples give one clean summary each, in file order, in the repo that holds their folder', () => {
  const dir = agentDir();
  for (const f of fs.readdirSync(SAMPLES)) put(dir, f.slice(0, -5), sample(f));
  const feed = readFeed({ roots: [dir], repos: [REPO] });
  assert.deepEqual(feed, {
    sessions: { [REPO.id]: [
      { id: 'muestra-esperando', mode: 'rpc', state: 'waiting', label: 'Waiting on 2 agents', question: null, context: 30, cost: 0.75 },
      { id: 'muestra-libre', mode: 'tui', state: 'idle', label: 'Idle', question: null, context: 12, cost: 0.31 },
      { id: 'muestra-pregunta', mode: 'tui', state: 'needs-you', label: 'Idle', question: { id: 'call-muestra-1', kind: 'choice', text: '¿Arranco la tarea?', options: ['Empezar', 'Cancelar'], terminalOnly: false }, context: 55, cost: 2.4 },
      { id: 'muestra-trabajando', mode: 'tui', state: 'working', label: 'Running bash', question: null, context: 48, cost: 1.9 },
    ] },
    warnings: [],
  });
  assert.equal(FEED_SCHEMA, 'gentle-shell.desktop-feed/v1');
});

test('abuse: secrets in any text are masked, a hidden bidi or zero-width cannot rebuild one, and no raw field of the snapshot gets out', () => {
  const dir = agentDir();
  const snap = sample('pregunta.json');
  snap.identity.sessionFile = path.join(dir, 'sessions', 'secret-path.jsonl');
  snap.env = { GITHUB_TOKEN: 'raw-env-value' };
  snap.activity.label = `Running TOKEN=${GH}`;
  snap.pendingQuestion.question = `¿Uso gh\u202ep_${'b'.repeat(36)}?\nAUTH=hunter2hunter2`;
  snap.pendingQuestion.options = [{ label: `gh\u200bp_${'c'.repeat(36)}`, description: 'raw-description' }, { label: 'No' }];
  put(dir, 's1', snap);
  const feed = readFeed({ roots: [dir], repos: [REPO] });
  const out = JSON.stringify(feed);
  for (const raw of [GH, 'b'.repeat(36), 'c'.repeat(36), 'hunter2hunter2', 'raw-env-value', 'raw-description', 'secret-path', 'agentDir', 'gentle-shell', '\u202e', '\u200b', 'tokens']) {
    assert.ok(!out.includes(raw), `${JSON.stringify(raw)} must not get out`);
  }
  const [s] = feed.sessions[REPO.id];
  assert.deepEqual(Object.keys(s), ['id', 'mode', 'state', 'label', 'question', 'context', 'cost']);
  assert.deepEqual(Object.keys(s.question), ['id', 'kind', 'text', 'options', 'terminalOnly']);
  assert.match(s.label, /\[redacted\]/);
  assert.match(s.question.text, /\[redacted\]/);
  assert.equal(s.question.options[0], '[redacted]');
});

test('abuse: an object where a string is expected never throws; the session still shows, with that text empty', () => {
  for (const bad of [{ activity: { state: 'idle', label: { toString: 1 } } }, { identity: { mode: { toString: 'x' } } }, { pendingQuestion: { kind: { toString: 1 }, question: 'q' } }, { pendingQuestion: { question: 'q', options: [{ label: { toString: 1 } }] } }]) {
    const dir = agentDir();
    const snap = sample('libre.json');
    if (bad.identity) Object.assign(snap.identity, bad.identity); else Object.assign(snap, bad);
    put(dir, 's', snap);
    const feed = readFeed({ roots: [dir], repos: [REPO] });
    assert.deepEqual(feed.sessions[REPO.id].map((s) => s.id), ['muestra-libre'], JSON.stringify(bad));
  }
});

test('abuse: the panel token is scrubbed before the text is cut, so not even half of it gets out', () => {
  const dir = agentDir();
  const token = 'f0e1d2c3b4a5'.repeat(4);
  const snap = sample('libre.json');
  snap.activity.label = `${'word '.repeat(94)} xyz${token}`;
  put(dir, 's', snap);
  const out = JSON.stringify(readFeed({ roots: [dir], repos: [REPO], scrub: (s) => s.split(token).join('[token]') }));
  assert.ok(!out.includes(token.slice(0, 12)));
});

test('abuse: a session the panel hosts is never shown again, matched by its sessionId or its pid', () => {
  const dir = agentDir();
  put(dir, 'a', { ...sample('libre.json'), identity: { ...sample('libre.json').identity, sessionId: 'panel-hosted', pid: process.pid } });
  put(dir, 'b', sample('trabajando.json', repoDir, process.ppid));
  put(dir, 'c', sample('esperando.json'));
  const hosted = [{ id: REPO.id, sessionId: 'panel-hosted', pid: null }, { id: REPO.id, sessionId: 'other', pid: process.ppid }];
  const feed = readFeed({ roots: [dir], repos: [REPO], hosted });
  assert.deepEqual(feed.sessions[REPO.id].map((s) => s.id), ['muestra-esperando']);
});

test('an unknown format, broken JSON or a snapshot over 1 MiB only warn; a dead pid, a foreign folder or a link count as nothing', () => {
  const dir = agentDir();
  put(dir, 'v2', { ...sample('libre.json'), schema: 'gentle-shell.desktop-feed/v2' });
  put(dir, 'rota', '{ not json');
  put(dir, 'grande', JSON.stringify({ ...sample('libre.json'), pad: 'x'.repeat(1024 * 1024) }));
  put(dir, 'sin', { schema: FEED_SCHEMA });
  put(dir, 'muerta', sample('libre.json', repoDir, deadPid()));
  put(dir, 'ajena', sample('libre.json', path.join(scratch, 'repo-otro')));
  const feed = readFeed({ roots: [dir], repos: [REPO] });
  assert.deepEqual(feed, {
    sessions: { [REPO.id]: [] },
    warnings: [
      'grande.json: larger than 1 MiB',
      'rota.json: not valid JSON',
      'sin.json: no identity',
      `v2.json: unknown format gentle-shell.desktop-feed/v2; only ${FEED_SCHEMA} is read`,
    ],
  });
  assert.deepEqual(readFeed({ roots: [path.join(scratch, 'missing')], repos: [REPO] }), { sessions: { [REPO.id]: [] }, warnings: [] });
});

test('the same agent dir named twice and nested repos count each session once, in the deepest repo', () => {
  const dir = agentDir();
  const inner = { id: 'inner', path: path.join(repoDir, 'web') };
  put(dir, 's1', sample('libre.json', inner.path));
  const feed = readFeed({ roots: [dir, path.join(dir, '.')], repos: [REPO, inner] });
  assert.deepEqual(feed.sessions[REPO.id], []);
  assert.deepEqual(feed.sessions.inner.map((s) => s.id), ['muestra-libre']);
});

test('feedRoots: the Gentle Shell and pi agent dirs; REPO_PANEL_FEED_ROOTS replaces them only when non-empty', () => {
  const home = path.join(scratch, 'home');
  const both = [path.join(home, '.gentle-shell', 'agent'), path.join(home, '.pi', 'agent')];
  assert.deepEqual(feedRoots({}, home), both);
  assert.deepEqual(feedRoots({ REPO_PANEL_FEED_ROOTS: '' }, home), both);
  assert.deepEqual(feedRoots({ REPO_PANEL_FEED_ROOTS: ['x', '', 'y'].join(path.delimiter) }, home), ['x', 'y']);
});

test('host.hosted(): the sessionId and pid of every session the host runs, starting or up', async () => {
  const made = [];
  const createClient = () => { const c = { start: async () => ({}), request: async () => ({}), state: () => 'idle', pendingDialogs: () => [], answerDialog: () => false, close: async () => {}, pid: () => 4321 }; made.push(c); return c; };
  const host = createRpcHost({ resolve: async () => ({ active: { id: 'x', command: 'pi', args: [] } }), repoOf: () => REPO, publish: () => {}, createClient, adoptedOf: () => null });
  assert.deepEqual(host.hosted(), []);
  await host.start(REPO.id);
  const [h] = host.hosted();
  assert.equal(h.id, REPO.id);
  assert.equal(h.pid, 4321);
  assert.equal(typeof h.sessionId, 'string');
  assert.ok(h.sessionId.length > 0);
  await host.closeAll();
});

// ---------- GET /api/feed ----------
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const call = (port, p, headers = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: p, method: 'GET', agent: false, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
    let text = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { text += c; });
    res.on('end', () => resolve({ status: res.statusCode, body: text }));
  });
  req.on('error', reject);
  req.end();
});

test('GET /api/feed needs the token, leaves out the hosted session and never carries the panel token', async () => {
  const dir = agentDir();
  const port = await freePort();
  const rpcHost = { stateOf: () => 'closed', startedAtOf: () => null, outcomeOf: () => null, closeAll: async () => {}, hosted: () => [{ id: REPO.id, sessionId: 'panel-hosted', pid: null }] };
  const server = createServer(port, { noSummaryStore: true, rpcHost, feedRoots: [dir] });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  try {
    const token = /name="?token"? content="([0-9a-f]+)"/.exec((await call(port, '/')).body)[1];
    put(dir, 'own', { ...sample('libre.json'), identity: { ...sample('libre.json').identity, sessionId: 'panel-hosted' } });
    const pregunta = sample('pregunta.json');
    pregunta.activity.label = `printed z${token}z`; // the z keeps the redaction patterns away: only the token scrub can hide it
    put(dir, 'other', pregunta);
    const denied = await call(port, '/api/feed');
    assert.equal(denied.status, 401);
    assert.ok(!denied.body.includes('muestra'));
    const res = await call(port, '/api/feed', { 'x-token': token });
    assert.equal(res.status, 200);
    assert.ok(!res.body.includes(token), 'the panel token never leaves the server');
    const body = JSON.parse(res.body);
    assert.deepEqual(body.sessions[REPO.id].map((s) => s.id), ['muestra-pregunta']);
    assert.deepEqual(body.warnings, []);
  } finally { server.close(); server.closeAllConnections(); }
});
