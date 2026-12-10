'use strict';
// RP290 (RP-22 of the room's notes): the panel records when its own process stops answering (a tick that comes late), for how long and which
// routes were in flight, so GET /api/perf can tell why the page did not answer. A fake clock: nothing waits.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createStallWatch } = require('../server/perf.js');

function clock(t = 1000) { const c = { t, now: () => c.t }; return c; }

test('s1: a tick on time records nothing; a late one records how long the process was blocked and what was in flight', () => {
  const c = clock();
  const warned = [];
  const w = createStallWatch({ now: c.now, everyMs: 500, stallMs: 1000, warn: (m) => warned.push(m) });
  c.t += 500; w.tick(['GET /api/board']);
  c.t += 900; w.tick([]);
  assert.deepEqual(w.stalls(), [], 'a delay under stallMs is not a stall');
  c.t += 500 + 4000; w.tick(['POST /api/rpc/prompt', 'GET /api/board']);
  assert.deepEqual(w.stalls(), [{ at: c.t - 4000, ms: 4000, inFlight: ['POST /api/rpc/prompt', 'GET /api/board'] }]);
  assert.equal(warned.length, 1);
  assert.match(warned[0], /blocked for 4000 ms/);
});

test('s2: only the last `keep` stalls are kept, newest last', () => {
  const c = clock();
  const w = createStallWatch({ now: c.now, everyMs: 500, stallMs: 1000, keep: 2, warn: () => {} });
  for (const ms of [1000, 2000, 3000]) { c.t += 500 + ms; w.tick([]); }
  assert.deepEqual(w.stalls().map((s) => s.ms), [2000, 3000]);
});

test('s3: GET /api/perf shows a real block of the panel process', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const http = require('node:http');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp290-'));
  process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');
  fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ groups: [] }));
  const { createServer } = require('../server/http.js');
  const net = require('node:net');
  const port = await new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const server = createServer(port, { noSummaryStore: true });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const get = (p, token) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers: token ? { 'x-token': token } : {} }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve(d)); }).on('error', reject);
  });
  try {
    const token = /name="?token"? content="([0-9a-f]+)"/.exec(await get('/'))[1];
    await new Promise((r) => setTimeout(r, 600));
    const until = Date.now() + 1800;
    while (Date.now() < until) { /* the process is blocked, as when nothing answers */ }
    await new Promise((r) => setTimeout(r, 50));
    const { stalls } = JSON.parse(await get('/api/perf', token));
    assert.equal(stalls.length, 1);
    assert.ok(stalls[0].ms >= 1000, `blocked ${stalls[0].ms} ms`);
    assert.ok(Array.isArray(stalls[0].inFlight));
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
});
