'use strict';
// RP259: the sessions of the feed (Gentle Shell sessions the panel does not host, such as the ones opened in a terminal) show on the board with
// their state and open question, and the page offers a message, the answer to a one-option question and Stop. The feed gives the
// page the id of the open question (the answer must name it) and counts a question as terminal-only unless it says otherwise;
// R.feedSessionView decides what the page offers: never a consent, never a multi-part question, never a message over an open question.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp259-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
const repoDir = path.join(scratch, 'repo');
const otherDir = path.join(scratch, 'other');
fs.mkdirSync(repoDir);
fs.mkdirSync(otherDir);
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');
fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ port: 4313, groups: [{ name: 'G', repos: [{ path: repoDir }] }], rooms: [] }));

const lib = require('../lib.js');
const { readFeed } = require('../server/desktopfeed.js');
const { createServer } = require('../server/http.js');
const R = require('../public/resumen.js');

const REPO = { id: lib.repoId(repoDir), path: repoDir };
const CHOICE = { kind: 'choice', toolCallId: 'call-1', question: '¿Sigo?', terminalOnly: false, options: [{ label: 'Seguir' }, { label: 'Parar' }] };
let dirs = 0;
function session({ name = 's1', sessionId = 'sid-1', cwd = repoDir, state = 'idle', question = null } = {}) {
  const root = path.join(scratch, `agent${dirs += 1}`);
  const sessions = path.join(root, 'desktop', 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  fs.mkdirSync(path.join(root, 'desktop', 'inbox', name), { recursive: true });
  fs.mkdirSync(path.join(root, 'desktop', 'outbox', name), { recursive: true });
  const s = { root, name, sessionId, file: path.join(sessions, `${name}.json`) };
  s.put = (q) => fs.writeFileSync(s.file, JSON.stringify({
    schema: 'gentle-shell.desktop-feed/v1',
    identity: { sessionId, cwd, realCwd: cwd, pid: process.pid, mode: 'tui' },
    activity: { state, label: 'Idle' },
    pendingQuestion: q,
  }));
  s.put(question);
  return s;
}
const inboxFiles = (s) => fs.readdirSync(path.join(s.root, 'desktop', 'inbox', s.name));
const questionOf = (s) => readFeed({ roots: [s.root], repos: [REPO] }).sessions[REPO.id][0].question;

test('feed: the open question carries its id, so the page can name it in the answer', () => {
  assert.deepEqual(questionOf(session({ question: CHOICE })), { id: 'call-1', kind: 'choice', text: '¿Sigo?', options: ['Seguir', 'Parar'], terminalOnly: false });
});

test('abuse: an id that is not a plain name never reaches the page, and a question that does not say otherwise is terminal-only', () => {
  for (const toolCallId of ['call 1', 'a'.repeat(129), 7, null, '', 'call\u202e1']) {
    assert.equal(questionOf(session({ question: { ...CHOICE, toolCallId } })).id, null, JSON.stringify(toolCallId));
  }
  for (const terminalOnly of [undefined, 'false', 0, null]) {
    assert.equal(questionOf(session({ question: { ...CHOICE, terminalOnly } })).terminalOnly, true, JSON.stringify(terminalOnly));
  }
});

const view = (over = {}) => R.feedSessionView({ id: 'sid-1', mode: 'tui', state: 'idle', label: 'Idle', question: null, context: 12, cost: 0.3, ...over });
const Q = { id: 'call-1', kind: 'choice', text: '¿Sigo?', options: ['Seguir', 'Parar'], terminalOnly: false };

test('feedSessionView: an idle session takes a message and has nothing to stop', () => {
  assert.deepEqual(view(), { id: 'sid-1', mode: 'tui', state: 'idle', label: 'Idle', question: '', options: [], inTab: '', canSend: true, sendTitle: 'Send a message to this session', canStop: false });
});

test('feedSessionView: a working or waiting session can be stopped', () => {
  for (const state of ['working', 'waiting']) assert.equal(view({ state }).canStop, true, state);
});

test('feedSessionView: a one-option question the desktop may answer gives its options by index, and no message goes over it', () => {
  const v = view({ state: 'needs-you', question: Q });
  assert.deepEqual(v.options, [{ index: 0, label: 'Seguir', call: 'call-1' }, { index: 1, label: 'Parar', call: 'call-1' }]);
  assert.equal(v.question, '¿Sigo?');
  assert.equal(v.inTab, '');
  assert.equal(v.canSend, false);
  assert.equal(v.sendTitle, 'It has a question open: answer it first');
});

test('abuse: a consent (also fullwidth or with hidden characters), a multi-part, terminal-only or id-less question is never answered from the panel', () => {
  const cases = [
    [{ options: ['Granted', 'Declined'] }, 'A consent: answer it in its tab'],
    [{ options: ['\uff47\uff52\uff41\uff4e\uff54\uff45\uff44', 'No'] }, 'A consent: answer it in its tab'],
    [{ options: ['Yes', 'de\u200bclined'] }, 'A consent: answer it in its tab'],
    [{ kind: 'questionnaire' }, 'A question in several parts: answer it in its tab'],
    [{ terminalOnly: true }, 'Answer it in its tab'],
    [{ id: null }, 'Answer it in its tab'],
    [{ options: [] }, 'Answer it in its tab'],
  ];
  for (const [over, inTab] of cases) {
    const v = view({ state: 'needs-you', question: { ...Q, ...over } });
    assert.deepEqual(v.options, [], JSON.stringify(over));
    assert.equal(v.inTab, inTab, JSON.stringify(over));
    assert.equal(v.question, '¿Sigo?');
    assert.equal(v.canSend, false);
  }
});

test('abuse: a consent among options the page would not see still offers nothing; a question with more options than an answer can name is answered in its tab', () => {
  const letters = (n) => Array.from({ length: n }, (_, i) => ({ label: `o${i}` }));
  const pageOf = (options) => R.feedSessionView(readFeed({ roots: [session({ question: { ...CHOICE, options } }).root], repos: [REPO] }).sessions[REPO.id][0]);
  assert.deepEqual(pageOf([...letters(10), { label: 'Granted' }]).options, []);
  assert.equal(pageOf([...letters(10), { label: 'Granted' }]).inTab, 'A consent: answer it in its tab');
  assert.equal(pageOf(letters(64)).options.length, 64);
  assert.deepEqual(pageOf(letters(65)).options, []);
});

test('feedSessionView: anything that is not a session gives null, and an unknown state is idle', () => {
  for (const s of [null, undefined, 'x', [], {}, { id: 7 }, { id: '' }]) assert.equal(R.feedSessionView(s), null, JSON.stringify(s));
  assert.equal(view({ state: 'exploding' }).state, 'idle');
  assert.equal(view({ question: 'raw' }).canSend, true);
});

const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const call = (port, p, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...headers } }, (res) => {
    let text = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { text += c; });
    res.on('end', () => resolve({ status: res.statusCode, body: text }));
  });
  req.on('error', reject);
  req.end(body === undefined ? undefined : JSON.stringify(body));
});

