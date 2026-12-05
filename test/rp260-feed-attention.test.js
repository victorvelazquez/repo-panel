'use strict';
// RP260: «Te necesita» of every session, server only. A Gentle Shell session the panel does not host (the feed of RP257a) that asks a question
// or is blocked shows at the top of GET /api/attention (feed-asking, feed-blocked) and reaches the phone through the notifier of RP178/RP179,
// with the repo name as title and the question text as body, redacted and without the panel token. Nothing else of the session travels.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp260-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
const repoDir = path.join(scratch, 'my-repo');
fs.mkdirSync(repoDir);
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');
fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ port: 4314, groups: [{ name: 'G', repos: [{ path: repoDir }] }], rooms: [] }));

const lib = require('../lib.js');
const { buildAttention, collect } = require('../server/attention.js');
const { createNotifier } = require('../server/notifier.js');
const { createServer } = require('../server/http.js');

const ID = lib.repoId(repoDir);
const GH = `ghp_${'a'.repeat(36)}`;
const APPLE = 'https://web.push.apple.com/QGrp260';
const Q = { id: 'call-1', kind: 'choice', text: '¿Sigo con la migración?', options: ['Seguir', 'Parar'], terminalOnly: false };
const feedSession = (over = {}) => ({ id: 'sid-1', mode: 'tui', state: 'idle', label: 'Idle', question: null, context: 10, cost: 0.1, ...over });
const CLOSED = { state: 'closed', since: null, mode: null, ended: null, dialogs: [] };

// ---------- the attention list ----------
test('attention: a feed session with an open question or blocked goes first, as its own kinds; an idle or working one adds nothing', () => {
  const repos = [{ id: ID, name: 'my-repo', branch: 'main' }];
  const out = buildAttention({
    repos,
    sessions: { [ID]: { ...CLOSED, state: 'idle', since: Date.now() - 10 * 60000, queued: [{ text: 'pending', at: Date.now() }] } },
    prs: { [ID]: [] },
    last: {},
    now: Date.now(),
    feed: { [ID]: [feedSession({ id: 'sid-w', state: 'working' }), feedSession({ id: 'sid-b', state: 'needs-you', label: 'Waiting for approval' }), feedSession({ state: 'needs-you', question: Q })] },
  });
  assert.deepEqual(out.items.map((i) => i.kind), ['feed-asking', 'feed-blocked', 'queue-lost', 'idle-no-order']);
  assert.deepEqual(out.items[0], { kind: 'feed-asking', id: ID, name: 'my-repo', session: 'sid-1', title: '¿Sigo con la migración?', options: ['Seguir', 'Parar'] });
  assert.deepEqual(out.items[1], { kind: 'feed-blocked', id: ID, name: 'my-repo', session: 'sid-b', label: 'Waiting for approval' });
});

test('attention: without a room or attentionRepos, a repo with no hosted session joins the scope when a feed session needs the person', () => {
  const cfg = { groups: [{ name: 'G', repos: [{ path: repoDir }, { path: path.join(scratch, 'quiet') }] }], rooms: [] };
  const host = { stateOf: () => 'closed' };
  const base = { cfg, host, store: null, lastOf: () => null, repoId: lib.repoId, now: Date.now() };
  assert.deepEqual(collect({ ...base, feed: { [ID]: [feedSession({ state: 'working' })] } }).repos, [], 'a working feed session asks for nothing');
  const input = collect({ ...base, feed: { [ID]: [feedSession({ state: 'needs-you', question: Q })] } });
  assert.deepEqual(input.repos.map((r) => r.id), [ID]);
  assert.equal(buildAttention(input).items[0].kind, 'feed-asking');
});

// ---------- the notifier ----------
function feedRig() {
  const box = { sessions: [] };
  const got = [];
  const notifier = createNotifier({
    store: { snapshot: () => ({ rows: [] }) },
    hub: { emit: (ev, id, n) => got.push([ev, id, n.kind, n.title, n.body]), size: () => 1 },
    feed: () => [{ id: ID, name: 'my-repo', sessions: box.sessions }],
    setTimer: () => 0, clearTimer: () => {},
  });
  return { box, got, notifier };
}

test('notifier: a new question in a feed session is told once, after two looks; one present at the first look is a baseline', () => {
  const { box, got, notifier } = feedRig();
  box.sessions = [feedSession({ id: 'old', state: 'needs-you', question: { ...Q, id: 'call-0' } })];
  notifier.tick();
  notifier.tick();
  notifier.tick();
  assert.deepEqual(got, [], 'already asking at the first look: no news');
  box.sessions.push(feedSession({ id: 'sid-1', state: 'needs-you', question: Q }));
  notifier.tick();
  assert.deepEqual(got, [], 'one look is a flicker');
  notifier.tick();
  notifier.tick();
  notifier.tick();
  assert.deepEqual(got, [['notify', ID, 'answer', 'my-repo', '¿Sigo con la migración?']], 'told once');
});

