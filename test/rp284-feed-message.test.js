'use strict';
// RP284: a message from one Gentle Shell session to another through the desktop feed. `sendPrompt` leaves a send_prompt in the
// inbox of the target (hosted by the panel or not: both publish to the feed) and, while the target has a question open
// (`question_open`), tries again every 5 s for up to 2 minutes, each time with a new action. Any other refusal ends at once.
// `scripts/sala-mensaje.js` is the CLI a session calls; it works without the panel running.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const { findSession } = require('../server/desktopfeed.js');
const { sendPrompt } = require('../server/desktopaction.js');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp284-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
const repoDir = path.join(scratch, 'repo');
const otherDir = path.join(scratch, 'other');
fs.mkdirSync(repoDir);
fs.mkdirSync(otherDir);
const CLI = path.join(__dirname, '..', 'scripts', 'sala-mensaje.js');
let dirs = 0;

// One agent dir with live sessions (this process's pid), each with its inbox and outbox, as Gentle Shell creates them.
function agent(list) {
  const root = path.join(scratch, `agent${dirs += 1}`);
  fs.mkdirSync(path.join(root, 'desktop', 'sessions'), { recursive: true });
  const out = list.map(({ name, sessionId, cwd = repoDir }) => {
    const snap = { schema: 'gentle-shell.desktop-feed/v1', identity: { sessionId, cwd, realCwd: cwd, pid: process.pid, mode: 'tui' }, permission: { mode: 'normal' }, activity: { state: 'idle', label: 'Idle' } };
    fs.writeFileSync(path.join(root, 'desktop', 'sessions', `${name}.json`), JSON.stringify(snap));
    fs.mkdirSync(path.join(root, 'desktop', 'inbox', name), { recursive: true });
    fs.mkdirSync(path.join(root, 'desktop', 'outbox', name), { recursive: true });
    return { root, name, sessionId };
  });
  return out;
}
const session = (name = 's1', sessionId = 'sid-1', cwd = repoDir) => agent([{ name, sessionId, cwd }])[0];
const target = (s) => findSession({ roots: [s.root], repo: { id: 'r', path: repoDir }, sessionId: s.sessionId });
const inboxFiles = (s) => fs.readdirSync(path.join(s.root, 'desktop', 'inbox', s.name));

// A fake session: answers each action of its inbox with `reply(action, n)` (n counts from 1).
function responder(s, reply) {
  const seen = [];
  const inbox = path.join(s.root, 'desktop', 'inbox', s.name);
  const outbox = path.join(s.root, 'desktop', 'outbox', s.name);
  const timer = setInterval(() => {
    for (const f of fs.readdirSync(inbox)) {
      const file = path.join(inbox, f);
      let action;
      try {
        action = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        continue; // still being written (on Windows the file can be seen empty): read it on the next tick
      }
      seen.push(action);
      fs.rmSync(file);
      const answer = reply(action, seen.length);
      fs.writeFileSync(path.join(outbox, f), JSON.stringify({ id: action.id, sessionId: action.sessionId, kind: action.kind, ...answer }));
    }
  }, 5);
  return { seen, stop: () => clearInterval(timer) };
}
const QUESTION_OPEN = { ok: false, error: { code: 'question_open', message: 'the session has a question open' } };
// A clock that only moves when the retry waits.
function clock() {
  let t = 0;
  const waits = [];
  return { waits, now: () => t, wait: async (ms) => { waits.push(ms); t += ms; } };
}

test('delivered at the first try: one send_prompt with the text, the answer of the session and attempts 1', async () => {
  const s = session();
  const r = responder(s, () => ({ ok: true, data: { queued: false } }));
  const c = clock();
  try {
    const res = await sendPrompt(target(s), 'Hola desde planear', { now: c.now, wait: c.wait });
    assert.deepEqual(res, { ok: true, data: { queued: false }, attempts: 1 });
    assert.equal(r.seen.length, 1);
    assert.equal(r.seen[0].kind, 'send_prompt');
    assert.deepEqual(r.seen[0].args, { text: 'Hola desde planear' });
    assert.deepEqual(c.waits, []);
  } finally {
    r.stop();
  }
});

test('question_open: tries again every 5 s with a new action until the session takes it', async () => {
  const s = session();
  const r = responder(s, (a, n) => (n < 3 ? QUESTION_OPEN : { ok: true, data: { queued: true } }));
  const c = clock();
  try {
    const res = await sendPrompt(target(s), 'Seguí con RP259', { now: c.now, wait: c.wait });
    assert.deepEqual(res, { ok: true, data: { queued: true }, attempts: 3 });
    assert.deepEqual(c.waits, [5000, 5000]);
    assert.equal(new Set(r.seen.map((a) => a.id)).size, 3);
    assert.ok(r.seen.every((a) => a.kind === 'send_prompt' && a.args.text === 'Seguí con RP259'));
    assert.deepEqual(inboxFiles(s), []);
  } finally {
    r.stop();
  }
});

