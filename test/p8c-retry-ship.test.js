'use strict';
// P8c (RP-2): a /flow-ship cut in its commit leaves files uncommitted, and the session usually leaves a needs-input or blocked note.
// The card, the Summary row and the chat must still offer «Retry /flow-ship», held by the same live-session rules as any delivery button.

const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../public/view.js');
const R = require('../public/resumen.js');

const NOW = Date.parse('2026-12-10T12:00:00Z');
const FILES = [{ path: 'a.js', status: 'M', added: 1, deleted: 0 }];
const local = (o = {}) => ({ files: FILES, stagedCount: 0, branch: 'feat/x', base: 'main', ahead: 0, behind: 0, head: 'abc', noUpstream: false, lastChangeMs: 0, ...o });
const open = () => ({ prs: [], stale: null });
const declared = (state) => ({ available: true, state, next: 'x', detail: null, at: new Date(NOW - 60000).toISOString(), stale: false, reason: null });
const buttons = (st, ctx) => V.flowButtons(local(), open(), st, { now: NOW, session: 'idle', ...ctx });

test('a cut /flow-ship whose session left needs-input or blocked still offers Retry /flow-ship, marked as a retry', () => {
  for (const state of ['needs-input', 'blocked']) {
    assert.deepEqual(buttons(declared(state), { retry: true }), [{ cmd: 'flow-ship', label: 'Retry /flow-ship', retry: true }], state);
    assert.deepEqual(V.flowButtons(local({ stagedCount: 1 }), open(), declared(state), { now: NOW, session: 'idle', retry: true }).map((b) => [b.cmd, b.label, b.retry]), [['flow-ship-unstage', 'Retry /flow-ship --unstage', true]], state);
  }
});

test('abuse: without a failed /flow-ship a needs-input or blocked note still hides it; a declared working hides even a retry; a live session holds it', () => {
  for (const state of ['needs-input', 'blocked']) assert.deepEqual(buttons(declared(state), {}), [], state);
  assert.deepEqual(buttons(declared('working'), { retry: true }), []);
  for (const [session, reason] of [['asking', 'waiting for your answer in the session'], ['busy', 'the session is still working']]) {
    assert.deepEqual(buttons(declared('needs-input'), { retry: true, session }), [{ cmd: 'flow-ship', label: 'Retry /flow-ship', retry: true, disabled: true, reason }], session);
  }
  assert.deepEqual(buttons({}, {}), [{ cmd: 'flow-ship', label: '/flow-ship' }], 'a first /flow-ship is not marked as a retry');
});

test('abuse: a retry stays held while a command runs, jobs run, files just changed or /flow-ship is not loaded', () => {
  const st = declared('needs-input');
  for (const [ctx, why] of [[{ running: { cmd: 'flow-pr', label: 'x' } }, /Running \/flow-pr/], [{ jobs: 2 }, /^2 background jobs are running$/], [{ missing: ['flow-ship'] }, /not loaded/]]) {
    const [b] = buttons(st, { retry: true, ...ctx });
    assert.equal(b.disabled, true, JSON.stringify(ctx));
    assert.match(b.reason, why);
  }
  const [quiet] = V.flowButtons(local({ lastChangeMs: NOW - 1000 }), open(), st, { now: NOW, session: 'idle', retry: true });
  assert.deepEqual([quiet.disabled, quiet.reason], [true, 'files changed a few seconds ago']);
});

const RETRY = { cmd: 'flow-ship', label: 'Retry /flow-ship', retry: true };
const shipSlot = (kind, flow) => R.actionMenu({ id: 'r1', next: null, action: { kind, label: 'x' } }, { live: 'free', changes: { files: 1 }, flow }).items[1];

test('the chat offers Retry /flow-ship even when the server row says waiting or manual', () => {
  for (const kind of ['waiting', 'manual']) assert.deepEqual(shipSlot(kind, RETRY), { cmd: 'flow-ship', label: 'Retry /flow-ship', available: true, why: '' }, kind);
  assert.equal(shipSlot('waiting', { ...RETRY, disabled: true, reason: 'the session is still working' }).available, false);
});

test('abuse: the chat does not take a non-retry flow button for a waiting or manual row', () => {
  for (const flow of [{ cmd: 'flow-ship', label: '/flow-ship' }, null]) {
    assert.deepEqual(shipSlot('waiting', flow), { cmd: 'flow-ship', label: '/flow-ship', available: false, why: 'No changes to commit' });
  }
});

const row = (kind) => ({
  id: 'r1', name: 'alpha', group: 'G1', room: null, branch: 'feat/x', progress: { total: 1, completada: 0, enRevision: 0, bloqueada: 0, pendiente: 1, enCurso: 0 },
  session: { state: 'free' }, next: null, blocking: [], lastMovement: null, action: { kind, label: 'Pick one' }, error: null,
});
const card = (kind, flow) => R.summaryView({ rows: [row(kind)], counts: { working: 0, waiting: 0, blocked: 0, idle: 0 }, attention: [], generatedAt: '2026-12-10T12:00:00Z' },
  { now: NOW, scope: { kind: 'all' }, rooms: [], flowFor: () => flow, holdFor: () => '' });

test('the Summary card offers Retry /flow-ship instead of Check or Fix after a cut /flow-ship', () => {
  for (const kind of ['waiting', 'manual']) {
    const html = card(kind, RETRY);
    assert.match(html, /<button class="primary" data-act="pi" data-id="r1" data-cmd="flow-ship"[^>]*aria-label="Send Retry \/flow-ship to alpha">Retry \/flow-ship<\/button>/, kind);
    assert.doesNotMatch(html, /<button[^>]*data-act="chat-open"/, kind);
  }
});

test('abuse: the Summary card keeps Check, Fix and Answer without a retry, and Answer wins over a retry', () => {
  assert.match(card('waiting', null), /data-act="chat-open"[^>]*>Check</);
  assert.match(card('manual', { cmd: 'flow-ship', label: '/flow-ship' }), /data-act="chat-open"[^>]*>Fix</);
  const answer = card('answer', RETRY);
  assert.match(answer, /data-act="chat-open"[^>]*>Answer</);
  assert.doesNotMatch(answer, /data-cmd="flow-ship"/);
});
