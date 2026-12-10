'use strict';
// RP311: a needs-input or blocked note left in .panel/state.json by a session that already ended (the RPC host says
// `closed`) is shown as data, never as a call to action: queueFlags gives no `waiting`, the Summary row gives no
// `Check` action and the card's state line keeps the text with a gray dot. A live or unknown session keeps it as before.
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../public/view.js');
const { summarize } = require('../server/summary.js');

const now = Date.parse('2026-12-10T12:00:00Z');
const note = (state) => ({ available: true, state, next: 'Pick one and tell me', detail: 'why', at: '2026-12-10T08:00:00Z', stale: false });
const local = { branch: 'main', files: [], ahead: 0, behind: 0, base: 'main' };

test('queueFlags: a note of an ended session gives no waiting', () => {
  for (const s of ['needs-input', 'blocked']) assert.deepEqual(V.queueFlags(local, note(s), null, { now, session: 'closed' }), {}, s);
});

test('queueFlags: a live or unknown session keeps the note as waiting', () => {
  for (const session of ['idle', 'busy', 'starting', 'asking', undefined]) {
    assert.deepEqual(V.queueFlags(local, note('needs-input'), null, { now, session }).waiting, { state: 'needs-input', next: 'Pick one and tell me' }, String(session));
  }
});

test('queueFlags: an asking verdict still waits after the session closed', () => {
  assert.equal(V.queueFlags(local, note('blocked'), { asking: true }, { now, session: 'closed' }).waiting.state, 'needs-input');
});

const facts = (over = {}) => ({
  repo: { id: 'r1', name: 'repo-one', group: 'G', room: null },
  local, prs: { prs: [], stale: null }, roadmap: { available: false, reason: 'missing' },
  state: note('needs-input'), session: 'closed', last: null, now, ...over,
});

test('summary: an ended session gives no Check action and does not count as needing you for the note', () => {
  const row = summarize(facts());
  assert.equal(row.action, null);
  assert.equal(row.session.state, 'none');
});

test('summary: a free session keeps the waiting action of the note', () => {
  assert.equal(summarize(facts({ session: 'idle' })).action.kind, 'waiting');
});

test('stateLine: the note of an ended session keeps its text with a gray dot', () => {
  for (const s of ['needs-input', 'blocked']) {
    const l = V.stateLine(note(s), { now, session: 'closed' });
    assert.equal(l.kind, 'current', s);
    assert.equal(l.dot, 'gray', s);
    assert.equal(l.text, 'Pick one and tell me', s);
    assert.match(l.title, /already ended/, s);
  }
});

test('stateLine: a live session, or another state, keeps its own dot', () => {
  assert.equal(V.stateLine(note('needs-input'), { now, session: 'idle' }).dot, 'blue');
  assert.equal(V.stateLine(note('blocked'), { now }).dot, 'red');
  assert.equal(V.stateLine(note('ready-to-commit'), { now, session: 'closed' }).dot, 'green');
});

// Decisions of the person (2026-12-10, after the independent verification): the note of an ended session does not hold
// /flow-ship, and the Summary card shows it as a gray line without a button.
const dirty = { ...local, branch: 'x', files: [{ path: 'a' }] };

test('flowButtons: the note of an ended session does not hold /flow-ship', () => {
  const cmds = (session) => V.flowButtons(dirty, { prs: [], stale: null }, note('needs-input'), { now, session }).map((b) => b.cmd);
  assert.deepEqual(cmds('closed'), ['flow-ship']);
  assert.deepEqual(cmds('idle'), []);
  assert.deepEqual(cmds(undefined), []);
});

test('commitOverrideItem: no "Show /flow-ship anyway" for the note of an ended session', () => {
  assert.equal(V.commitOverrideItem(note('blocked'), { now, session: 'closed' }), null);
  assert.equal(V.commitOverrideItem(note('blocked'), { now, session: 'idle' }).act, 'show-commit');
});

test('summary: a dirty repo with the note of an ended session offers deliver', () => {
  assert.equal(summarize(facts({ local: dirty })).action.kind, 'deliver');
});

test('endedNote: the text of a needs-input or blocked note only when the session ended', () => {
  assert.equal(V.endedSessionNote(note('needs-input'), { now, session: 'closed' }), 'Pick one and tell me');
  assert.equal(V.endedSessionNote(note('blocked'), { now, session: 'closed' }), 'Pick one and tell me');
  for (const session of ['idle', 'asking', undefined]) assert.equal(V.endedSessionNote(note('needs-input'), { now, session }), '', String(session));
  assert.equal(V.endedSessionNote(note('ready-to-commit'), { now, session: 'closed' }), '');
  assert.equal(V.endedSessionNote({ ...note('needs-input'), stale: true }, { now, session: 'closed' }), '');
  assert.equal(V.endedSessionNote(null, { now, session: 'closed' }), '');
});

test('resumen: the card of an ended session shows the note without a Check button', () => {
  const R = require('../public/resumen.js');
  const html = R.summaryView({ rows: [summarize(facts())], rooms: [] }, { now, sending: {}, busy: {}, flowFor: () => null, noteFor: () => 'Pick one <b>' });
  assert.doesNotMatch(html, /data-kind="waiting"/);
  assert.match(html, /Pick one &lt;b&gt;/);
});
