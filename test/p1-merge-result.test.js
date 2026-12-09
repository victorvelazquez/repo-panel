'use strict';
// P1 (RP-14 of Dirección): after a merge the Merge button never comes back to life while GitHub still lists the PR, the card says the PR was merged,
// and a merge whose answer was lost (timeout, network, a 5xx) waits for a fresh list of PRs before the button is usable again. Real page scripts in a vm.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { appSource } = require('./pagesrc.js');
const view = require('../public/view.js');
const lib = require('../lib.js');

const stub = () => new Proxy(function stubElement() {}, {
  get: (t, k) => (k === 'content' ? 'token' : k === 'dataset' ? {} : k === 'classList' ? { add() {}, remove() {}, toggle() {} } : k === Symbol.toPrimitive ? () => '' : stub),
  set: () => true,
  apply: () => stub(),
});

async function loadPage(routes) {
  const app = { innerHTML: '' };
  const toasts = [];
  const ctx = vm.createContext({
    console,
    document: new Proxy({}, { get: (t, k) => (k === 'hidden' ? false : k === 'querySelector' ? (sel) => (sel === '#app' ? app : stub()) : stub) }),
    localStorage: { getItem: () => null, setItem() {} },
    location: { hash: '' },
    requestAnimationFrame: () => 1,
    setInterval: () => 0,
    setTimeout: () => 0, clearTimeout: () => {}, AbortController,
    confirm: () => true,
    fetch: async (url, opts) => {
      const route = routes[url.split('?')[0]];
      if (!route) throw new Error('offline');
      const a = await route(opts && opts.body ? JSON.parse(opts.body) : null);
      return { ok: a.status === undefined || a.status < 400, status: a.status || 200, statusText: 'x', json: async () => a.json };
    },
  });
  ctx.window = ctx;
  ctx.RepoPanelView = view;
  vm.runInContext(appSource(), ctx);
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  ctx.toast = (msg, kind) => toasts.push({ msg, kind });
  return { get: (name) => vm.runInContext(name, ctx), app, toasts };
}

const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

const R = { id: 'abc', name: 'demo', path: 'x', group: 'g' };
const open = (n) => lib.enrichPr({
  number: n, title: `pr ${n}`, url: `https://github.com/o/demo/pull/${n}`, headRefName: `task-${n}`, baseRefName: 'main', headRefOid: 'a'.repeat(40),
  isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: null, statusCheckRollup: [], author: { login: 'x' },
});
const local = () => ({ branch: 'main', detached: false, upstream: 'origin/main', noUpstream: false, ahead: 0, behind: 0, files: [], added: 0, deleted: 0, head: 'h1', inProgress: null, base: 'main' });
const listed = (prs) => ({ json: { prs, stale: null, repo: { url: 'https://github.com/o/demo' } } });

function setup(page, prs) {
  const S = page.get('S');
  S.groups = [{ name: 'g', repos: [R] }];
  S.local[R.id] = local();
  S.prs[R.id] = { prs, stale: null, repo: { url: 'https://github.com/o/demo' } };
  return S;
}
const card = (page, n) => page.get('prCard')(R, page.get('S').prs[R.id].prs.find((p) => p.number === n), { url: 'u' });
const mergeBtn = (page, n) => new RegExp(`<button class="merge" data-act="merge" data-id="abc" data-n="${n}"[^>]*>[^<]*</button>`).exec(card(page, n))[0];

test('mergeButton: a held merge is reported as merged; a merge being checked is disabled and says so', () => {
  const pr = open(7);
  const held = view.mergeButton(pr, { method: 'squash', held: true });
  assert.equal(held.merged, true);
  assert.equal(held.enabled, false);
  assert.equal(held.label, 'Merged ✓');
  const checking = view.mergeButton(pr, { method: 'squash', busy: 'checking' });
  assert.equal(checking.enabled, false);
  assert.equal(checking.label, 'Checking merge…');
  assert.equal(checking.merged, false);
  assert.equal(view.mergeButton(pr, { method: 'squash' }).merged, false, 'an idle PR is not merged');
});

test('mergeErrorUnsure: only a clear refusal of the server (4xx) is sure; no status or a 5xx may hide a merge done on GitHub', () => {
  assert.equal(view.mergeErrorUnsure(409), false);
  assert.equal(view.mergeErrorUnsure(400), false);
  assert.equal(view.mergeErrorUnsure(undefined), true);
  assert.equal(view.mergeErrorUnsure(500), true);
  assert.equal(view.mergeErrorUnsure(502), true);
});

