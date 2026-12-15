'use strict';
// RP402 (S1-S3): the Summary store is down only when more than 2 minutes passed without it finishing the read of ANY repo, not without
// finishing a whole sweep. A slow sweep that keeps finishing repos stays up; a sweep stuck on its repos goes down; a manual Refresh that
// ends counts as progress; a store still waiting for its first page is never down.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp402-'));
process.env.REPO_PANEL_CONFIG = path.join(scratch, 'config.json');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { createSummaryStore, DOWN_MS } = require('../server/summarystore.js');

const MIN = 60000;
const flush = async () => { for (let i = 0; i < 25; i++) await new Promise((r) => setImmediate(r)); };
const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };

// A store on a hand clock, reading one repo at a time; every read of a repo waits for that repo's gate, and `failing` repos throw.
function gatedStore({ repos = ['alpha', 'beta', 'gamma'], waitForClient = false, failing = [] } = {}) {
  const clock = { t: 1_000_000 };
  const gates = Object.fromEntries(repos.map((n) => [n, gate()]));
  const nameOf = (repo) => path.basename(typeof repo === 'string' ? repo : repo.path);
  const reader = async (repo) => {
    const name = nameOf(repo);
    await gates[name].p;
    if (failing.includes(name)) throw new Error(`cannot read ${name}`);
    return {};
  };
  const deps = { local: reader, prs: reader, roadmap: reader, state: reader, git: reader, fetch: async () => ({ skipped: 'no-remote' }) };
  const cfg = { groups: [{ name: 'G', repos: repos.map((n) => ({ path: `/work/${n}` })) }], rooms: [], snoozed: [] };
  const store = createSummaryStore({
    deps, now: () => clock.t, loadCfg: () => cfg, waitForClient, pool: 1, timeout: (p) => p, setTimer: () => null, clearTimer: () => {},
  });
  return { store, clock, gates };
}

test('RP402: a slow sweep that keeps finishing repos stays up, even when the whole sweep takes more than 2 minutes', async () => {
  const { store, clock, gates } = gatedStore({ failing: ['alpha'] });
  store.tick();
  clock.t += 90000;
  gates.alpha.open();
  await flush();
  clock.t += 90000;
  gates.beta.open();
  await flush();
  clock.t += 90000;

  const health = store.health();

  assert.deepEqual(health, { ok: true }, 'a repo read 90 s ago is progress, even if its read failed, though the sweep has run 4.5 min');
});

test('RP402: a sweep stuck with no repo finished for more than 2 minutes is down, and exactly 2 minutes is not yet', async () => {
  const { store, clock, gates } = gatedStore();
  store.tick();
  clock.t += MIN;
  gates.alpha.open();
  await flush();

  clock.t += DOWN_MS;
  const atLimit = store.health();
  clock.t += 1;
  const past = store.health();

  assert.deepEqual(atLimit, { ok: true });
  assert.deepEqual(past, { ok: false });
});

test('RP402: a store waiting for its first page, never touched, is not down however long it waits', () => {
  const { store, clock } = gatedStore({ waitForClient: true });
  clock.t += 60 * MIN;

  const health = store.health();

  assert.deepEqual(health, { ok: true });
});

test('RP402: a manual Refresh (refreshAll) that ends counts as progress and brings the store back up', async () => {
  const { store, clock, gates } = gatedStore();
  for (const g of Object.values(gates)) g.open();
  clock.t += 3 * MIN;
  const before = store.health();

  await store.refreshAll();
  const after = store.health();

  assert.deepEqual(before, { ok: false });
  assert.deepEqual(after, { ok: true });
});
