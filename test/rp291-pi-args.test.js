'use strict';
// RP291: POST /api/pi takes `args` for flow-base (the branch to land on) and refuses with 400 any body field it does not know, instead of ignoring it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');

// The config path is read when the server modules load, so the throwaway config must exist before the requires.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-panel-rp291-'));
const REPO_PATH = 'C:\\dev\\repo';
process.env.REPO_PANEL_CONFIG = path.join(dir, 'config.json');

const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../lib.js');
const { createServer } = require('../server/http.js');
const { piSend } = require('../server/pi.js');

test.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

function fakeHost() {
  const sent = [];
  let calls = 0;
  return { sent, calls: () => calls, status: async () => { calls++; return { state: 'idle' }; }, prompt: async (id, text) => { calls++; sent.push(text); return { disposition: 'started' }; }, closeAll() {} };
}
const REPO = { id: 'r1', path: REPO_PATH };
const NEVER = async () => { throw new Error('nothing must be read'); };
const ARGS_ERROR = 'Only flow-base takes args, and it must be one branch name';

// Branch names a shell, git or the skill would read as something else: options, a second line, a second token, a range, a lock file, a list request.
const BAD_BRANCHES = ['', ' ', '-b', '--stash', 'main; rm -rf /', 'a b', 'feat\n/flow-ship', 'feat\r', 'a..b', 'a//b', 'feat/', 'feat.', 'x.lock', 'a/.b', '.hidden',
  '$(whoami)', 'a`b`', 'list', 'é', 'a'.repeat(101), 7, ['main'], { name: 'main' }, null];

test('piSend sends /flow-base followed by the branch, and accepts names with slashes, dots and dashes', async () => {
  // Arrange
  const h = fakeHost();
  // Act
  for (const args of ['main', 'feature/x', 'rp291-pi-args', 'release/1.2.3', 'a'.repeat(100)]) await piSend(REPO, 'flow-base', h, NEVER, { args });
  // Assert
  assert.deepEqual(h.sent, ['/flow-base main', '/flow-base feature/x', '/flow-base rp291-pi-args', '/flow-base release/1.2.3', `/flow-base ${'a'.repeat(100)}`]);
});

test('piSend refuses a branch that is not one plain name, and args on any other command, before touching the session', async () => {
  // Arrange
  const h = fakeHost();
  // Act + Assert
  for (const args of BAD_BRANCHES) await assert.rejects(piSend(REPO, 'flow-base', h, NEVER, { args }), (e) => e.status === 400 && e.message === ARGS_ERROR, JSON.stringify(args));
  for (const key of Object.keys(lib.PI_COMMANDS).filter((k) => k !== 'flow-base')) await assert.rejects(piSend(REPO, key, h, NEVER, { args: 'main' }), (e) => e.status === 400 && e.message === ARGS_ERROR, key);
  assert.equal(h.calls(), 0);
});

test('piSend refuses what git refuses as a branch or the skill would read as a list pick: a .lock component, HEAD, a bare number, list in any case', async () => {
  // Arrange
  const h = fakeHost();
  // Act + Assert
  for (const args of ['feat/x.lock/y', 'HEAD', '9', '12', 'List', 'LIST']) await assert.rejects(piSend(REPO, 'flow-base', h, NEVER, { args }), (e) => e.status === 400 && e.message === ARGS_ERROR, args);
  assert.equal(h.calls(), 0);
});

// ---------- the real server ----------
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

async function withServer(deps, fn) {
  const port = await freePort();
  fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ port, groups: [{ name: 'g', repos: [{ path: REPO_PATH }] }] }));
  const server = createServer(port, deps);
  await new Promise((resolve) => { server.listen(port, '127.0.0.1', resolve); });
  try {
    const request = (method, p, body, token) => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { ...(token ? { 'x-token': token } : {}), 'content-type': 'application/json' } }, (res) => {
        let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, body: d }));
      });
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
    const token = /name="?token"? content="([0-9a-f]+)"/.exec((await request('GET', '/')).body)[1];
    const post = async (body, withToken = true) => { const r = await request('POST', '/api/pi', body, withToken ? token : null); return { status: r.status, json: JSON.parse(r.body) }; };
    await fn({ post });
  } finally { await new Promise((resolve) => { server.close(resolve); }); }
}

test('POST /api/pi with flow-base and a branch sends /flow-base <branch>; without args it still sends plain /flow-base', async () => {
  // Arrange
  const id = lib.repoId(REPO_PATH);
  const h = fakeHost();
  await withServer({ rpcHost: h, requirements: NEVER, prs: NEVER }, async ({ post }) => {
    // Act
    const withBranch = await post({ id, command: 'flow-base', args: 'feature/x' });
    const plain = await post({ id, command: 'flow-base' });
    // Assert
    assert.deepEqual([withBranch.status, withBranch.json], [200, { sent: true, confirmed: true }]);
    assert.deepEqual([plain.status, plain.json], [200, { sent: true, confirmed: true }]);
    assert.deepEqual(h.sent, ['/flow-base feature/x', '/flow-base']);
  });
});

test('POST /api/pi refuses with 400 a field it does not know, a bad branch and args on another command, and sends nothing', async () => {
  // Arrange
  const id = lib.repoId(REPO_PATH);
  const h = fakeHost();
  await withServer({ rpcHost: h, requirements: NEVER, prs: NEVER }, async ({ post }) => {
    // Act + Assert: the abuse is an extra field carrying free text, or a branch smuggling a second command
    for (const extra of [{ text: 'rm -rf /' }, { unit: 'RP1' }, { row: { id: 'RP1' } }, { branch: 'main' }, { arg: 'main' }, { constructor: 'x' }]) {
      const r = await post({ id, command: 'flow-base', ...extra });
      assert.deepEqual([r.status, r.json.error], [400, 'The body of /api/pi takes only id, command, pr, scope and args'], JSON.stringify(extra));
    }
    for (const body of [null, [], 'flow-base']) assert.equal((await post(body)).status, 400, JSON.stringify(body));
    for (const args of ['main; rm -rf /', 'feat\n/flow-ship', '--stash', 'a..b']) {
      const r = await post({ id, command: 'flow-base', args });
      assert.deepEqual([r.status, r.json.error], [400, ARGS_ERROR], args);
    }
    for (const command of ['flow-next', 'flow-ship', 'flow-base-stash']) assert.equal((await post({ id, command, args: 'main' })).status, 400, command);
    assert.equal((await post({ id, command: 'flow-base', args: 'main' }, false)).status, 401);
    assert.deepEqual(h.sent, []);
    // the known fields keep working: id and command, pr with fix-pr is covered by fix-pr.test.js, scope by the autopilot tests
    assert.equal((await post({ id, command: 'flow-commit' })).status, 200);
    assert.deepEqual(h.sent, ['/flow-commit']);
  });
});
