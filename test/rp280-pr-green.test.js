'use strict';
// RP280: a reliable `pr-green` in GET /api/attention. Only with the checks of the PR's current commit (headOid) finished and green, under the
// clone that has its branch, and a PR merged through POST /api/merge leaves the attention at the next request, before the store reads GitHub again.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-rp280-'));
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');

const lib = require('../lib.js');
const { createServer } = require('../server/http.js');
const { buildAttention, createMergedMemo } = require('../server/attention.js');

const NOW = Date.parse('2026-12-01T12:00:00Z');
const SHA = 'a'.repeat(40);
const URL = 'https://github.com/o/r/pull/7';
const okChecks = { state: 'success', total: 2, passed: 2, failed: 0, pending: 0, failedRuns: [], items: [] };
const pr = (over = {}) => ({ number: 7, title: 'RP280 work', url: URL, head: 'feat/rp280', headOid: SHA, checks: okChecks, ready: true, ...over });
// Two clones of the same remote: alpha is on main, beta has the PR's branch checked out.
const repos = [{ id: 'ida', name: 'alpha', branch: 'main' }, { id: 'idb', name: 'beta', branch: 'feat/rp280' }];
const green = (prs, over = {}) => buildAttention({ repos, sessions: {}, prs, last: {}, now: NOW, ...over }).items.filter((i) => i.kind === 'pr-green');

test('rp280-a: with the CI not started yet (no checks) a mergeable PR is not pr-green', () => {
  const none = { state: 'none', total: 0, passed: 0, failed: 0, pending: 0, failedRuns: [], items: [] };
  assert.deepEqual(green({ ida: [pr({ checks: none })], idb: [pr({ checks: none })] }), []);
});

test('rp280-b: with the CI pending on either clone there is no pr-green, and a re-run job counts as not green', () => {
  const pending = { ...okChecks, state: 'pending', passed: 1, pending: 1 };
  assert.deepEqual(green({ ida: [pr({ checks: pending, ready: false })], idb: [pr({ checks: pending, ready: false })] }), []);
  // `gh run rerun` puts the job back in progress: the rollup is pending even if every other check passed.
  const rerun = { ...okChecks, state: 'pending', total: 3, passed: 2, pending: 1 };
  assert.deepEqual(green({ ida: [pr({ checks: rerun, ready: false })], idb: [pr({ checks: rerun, ready: false })] }), []);
});

test('rp280-c: a PR without a known head commit is never pr-green', () => {
  assert.deepEqual(green({ ida: [pr({ headOid: null })], idb: [pr({ headOid: '' })] }), []);
});

test('rp280-d: once green it shows once, under the clone that has its branch, even when another clone lists it first', () => {
  const items = green({ ida: [pr()], idb: [pr()] });
  assert.deepEqual(items.map((i) => [i.id, i.name, i.clone, i.number]), [['idb', 'beta', 'beta', 7]]);
});

test('rp280-e: a PR the panel merged leaves the attention even while the cached lists still hold it', () => {
  assert.deepEqual(green({ ida: [pr()], idb: [pr()] }, { merged: [URL] }), []);
  // Another PR of the same remote is still there.
  const other = pr({ number: 8, url: 'https://github.com/o/r/pull/8', head: 'feat/other' });
  assert.deepEqual(green({ ida: [pr(), other], idb: [pr()] }, { merged: [URL] }).map((i) => i.number), [8]);
});

test('rp280-f: the memo of merged PRs keeps a key for its time to live and then forgets it', () => {
  const memo = createMergedMemo(1000);
  memo.mark(URL, NOW);
  memo.mark('', NOW); // nothing to remember
  assert.deepEqual(memo.keys(NOW + 999), [URL]);
  assert.deepEqual(memo.keys(NOW + 1000), []);
});

// ---- Through the real server: POST /api/merge, then GET /api/attention at once ----

const A = path.join(scratch, 'alpha');
const B = path.join(scratch, 'beta');
for (const p of [A, B]) fs.mkdirSync(p, { recursive: true });
const [IA, IB] = [A, B].map(lib.repoId);
fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ groups: [{ name: 'g', repos: [{ path: A }, { path: B }] }], attentionRepos: [IA, IB] }));

const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const call = (port, method, p, headers = {}, body) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : JSON.stringify(body);
  const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { ...headers, ...(data ? { 'content-type': 'application/json' } : {}) } }, (res) => {
    let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => { let json = null; try { json = JSON.parse(d); } catch { /* html */ } resolve({ status: res.statusCode, body: d, json }); });
  });
  req.on('error', reject);
  if (data) req.write(data);
  req.end();
});

// A store whose cache never refreshes during the test: what attention reads right after a merge, before the store reads GitHub again.
const fakeStore = () => {
  const cached = { [IA]: { branch: 'main', prs: [pr()] }, [IB]: { branch: 'feat/rp280', prs: [pr()] } };
  return { cachedOf: (id) => cached[id] || null, catchUp: async () => {}, refreshAll: async () => {}, awake: () => false, health: () => ({ ok: true }), snapshot: () => ({}), board: () => ({}), touch() {}, start() {}, stop() {} };
};
const host = { stateOf: () => 'closed', attentionOf: () => ({ state: 'closed', since: null, mode: null, ended: null, dialogs: [] }), closeAll: async () => {} };

async function withServer(mergePr, fn) {
  const port = await freePort();
  const server = createServer(port, { summaryStore: fakeStore(), rpcHost: host, mergePr, sessionsDir: path.join(scratch, 'sessions') });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  try {
    const token = /name="?token"? content="([0-9a-f]+)"/.exec((await call(port, 'GET', '/')).body)[1];
    const h = { 'x-token': token };
    await fn({ get: (p) => call(port, 'GET', p, h), post: (p, b) => call(port, 'POST', p, h, b) });
  } finally { await new Promise((r) => server.close(r)); }
}

test('rp280-g: after POST /api/merge succeeds, the next GET /api/attention no longer has that pr-green', async () => {
  await withServer(async () => ({ merged: true, branch: 'kept' }), async ({ get, post }) => {
    assert.deepEqual((await get('/api/attention')).json.items.map((i) => [i.kind, i.id, i.number]), [['pr-green', IB, 7]]);
    const m = await post('/api/merge', { id: IA, number: 7, method: 'squash' });
    assert.equal(m.status, 200);
    assert.deepEqual((await get('/api/attention')).json.items, []);
  });
});

test('rp280-h: a merge that fails leaves the pr-green where it was', async () => {
  const { HttpError } = require('../server/errors.js');
  await withServer(async () => { throw new HttpError(502, 'GitHub did not confirm the merge: check the PR on GitHub before retrying'); }, async ({ get, post }) => {
    const m = await post('/api/merge', { id: IB, number: 7, method: 'squash' });
    assert.equal(m.status, 502);
    assert.deepEqual((await get('/api/attention')).json.items.map((i) => [i.kind, i.id, i.number]), [['pr-green', IB, 7]]);
  });
});