test('the answer the page builds from GET /api/feed reaches the session; abuse: an answer to a question that changed, or to a session of another folder, writes nothing', async () => {
  const s = session({ state: 'idle', question: CHOICE });
  const stranger = session({ name: 'x1', sessionId: 'sid-x', cwd: otherDir, question: CHOICE });
  const port = await freePort();
  const rpcHost = { stateOf: () => 'closed', startedAtOf: () => null, outcomeOf: () => null, closeAll: async () => {}, hosted: () => [] };
  const server = createServer(port, { noSummaryStore: true, rpcHost, feedRoots: [s.root, stranger.root], feedActionTimeoutMs: 300 });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  try {
    const token = /name="?token"? content="([0-9a-f]+)"/.exec((await call(port, '/')).body)[1];
    const post = (body) => call(port, '/api/feed/action', { method: 'POST', headers: { 'x-token': token }, body });
    const feed = JSON.parse((await call(port, '/api/feed', { headers: { 'x-token': token } })).body);
    assert.deepEqual(feed.sessions[REPO.id].map((x) => x.id), ['sid-1'], 'the session of another folder is not on the repo');
    const [opt] = R.feedSessionView(feed.sessions[REPO.id][0]).options;
    const answer = { id: REPO.id, session: 'sid-1', kind: 'answer_question', args: { via: 'session', toolCallId: opt.call, option: opt.index } };

    s.put({ ...CHOICE, toolCallId: 'call-2' }); // the question changed while the page held the old one
    const stale = JSON.parse((await post(answer)).body);
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, 'not_allowed');
    assert.deepEqual(inboxFiles(s), []);

    const other = await post({ ...answer, session: 'sid-x' });
    assert.equal(other.status, 404);
    assert.deepEqual(inboxFiles(stranger), []);

    s.put(CHOICE);
    const sent = JSON.parse((await post(answer)).body); // nobody answers in the test: it times out, but the action was written
    assert.equal(sent.ok, false);
    assert.equal(sent.error.code, 'timeout');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
