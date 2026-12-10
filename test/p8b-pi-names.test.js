'use strict';
// P8b (RP-4): the buttons that send /flow-* to a session say in their accessible name which repo they are for,
// so a screen reader or an agent tells the button of each card apart ("Send /flow-ship to upen-erp").
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { appSource } = require('./pagesrc.js');
const R = require('../public/resumen.js');

// The page in `vm`, with or without resumen.js, to reach the card button of board.js.
function page(withResumen) {
  const stub = new Proxy(function () {}, { get: () => stub, apply: () => stub });
  const ctx = vm.createContext({
    console, document: new Proxy({}, { get: () => stub }), localStorage: { getItem: () => null, setItem() {} }, location: { hash: '' },
    requestAnimationFrame: () => 0, setInterval: () => 0, setTimeout: () => 0, clearTimeout: () => {}, AbortController,
    fetch: async () => { throw new Error('offline'); },
  });
  ctx.window = ctx;
  ctx.RepoPanelView = require('../public/view.js');
  if (withResumen) ctx.RepoPanelResumen = R;
  vm.runInContext(appSource(), ctx);
  return (name) => vm.runInContext(name, ctx);
}

test('piLabel names the command and the repo; without a repo name there is no label', () => {
  assert.equal(R.piLabel('/flow-ship', 'upen-erp'), 'Send /flow-ship to upen-erp');
  assert.equal(R.piLabel('Fix CI', 'repo-panel'), 'Send Fix CI to repo-panel');
  assert.equal(R.piLabel('/flow-ship', ''), '');
  assert.equal(R.piLabel('/flow-ship', undefined), '');
});

const row = (over = {}) => ({
  id: 'r1', name: 'upen-erp', group: 'G', room: null, branch: 'main', progress: { total: 2, completada: 1, enRevision: 0, bloqueada: 0, pendiente: 1, enCurso: 0 },
  session: { state: 'free' }, next: { id: 'T5', entrega: 'e', resultadoVisible: 'r' }, blocking: [], lastMovement: { at: null, what: null },
  action: { kind: 'start', label: 'Start T5', pr: null }, error: null, ...over,
});
const view = (rows, ctx = {}) => R.summaryView({ rows, attention: [], generatedAt: '2026-10-28T10:00:00Z' }, { now: Date.parse('2026-10-28T10:00:00Z'), ...ctx });

test('the row buttons /flow-next, /flow-base and the delivery one carry the repo in their accessible name, escaped', () => {
  assert.match(view([row()]), /data-cmd="flow-next"[^>]*aria-label="Send \/flow-next to upen-erp"/);
  assert.match(view([row({ action: { kind: 'branch' } })]), /data-cmd="flow-base"[^>]*aria-label="Send \/flow-base to upen-erp"/);
  const flowFor = () => ({ cmd: 'flow-ship', label: '/flow-ship', disabled: false });
  assert.match(view([row({ action: { kind: 'deliver' } })], { flowFor }), /data-cmd="flow-ship"[^>]*aria-label="Send \/flow-ship to upen-erp"/);
  assert.match(view([row({ name: 'a"<b' })]), /aria-label="Send \/flow-next to a&quot;&lt;b"/);
});

test('two repos give two different names to the same command', () => {
  const html = view([row(), row({ id: 'r2', name: 'repo-panel' })]);
  assert.match(html, /aria-label="Send \/flow-next to upen-erp"/);
  assert.match(html, /aria-label="Send \/flow-next to repo-panel"/);
});

test('the card buttons of the board (/flow-* and Fix CI) carry the repo in their accessible name', () => {
  const piBtn = page(true)('piBtn');
  assert.match(piBtn({ id: 'r1', name: 'upen-erp' }, 'flow-ship'), /data-cmd="flow-ship"[^>]*aria-label="Send \/flow-ship to upen-erp"/);
  assert.match(piBtn({ id: 'r1', name: 'upen-erp' }, 'fix-pr', 'Fix CI', { pr: 7 }), /aria-label="Send Fix CI to upen-erp"/);
  assert.doesNotMatch(page(false)('piBtn')({ id: 'r1', name: 'upen-erp' }, 'flow-ship'), /aria-label/);
});

test('the chat buttons name the repo when the page passes it, and keep the old markup when it does not', () => {
  const menu = { items: [{ cmd: 'flow-ship', label: '/flow-ship', available: true, why: '' }] };
  assert.match(R.actionButtonsHtml(menu, 'r1', { name: 'upen-erp' }), /data-cmd="flow-ship"[^>]*aria-label="Send \/flow-ship to upen-erp"/);
  assert.doesNotMatch(R.actionButtonsHtml(menu, 'r1', {}), /aria-label/);
});