test('page: a merged PR that GitHub still lists stays held past 90 s, and its card says it was merged', async () => {
  const page = await loadPage({ '/api/local': () => ({ json: local() }), '/api/prs': () => listed([open(7)]) });
  const S = setup(page, [open(7)]);
  S.merged['abc:7'] = Date.now() - 10 * 60000;
  assert.equal(page.get('mergeHeld')('abc', 7), true, 'the hold only ends when GitHub stops listing the PR');
  assert.match(mergeBtn(page, 7), /disabled[^>]*>Merged ✓</);
  assert.match(card(page, 7), /class="chip purple"[^>]*>✓ merged</, 'the card says the PR was merged');
  delete S.merged['abc:7'];
  assert.doesNotMatch(card(page, 7), /✓ merged</, 'an open PR has no merged chip');
});

test('page: a merge whose answer is lost waits disabled for the refresh; a PR no longer listed is reported merged, without sending /flow-base', async () => {
  const prsAnswer = deferred();
  const page = await loadPage({ '/api/local': () => ({ json: local() }), '/api/prs': () => prsAnswer.promise }); // no /api/merge route: the request fails without a status
  const S = setup(page, [open(7)]);
  page.get('(() => { ACTIONS.pi = () => { throw new Error("must not send /flow-base"); }; })()');
  const done = page.get('doMerge')(R.id, 7);
  await flush();
  const mid = mergeBtn(page, 7);
  assert.match(mid, /disabled[^>]*>Checking merge…</, 'while the list is refreshed the button stays disabled');
  assert.equal(page.toasts.length, 0, 'no failure is announced before the check');
  prsAnswer.resolve(listed([]));
  await done;
  assert.deepEqual(Object.keys(S.busy), []);
  assert.equal(page.toasts.length, 1);
  assert.equal(page.toasts[0].kind, 'ok');
  assert.match(page.toasts[0].msg, /#7 is no longer open on GitHub/);
});

test('page: a merge whose answer is lost and whose PR is still listed comes back usable, with the error', async () => {
  const page = await loadPage({ '/api/local': () => ({ json: local() }), '/api/prs': () => listed([open(7)]) });
  const S = setup(page, [open(7)]);
  await page.get('doMerge')(R.id, 7);
  assert.deepEqual(Object.keys(S.busy), []);
  assert.deepEqual(Object.keys(S.merged), []);
  assert.doesNotMatch(mergeBtn(page, 7), /disabled/);
  assert.equal(page.toasts.length, 1);
  assert.equal(page.toasts[0].kind, 'bad');
  assert.match(page.toasts[0].msg, /^#7: offline · it is still listed as open/);
});

test('page: PRESERVE a refused merge (4xx) is announced at once and the button is usable without waiting for the refresh', async () => {
  const prsAnswer = deferred();
  const page = await loadPage({ '/api/merge': () => ({ status: 409, json: { error: 'Not ready to merge' } }), '/api/local': () => ({ json: local() }), '/api/prs': () => prsAnswer.promise });
  const S = setup(page, [open(7)]);
  const done = page.get('doMerge')(R.id, 7);
  await flush();
  assert.deepEqual(Object.keys(S.busy), []);
  assert.doesNotMatch(mergeBtn(page, 7), /disabled/);
  assert.deepEqual(page.toasts.map((t) => t.msg), ['#7: Not ready to merge']);
  prsAnswer.resolve(listed([open(7)]));
  await done;
  assert.equal(page.toasts.length, 1, 'nothing more is said after the refresh');
});

test('page: a merge whose answer is lost is never reported merged when the list of PRs could not be read', async () => {
  const page = await loadPage({ '/api/local': () => ({ json: local() }), '/api/prs': () => ({ status: 502, json: { error: 'gh down' } }) });
  const S = setup(page, [open(7)]);
  await page.get('doMerge')(R.id, 7);
  assert.deepEqual(Object.keys(S.busy), []);
  assert.equal(page.toasts.length, 1);
  assert.equal(page.toasts[0].kind, 'bad', 'a failed read is not proof the PR is gone');
  assert.match(page.toasts[0].msg, /^#7: offline · the pull requests could not be read: check the PR on GitHub before merging again$/);
});

test('page: a 5xx from the merge is not trusted as a failure: it waits disabled for the list, which here says the PR is gone', async () => {
  const prsAnswer = deferred();
  const page = await loadPage({ '/api/merge': () => ({ status: 500, json: { error: 'boom' } }), '/api/local': () => ({ json: local() }), '/api/prs': () => prsAnswer.promise });
  setup(page, [open(7)]);
  page.get('(() => { ACTIONS.pi = () => { throw new Error("must not send /flow-base"); }; })()');
  const done = page.get('doMerge')(R.id, 7);
  await flush();
  assert.match(mergeBtn(page, 7), /disabled[^>]*>Checking merge…</);
  assert.equal(page.toasts.length, 0);
  prsAnswer.resolve(listed([]));
  await done;
  assert.deepEqual(page.toasts.map((t) => t.kind), ['ok']);
  assert.match(page.toasts[0].msg, /^#7 is no longer open on GitHub/);
});