test('question_open for 2 minutes: gives up after 25 attempts and says the message did not get in', async () => {
  const s = session();
  const r = responder(s, () => QUESTION_OPEN);
  const c = clock();
  try {
    const res = await sendPrompt(target(s), 'Hola', { now: c.now, wait: c.wait });
    assert.equal(res.ok, false);
    assert.equal(res.attempts, 25);
    assert.equal(res.error.code, 'question_open');
    assert.match(res.error.message, /120 s/);
    assert.equal(c.waits.reduce((a, b) => a + b, 0), 120000);
    assert.equal(r.seen.length, 25);
    assert.deepEqual(inboxFiles(s), []);
  } finally {
    r.stop();
  }
});

test('abuse: a shell line refused by the session (terminal_command) is never tried again', async () => {
  const s = session();
  const r = responder(s, () => ({ ok: false, error: { code: 'terminal_command', message: 'shell lines are not accepted' } }));
  const c = clock();
  try {
    const res = await sendPrompt(target(s), '!rm -rf /', { now: c.now, wait: c.wait });
    assert.deepEqual(res, { ok: false, error: { code: 'terminal_command', message: 'shell lines are not accepted' }, attempts: 1 });
    assert.equal(r.seen.length, 1);
    assert.deepEqual(c.waits, []);
  } finally {
    r.stop();
  }
});

test('abuse: a question_open in an answer of ANOTHER action is invalid_answer, not a reason to try again', async () => {
  const s = session();
  const r = responder(s, () => ({ ...QUESTION_OPEN, id: 'panel-forged' }));
  const c = clock();
  try {
    const res = await sendPrompt(target(s), 'Hola', { now: c.now, wait: c.wait });
    assert.equal(res.error.code, 'invalid_answer');
    assert.equal(res.attempts, 1);
    assert.deepEqual(c.waits, []);
  } finally {
    r.stop();
  }
});

test('a session that does not answer: timeout once, the action is taken back and not sent again', async () => {
  const s = session();
  const c = clock();
  const res = await sendPrompt(target(s), 'Hola', { timeoutMs: 100, now: c.now, wait: c.wait });
  assert.equal(res.error.code, 'timeout');
  assert.equal(res.attempts, 1);
  assert.deepEqual(c.waits, []);
  assert.deepEqual(inboxFiles(s), []);
});

test('a text out of the closed list (a control character) is refused before writing anything', async () => {
  const s = session();
  const c = clock();
  const res = await sendPrompt(target(s), 'Hola\u0007', { now: c.now, wait: c.wait });
  assert.equal(res.error.code, 'not_allowed');
  assert.equal(res.attempts, 0);
  assert.deepEqual(c.waits, []);
  assert.deepEqual(inboxFiles(s), []);
});

// The CLI, with the feed roots of the test.
function cli(args, roots, input) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [CLI, ...args], { env: { ...process.env, REPO_PANEL_FEED_ROOTS: roots.join(path.delimiter) }, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

test('CLI: --repo and --session deliver the text; one JSON line with ok and attempts, exit 0', async () => {
  const s = session();
  const r = responder(s, () => ({ ok: true, data: { queued: false } }));
  try {
    const out = await cli(['--repo', repoDir, '--session', s.sessionId, 'Revisá', 'el PR'], [s.root]);
    assert.equal(out.code, 0);
    assert.equal(out.stderr, '');
    assert.deepEqual(JSON.parse(out.stdout), { ok: true, data: { queued: false }, attempts: 1 });
    assert.equal(out.stdout.trim().split('\n').length, 1);
    assert.deepEqual(r.seen.map((a) => a.args.text), ['Revisá el PR']);
  } finally {
    r.stop();
  }
});

test('CLI: without --session, the only live session of the repo; the text from stdin with "-"', async () => {
  const [s] = agent([{ name: 'a1', sessionId: 'sid-a' }, { name: 'o1', sessionId: 'sid-o', cwd: otherDir }]);
  const r = responder(s, () => ({ ok: true, data: {} }));
  try {
    const out = await cli(['--repo', repoDir, '-'], [s.root], 'Línea uno\nLínea dos\n');
    assert.equal(out.code, 0);
    assert.deepEqual(r.seen.map((a) => [a.sessionId, a.args.text]), [['sid-a', 'Línea uno\nLínea dos']]);
  } finally {
    r.stop();
  }
});

test('CLI: two live sessions and no --session is ambiguous (exit 2, the ids listed) and nothing is written', async () => {
  const [a, b] = agent([{ name: 'a1', sessionId: 'sid-a' }, { name: 'b1', sessionId: 'sid-b' }]);
  const out = await cli(['--repo', repoDir, 'Hola'], [a.root]);
  assert.equal(out.code, 2);
  const res = JSON.parse(out.stdout);
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'ambiguous');
  assert.deepEqual(res.sessions.sort(), ['sid-a', 'sid-b']);
  assert.deepEqual([...inboxFiles(a), ...inboxFiles(b)], []);
});

