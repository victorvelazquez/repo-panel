'use strict';
// RP257b: the panel acts on a Gentle Shell session it does not host by leaving one action in that session's inbox
// (gentle-shell.desktop-action/v1) and waiting for its answer in the outbox. The list of actions is closed and checked BEFORE
// anything is written: a consent is never answered, a profile confirmation token is never sent, and the permission mode is one
// of the four Gentle Shell knows. The inbox is never created and never followed through a link.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp257b-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
const repoDir = path.join(scratch, 'repo');
const otherDir = path.join(scratch, 'other');
fs.mkdirSync(repoDir);
fs.mkdirSync(otherDir);
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');
fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ port: 4312, groups: [{ name: 'G', repos: [{ path: repoDir }] }], rooms: [] }));

const lib = require('../lib.js');
const { findSession } = require('../server/desktopfeed.js');
const { sendAction, ACTION_SCHEMA } = require('../server/desktopaction.js');
const { createServer } = require('../server/http.js');

const REPO = { id: lib.repoId(repoDir), path: repoDir };
const GH = `ghp_${'a'.repeat(36)}`;
let dirs = 0;
const deadPid = () => Number(spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout);

// One agent dir with one live session `name` in `cwd`, its inbox and outbox (as Gentle Shell creates them at start).
function session({ name = 's1', sessionId = 'sid-1', cwd = repoDir, pid = process.pid, mode = 'normal', question = null, inbox = true } = {}) {
  const root = path.join(scratch, `agent${dirs += 1}`);
  const sessions = path.join(root, 'desktop', 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  const snap = {
    schema: 'gentle-shell.desktop-feed/v1',
    identity: { sessionId, cwd, realCwd: cwd, pid, mode: 'tui' },
    permission: { mode },
    activity: { state: 'idle', label: 'Idle' },
    pendingQuestion: question,
  };
  fs.writeFileSync(path.join(sessions, `${name}.json`), JSON.stringify(snap));
  if (inbox) {
    fs.mkdirSync(path.join(root, 'desktop', 'inbox', name), { recursive: true });
    fs.mkdirSync(path.join(root, 'desktop', 'outbox', name), { recursive: true });
  }
  return { root, name, sessionId };
}
const target = (s, extra = {}) => findSession({ roots: [s.root], repo: REPO, sessionId: s.sessionId, ...extra });
const inboxFiles = (s) => fs.readdirSync(path.join(s.root, 'desktop', 'inbox', s.name));

// A fake session: reads each action of its inbox, removes it and writes `reply(action)` in the outbox.
function responder(s, reply = () => ({ ok: true, data: {} })) {
  const seen = [];
  const inbox = path.join(s.root, 'desktop', 'inbox', s.name);
  const outbox = path.join(s.root, 'desktop', 'outbox', s.name);
  const timer = setInterval(() => {
    for (const f of fs.readdirSync(inbox)) {
      const file = path.join(inbox, f);
      const action = JSON.parse(fs.readFileSync(file, 'utf8'));
      seen.push({ action, file: f, mode: fs.statSync(file).mode & 0o777 });
      fs.rmSync(file);
      const answer = reply(action);
      fs.writeFileSync(path.join(outbox, f), typeof answer === 'string' ? answer : JSON.stringify({ schema: 'gentle-shell.desktop-action-result/v1', id: action.id, sessionId: action.sessionId, kind: action.kind, ...answer }));
    }
  }, 5);
  return { seen, stop: () => clearInterval(timer) };
}
const CHOICE = { kind: 'choice', toolCallId: 'call-1', question: '¿Sigo?', terminalOnly: false, options: [{ label: 'Seguir' }, { label: 'Parar' }] };

test('contract: send_prompt leaves one desktop-action/v1 file in the inbox and returns the answer of the outbox', async () => {
  const s = session();
  const r = responder(s, () => ({ ok: true, data: { queued: false } }));
  try {
    const before = Date.now();
    const out = await sendAction(target(s), 'send_prompt', { text: 'hola\nseguí' }, { timeoutMs: 2000 });
    assert.deepEqual(out, { ok: true, data: { queued: false } });
    assert.equal(r.seen.length, 1);
    const { action, file, mode } = r.seen[0];
    assert.deepEqual(Object.keys(action).sort(), ['args', 'createdAt', 'id', 'kind', 'schema', 'sessionId']);
    assert.equal(action.schema, 'gentle-shell.desktop-action/v1');
    assert.equal(ACTION_SCHEMA, 'gentle-shell.desktop-action/v1');
    assert.match(action.id, /^[A-Za-z0-9_-]{1,64}$/);
    assert.equal(file, `${action.id}.json`);
    assert.equal(action.sessionId, 'sid-1');
    assert.equal(action.kind, 'send_prompt');
    assert.deepEqual(action.args, { text: 'hola\nseguí' });
    assert.ok(Date.parse(action.createdAt) >= before - 1000);
    if (process.platform !== 'win32') assert.equal(mode, 0o600);
  } finally { r.stop(); }
});

test('the five actions of the closed list reach the session with exactly their args', async () => {
  const s = session({ mode: 'yolo', question: CHOICE });
  const r = responder(s);
  try {
    const cases = [
      ['send_prompt', { text: 'x' }],
      ['answer_question', { toolCallId: 'call-1', option: 1, via: 'session' }],
      ['apply_profile', { name: 'fast' }],
      ['set_permission_mode', { mode: 'auto' }],
      ['abort_turn', {}],
    ];
    for (const [kind, args] of cases) assert.deepEqual(await sendAction(target(s), kind, args, { timeoutMs: 2000 }), { ok: true, data: {} }, kind);
    assert.deepEqual(r.seen.map((x) => [x.action.kind, x.action.args]), cases);
  } finally { r.stop(); }
});

test('abuse: anything outside the closed list is refused with not_allowed and nothing reaches the inbox', async () => {
  const s = session({ question: CHOICE });
  const t = target(s);
  const refused = [
    ['cancel_job', { id: '1' }],
    ['refresh_usage', {}],
    ['run_shell', { text: 'rm -rf /' }],
    ['__proto__', {}],
    ['send_prompt', { text: 'x', extra: 1 }],
    ['send_prompt', { text: '   ' }],
    ['send_prompt', { text: 'a'.repeat(4001) }],
    ['send_prompt', { text: 'bell\u0007' }],
    ['send_prompt', { text: 42 }],
    ['send_prompt', null],
    ['send_prompt', ['x']],
    ['apply_profile', { name: 'fast', confirmation: 'tok' }],
    ['apply_profile', { name: 'evil\u202e' }],
    ['abort_turn', { now: true }],
    ['set_permission_mode', { mode: 'root' }],
    ['set_permission_mode', { mode: 'auto', force: true }],
  ];
  for (const [kind, args] of refused) {
    const out = await sendAction(t, kind, args, { timeoutMs: 50 });
    assert.equal(out.ok, false, kind);
    assert.equal(out.error.code, 'not_allowed', `${kind} ${JSON.stringify(args)}`);
  }
  assert.deepEqual(inboxFiles(s), []);
});

test('abuse: a consent, a terminal-only question, another question or a missing option is never answered', async () => {
  const consentChoice = { ...CHOICE, options: [{ label: 'gran\u200bted' }, { label: 'Declined ' }, { label: 'Otra' }] };
  const cases = [
    [CHOICE, { toolCallId: 'call-2', option: 0, via: 'session' }],
    [CHOICE, { toolCallId: 'call-1', option: 2, via: 'session' }],
    [CHOICE, { toolCallId: 'call-1', option: -1, via: 'session' }],
    [CHOICE, { toolCallId: 'call-1', option: 0 }],
    [CHOICE, { toolCallId: 'call-1', option: 0, via: 'keys' }],
    [consentChoice, { toolCallId: 'call-1', option: 0, via: 'session' }],
    [consentChoice, { toolCallId: 'call-1', option: 1, via: 'session' }],
    [{ ...CHOICE, terminalOnly: true }, { toolCallId: 'call-1', option: 0, via: 'session' }],
    [{ ...CHOICE, terminalOnly: undefined }, { toolCallId: 'call-1', option: 0, via: 'session' }],
    [{ ...CHOICE, kind: 'consent' }, { toolCallId: 'call-1', option: 0, via: 'session' }],
    [null, { toolCallId: 'call-1', option: 0, via: 'session' }],
  ];
  for (const [question, args] of cases) {
    const s = session({ question });
    const out = await sendAction(target(s), 'answer_question', args, { timeoutMs: 50 });
    assert.equal(out.ok, false, JSON.stringify(args));
    assert.equal(out.error.code, 'not_allowed');
    assert.deepEqual(inboxFiles(s), []);
  }
  // The third option of the consent question is an ordinary one and does go.
  const s = session({ question: consentChoice });
  const r = responder(s);
  try {
    assert.equal((await sendAction(target(s), 'answer_question', { toolCallId: 'call-1', option: 2, via: 'session' }, { timeoutMs: 2000 })).ok, true);
  } finally { r.stop(); }
});

// Decision of the person (2026-12-04): the panel may set any of the four modes of a session it does not host; Gentle Shell itself
// still refuses an escalation written while the session works.
test('set_permission_mode: any of the four modes goes, from any mode', async () => {
  const pairs = [['normal', 'super-yolo'], ['auto', 'yolo'], ['super-yolo', 'normal'], ['yolo', 'yolo'], [undefined, 'super-yolo']];
  for (const [from, to] of pairs) {
    const s = session({ mode: from });
    const r = responder(s);
    try {
      assert.equal((await sendAction(target(s), 'set_permission_mode', { mode: to }, { timeoutMs: 2000 })).ok, true, `${from} -> ${to}`);
      assert.deepEqual(r.seen.map((x) => x.action.args), [{ mode: to }]);
    } finally { r.stop(); }
  }
});

test('abuse: the inbox is never created and never followed through a link', async () => {
  const none = session({ inbox: false });
  const out = await sendAction(target(none), 'abort_turn', {}, { timeoutMs: 50 });
  assert.equal(out.error.code, 'no_inbox');
  assert.equal(fs.existsSync(path.join(none.root, 'desktop', 'inbox')), false);

  const linked = session({ inbox: false });
  const elsewhere = path.join(scratch, 'elsewhere');
  fs.mkdirSync(elsewhere, { recursive: true });
  fs.mkdirSync(path.join(linked.root, 'desktop', 'inbox'), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(linked.root, 'desktop', 'inbox', linked.name), 'junction');
  const out2 = await sendAction(target(linked), 'abort_turn', {}, { timeoutMs: 50 });
  assert.equal(out2.error.code, 'no_inbox');
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test('a session that does not answer in time gets timeout and its action is taken back', async () => {
  const s = session();
  const out = await sendAction(target(s), 'abort_turn', {}, { timeoutMs: 120 });
  assert.equal(out.error.code, 'timeout');
  assert.deepEqual(inboxFiles(s), []);
});

test('a broken or foreign answer is invalid_answer; an error keeps its code; a secret in the answer is redacted', async () => {
  const answers = ['not json', '[1]', 'null', JSON.stringify({ id: 'someone-else', ok: true, data: {} })];
  for (const raw of answers) {
    const s = session();
    const r = responder(s, () => raw);
    try {
      const out = await sendAction(target(s), 'abort_turn', {}, { timeoutMs: 2000 });
      assert.equal(out.error && out.error.code, 'invalid_answer', raw);
    } finally { r.stop(); }
  }
  const s = session();
  const r = responder(s, (a) => (a.kind === 'abort_turn'
    ? { ok: false, error: { code: 'not_working', message: `idle ${GH}` } }
    : { ok: true, data: { notes: [`key ${GH}`], nested: { deep: GH } } }));
  try {
    const err = await sendAction(target(s), 'abort_turn', {}, { timeoutMs: 2000 });
    assert.equal(err.error.code, 'not_working');
    assert.ok(!err.error.message.includes(GH));
    const ok = await sendAction(target(s), 'apply_profile', { name: 'fast' }, { timeoutMs: 2000 });
    assert.equal(ok.ok, true);
    assert.ok(!JSON.stringify(ok).includes(GH));
  } finally { r.stop(); }
});

test('findSession: only a live session of that repo that the panel does not host is a target', () => {
  const live = session({ question: CHOICE, mode: 'auto' });
  const t = target(live);
  assert.equal(t.sessionId, 'sid-1');
  assert.equal(t.name, 's1');
  assert.equal(t.mode, 'auto');
  assert.equal(t.question.id, 'call-1');
  assert.equal(target(session({ pid: deadPid() })), null);
  assert.equal(target(session({ cwd: otherDir })), null);
  assert.equal(target(live, { sessionId: 'sid-2' }), null);
  assert.equal(target(live, { hosted: [{ sessionId: 'sid-1' }] }), null);
  assert.equal(target(live, { hosted: [{ pid: process.pid }] }), null);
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

test('POST /api/feed/action needs the token, finds the session by repo and id, and never carries the panel token', async () => {
  const s = session({ name: 'web', sessionId: 'sid-web' });
  const port = await freePort();
  const rpcHost = { stateOf: () => 'closed', startedAtOf: () => null, outcomeOf: () => null, closeAll: async () => {}, hosted: () => [] };
  const server = createServer(port, { noSummaryStore: true, rpcHost, feedRoots: [s.root], feedActionTimeoutMs: 2000 });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  let token;
  const r = responder(s, () => ({ ok: true, data: { echo: `z${token}z` } }));
  try {
    token = /name="?token"? content="([0-9a-f]+)"/.exec((await call(port, '/')).body)[1];
    const body = { id: REPO.id, session: 'sid-web', kind: 'send_prompt', args: { text: 'hola' } };
    const denied = await call(port, '/api/feed/action', { method: 'POST', body });
    assert.equal(denied.status, 401);
    assert.deepEqual(r.seen, []);
    const missing = await call(port, '/api/feed/action', { method: 'POST', headers: { 'x-token': token }, body: { ...body, session: 'nope' } });
    assert.equal(missing.status, 404);
    const bad = await call(port, '/api/feed/action', { method: 'POST', headers: { 'x-token': token }, body: { ...body, args: undefined } });
    assert.equal(bad.status, 400);
    const res = await call(port, '/api/feed/action', { method: 'POST', headers: { 'x-token': token }, body });
    assert.equal(res.status, 200);
    assert.ok(!res.body.includes(token), 'the panel token never leaves the server');
    assert.equal(JSON.parse(res.body).ok, true);
    assert.equal(r.seen.length, 1);
  } finally { r.stop(); server.close(); server.closeAllConnections(); }
});

// From the independent verification of RP257b.
test('abuse: a link at desktop/ or desktop/inbox/ is never written through', async () => {
  for (const level of ['desktop', 'inbox']) {
    const s = session({ inbox: false });
    const t = target(s);
    const ext = path.join(scratch, `ext-${level}`);
    fs.mkdirSync(path.join(ext, 'inbox', s.name), { recursive: true });
    fs.mkdirSync(path.join(ext, s.name), { recursive: true });
    if (level === 'desktop') {
      fs.renameSync(path.join(s.root, 'desktop'), path.join(s.root, 'd0'));
      fs.symlinkSync(ext, path.join(s.root, 'desktop'), 'junction');
    } else fs.symlinkSync(ext, path.join(s.root, 'desktop', 'inbox'), 'junction');
    assert.equal((await sendAction(t, 'abort_turn', {}, { timeoutMs: 50 })).error.code, 'no_inbox');
    assert.deepEqual([fs.readdirSync(path.join(ext, 'inbox', s.name)), fs.readdirSync(path.join(ext, s.name))], [[], []]);
  }
});

test('abuse: prototype keys never widen the closed list', async () => {
  const s = session();
  for (const args of [JSON.parse('{"__proto__":{"text":"x"}}'), JSON.parse('{"text":"x","__proto__":1}')]) {
    assert.equal((await sendAction(target(s), 'send_prompt', args, { timeoutMs: 50 })).error.code, 'not_allowed');
  }
  assert.deepEqual(inboxFiles(s), []);
});

test('a timeout whose action file became a folder still answers timeout', async () => {
  const s = session();
  const inbox = path.join(s.root, 'desktop', 'inbox', s.name);
  const iv = setInterval(() => {
    for (const f of fs.readdirSync(inbox)) {
      const p = path.join(inbox, f);
      if (fs.statSync(p).isFile()) { fs.rmSync(p); fs.mkdirSync(p); }
    }
  }, 5);
  try {
    assert.equal((await sendAction(target(s), 'abort_turn', {}, { timeoutMs: 150 })).error.code, 'timeout');
  } finally { clearInterval(iv); }
});

test('abuse: a consent written with fullwidth letters is still a consent; an answer for another session or kind is invalid', async () => {
  const s = session({ question: { ...CHOICE, options: [{ label: 'ｇｒａｎｔｅｄ' }, { label: 'Otra' }] } });
  assert.equal((await sendAction(target(s), 'answer_question', { toolCallId: 'call-1', option: 0, via: 'session' }, { timeoutMs: 50 })).error.code, 'not_allowed');
  assert.deepEqual(inboxFiles(s), []);
  for (const wrong of [{ sessionId: 'sid-other' }, { kind: 'send_prompt' }]) {
    const t = session();
    const r2 = responder(t, (a) => JSON.stringify({ id: a.id, sessionId: a.sessionId, kind: a.kind, ok: true, data: {}, ...wrong }));
    try {
      assert.equal((await sendAction(target(t), 'abort_turn', {}, { timeoutMs: 2000 })).error.code, 'invalid_answer', JSON.stringify(wrong));
    } finally { r2.stop(); }
  }
});

test('a regular file where the outbox goes ends in timeout, never in a thrown local path', async () => {
  const s = session();
  fs.rmSync(path.join(s.root, 'desktop', 'outbox'), { recursive: true });
  fs.writeFileSync(path.join(s.root, 'desktop', 'outbox'), 'x');
  const out = await sendAction(target(s), 'abort_turn', {}, { timeoutMs: 150 });
  assert.equal(out.error.code, 'timeout');
});