test('notifier: a different question of the same session is told again, a blocked one too, and a flicker never', () => {
  const { box, got, notifier } = feedRig();
  box.sessions = [feedSession()];
  notifier.tick();
  box.sessions = [feedSession({ state: 'needs-you', question: Q })];
  notifier.tick();
  box.sessions = [feedSession()];
  notifier.tick();
  notifier.tick();
  assert.deepEqual(got, [], 'a question seen once and gone is a flicker');
  box.sessions = [feedSession({ state: 'needs-you', question: Q })];
  notifier.tick();
  notifier.tick();
  box.sessions = [feedSession({ state: 'needs-you', question: { ...Q, id: 'call-2', text: '¿Y ahora?' } })];
  notifier.tick();
  notifier.tick();
  box.sessions = [feedSession({ state: 'needs-you', label: 'Blocked' })];
  notifier.tick();
  notifier.tick();
  assert.deepEqual(got.map((g) => g[4]), ['¿Sigo con la migración?', '¿Y ahora?', 'A session is blocked']);
});

test('notifier: a session missing for one look (a snapshot being rewritten) and back with the same question is not told again', () => {
  const { box, got, notifier } = feedRig();
  box.sessions = [feedSession()];
  notifier.tick();
  box.sessions = [feedSession({ state: 'needs-you', question: Q })];
  notifier.tick();
  notifier.tick();
  box.sessions = [];
  notifier.tick();
  box.sessions = [feedSession({ state: 'needs-you', question: Q })];
  notifier.tick();
  notifier.tick();
  notifier.tick();
  assert.deepEqual(got.map((g) => g[4]), ['¿Sigo con la migración?']);
});

test('notifier: with nobody listening the feed is not read, and a feed that throws leaves the rows working', () => {
  let reads = 0;
  const got = [];
  const notifier = createNotifier({
    store: { snapshot: () => ({ rows: [] }) },
    hub: { emit: (...a) => got.push(a), size: () => 0 },
    feed: () => { reads += 1; throw new Error('disk'); },
    setTimer: () => 0, clearTimer: () => {},
  });
  notifier.tick();
  assert.equal(reads, 0);
  const n2 = createNotifier({
    store: { snapshot: () => ({ rows: [{ id: ID, name: 'my-repo', rank: 9, session: { state: 'free' }, action: { kind: 'deliver' } }] }) },
    hub: { emit: (ev, id, n) => got.push(n.kind), size: () => 1 },
    feed: () => { throw new Error('disk'); },
    confirm: 1, setTimer: () => 0, clearTimer: () => {},
  });
  assert.doesNotThrow(() => n2.tick());
});

// ---------- through the server: the abuse ----------
const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const call = (port, method, p, { headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : JSON.stringify(body);
  const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: { host: `127.0.0.1:${port}`, ...(data ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
    let text = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { text += c; });
    res.on('end', () => resolve({ status: res.statusCode, body: text }));
  });
  req.on('error', reject);
  req.end(data);
});
const tokenOf = (html) => (/name="?token"? content="([0-9a-f]+)"/.exec(html) || [])[1];

test('abuse: a secret or the panel token in the question of a feed session never reaches the push nor the attention list', async () => {
  const root = path.join(scratch, 'agent');
  const sessions = path.join(root, 'desktop', 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  const put = (q) => fs.writeFileSync(path.join(sessions, 's1.json'), JSON.stringify({
    schema: 'gentle-shell.desktop-feed/v1',
    identity: { sessionId: 'sid-1', cwd: repoDir, realCwd: repoDir, pid: process.pid, mode: 'tui', sessionFile: 'raw-session-file' },
    activity: { state: 'idle', label: 'raw-label' },
    pendingQuestion: q,
  }));
  put(null);
  fs.rmSync(path.join(scratch, 'push.json'), { force: true });
  const port = await freePort();
  const summaryStore = { snapshot: () => ({ rows: [] }), start() {}, stop() {}, awake: () => true };
  const server = createServer(port, { summaryStore, feedRoots: [root], pushPost: async () => ({ status: 201 }) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  try {
    const token = tokenOf((await call(port, 'GET', '/')).body);
    assert.ok(token);
    server.pusher.store.add({ endpoint: APPLE });
    server.notifier.tick();
    put({ kind: 'choice', toolCallId: 'call-1', question: `Use ${GH} or ${token}?`, terminalOnly: false, options: [{ label: 'raw-option-label' }] });
    server.notifier.tick();
    server.notifier.tick();
    const notices = server.pusher.store.take(APPLE);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].kind, 'answer');
    assert.equal(notices[0].title, 'my-repo');
    const pushed = JSON.stringify(notices);
    for (const raw of [GH, token, 'raw-option-label', 'raw-label', 'raw-session-file']) assert.ok(!pushed.includes(raw), raw);
    const att = await call(port, 'GET', '/api/attention', { headers: { 'x-token': token } });
    assert.equal(att.status, 200);
    const items = JSON.parse(att.body).items;
    assert.equal(items[0].kind, 'feed-asking');
    for (const raw of [GH, token]) assert.ok(!att.body.includes(raw), raw);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