test('CLI abuse: a session of ANOTHER repo is not found (exit 2, no_session) and its inbox stays empty', async () => {
  const s = session('x1', 'sid-x', otherDir);
  const out = await cli(['--repo', repoDir, '--session', 'sid-x', 'Hola'], [s.root]);
  assert.equal(out.code, 2);
  assert.equal(JSON.parse(out.stdout).error.code, 'no_session');
  assert.deepEqual(inboxFiles(s), []);
});

test('CLI: a refusal of the session ends with exit 1 and its code', async () => {
  const s = session();
  const r = responder(s, () => ({ ok: false, error: { code: 'terminal_command', message: 'no' } }));
  try {
    const out = await cli(['--repo', repoDir, '--session', s.sessionId, '!dir'], [s.root]);
    assert.equal(out.code, 1);
    assert.deepEqual(JSON.parse(out.stdout), { ok: false, error: { code: 'terminal_command', message: 'no' }, attempts: 1 });
  } finally {
    r.stop();
  }
});

test('CLI: without --repo or without text, the usage on stderr, exit 2 and nothing written', async () => {
  const s = session();
  for (const args of [['--session', s.sessionId, 'Hola'], ['--repo', repoDir, '--session', s.sessionId], ['--repo', repoDir, '--bogus', 'x', 'Hola'], ['--repo', '--session', s.sessionId, 'Hola'], ['--repo', repoDir, '-', 'x']]) {
    const out = await cli(args, [s.root]);
    assert.equal(out.code, 2, args.join(' '));
    assert.equal(out.stdout, '');
    assert.match(out.stderr, /^usage: node scripts\/sala-mensaje\.js/m);
  }
  assert.deepEqual(inboxFiles(s), []);
});

test('a question_open answered as another kind is invalid_answer and is not tried again', async () => {
  const s = session();
  const r = responder(s, () => ({ ...QUESTION_OPEN, kind: 'answer_question' }));
  const c = clock();
  try {
    const res = await sendPrompt(target(s), 'Hola', { now: c.now, wait: c.wait });
    assert.equal(res.error.code, 'invalid_answer');
    assert.equal(res.attempts, 1);
    assert.equal(r.seen.length, 1);
  } finally {
    r.stop();
  }
});

test('abuse: question_open then an extension command refusal: exactly two actions, never a third', async () => {
  const s = session();
  const r = responder(s, (a, n) => (n === 1 ? QUESTION_OPEN : { ok: false, error: { code: 'extension_command', message: 'no' } }));
  const c = clock();
  try {
    const res = await sendPrompt(target(s), '/ext', { now: c.now, wait: c.wait });
    assert.equal(res.error.code, 'extension_command');
    assert.equal(res.attempts, 2);
    assert.equal(r.seen.length, 2);
    assert.deepEqual(c.waits, [5000]);
  } finally {
    r.stop();
  }
});

test('CLI abuse: a junction in place of the inbox is no_inbox, exit 2, and nothing lands in its target', async () => {
  const s = session('j1', 'sid-j');
  const victim = fs.mkdtempSync(path.join(scratch, 'victim-'));
  const inbox = path.join(s.root, 'desktop', 'inbox', 'j1');
  fs.rmSync(inbox, { recursive: true });
  fs.symlinkSync(victim, inbox, 'junction');
  const out = await cli(['--repo', repoDir, '--session', 'sid-j', 'Hola'], [s.root]);
  assert.equal(out.code, 2);
  assert.deepEqual(JSON.parse(out.stdout), { ok: false, error: { code: 'no_inbox', message: 'the session has no inbox' }, attempts: 0 });
  assert.deepEqual(fs.readdirSync(victim), []);
});

test('CLI: a message that was never written (no inbox, empty text) exits 2 with attempts 0', async () => {
  const s = session('n1', 'sid-n');
  fs.rmSync(path.join(s.root, 'desktop', 'inbox'), { recursive: true });
  const a = await cli(['--repo', repoDir, '--session', 'sid-n', 'Hola'], [s.root]);
  assert.equal(a.code, 2);
  assert.equal(JSON.parse(a.stdout).attempts, 0);
  const t = session('e1', 'sid-e');
  const b = await cli(['--repo', repoDir, '--session', 'sid-e', '-'], [t.root], '   \n');
  assert.equal(b.code, 2);
  assert.equal(JSON.parse(b.stdout).error.code, 'not_allowed');
  assert.deepEqual(inboxFiles(t), []);
});
