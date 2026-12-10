'use strict';
// P8d: the card of each clone of one repository shows its own lane. A clone on a task branch shows that task (`now`);
// a clone on the base shows the first free row that no other clone of the same remote has taken by its current branch.
const test = require('node:test');
const assert = require('node:assert/strict');

const lib = require('../lib.js');
const { summarize, siblingBranches } = require('../server/summary.js');

const unit = (id, estado = 'Pendiente', extra = {}) => ({ id, entrega: `deliver ${id}`, resultadoVisible: `see ${id}`, dependsOn: [], externalDeps: [], estado, ...extra });
const rows = [unit('A', 'Completada'), unit('B'), unit('C'), unit('D')];

test('normalizeRemote: https, scp-like and ssh forms of one remote are the same key; nothing usable is null', () => {
  for (const url of ['https://github.com/Owner/Repo.git', 'git@github.com:owner/repo', 'ssh://git@github.com/owner/repo.git', 'https://user@github.com/owner/repo/', ' https://GitHub.com/owner/repo.git\n']) {
    assert.equal(lib.normalizeRemote(url), 'github.com/owner/repo', url);
  }
  assert.notEqual(lib.normalizeRemote('https://github.com/owner/other'), 'github.com/owner/repo');
  for (const bad of [null, undefined, '', '   ']) assert.equal(lib.normalizeRemote(bad), null);
});

test('cardNext: a clone on a task branch shows that task as now; next is the first free row after it', () => {
  const r = lib.cardNext(rows, { C: { state: 'En curso', via: 'branch' } }, { current: 'feat/c-lane' });
  assert.equal(r.now && r.now.id, 'C');
  assert.equal(r.next && r.next.id, 'B');
});

test('cardNext: a row taken by another clone is skipped; the clone shows the next free one', () => {
  const r = lib.cardNext(rows, {}, { current: 'main', siblingBranches: ['feat/B-work', 'main'] });
  assert.equal(r.now, null);
  assert.equal(r.next && r.next.id, 'C');
});

test('cardNext: without clones nor a task branch it is the same row as nextUnit', () => {
  const r = lib.cardNext(rows, {}, { current: 'main' });
  assert.equal(r.now, null);
  assert.equal(r.next, lib.nextUnit(rows, {}));
});

test('cardNext: a branch of a closed row is not a task in progress', () => {
  const r = lib.cardNext(rows, {}, { current: 'feat/A-old' });
  assert.equal(r.now, null);
  assert.equal(r.next && r.next.id, 'B');
});

test('siblingBranches: only clones of the same remote count, never the repo itself nor a repo without a remote', () => {
  const m = siblingBranches([
    { id: 'one', origin: 'github.com/o/r', branch: 'main' },
    { id: 'two', origin: 'github.com/o/r', branch: 'feat/B' },
    { id: 'other', origin: 'github.com/o/x', branch: 'feat/C' },
    { id: 'lost', origin: null, branch: 'feat/D' },
    { id: 'lost2', origin: null, branch: 'feat/A' },
  ]);
  assert.deepEqual(m.get('one'), ['feat/B']);
  assert.deepEqual(m.get('two'), ['main']);
  assert.deepEqual(m.get('other'), []);
  assert.deepEqual(m.get('lost'), []);
});

const facts = (over = {}) => ({
  repo: { id: 'r1', name: 'repo-one', group: 'G', room: null },
  local: { branch: 'main', files: [], ahead: 0, behind: 0, base: 'main' },
  prs: { prs: [], stale: null },
  roadmap: { available: true, rows, derived: {}, next: rows[1] },
  state: { available: false },
  session: 'closed',
  last: { at: '2026-12-10T10:00:00Z', what: 'a subject' },
  now: Date.parse('2026-12-10T12:00:00Z'),
  ...over,
});

test('summary row: a sibling on B moves next to C; the start action follows it', () => {
  const row = summarize(facts({ siblings: ['feat/B-work'] }));
  assert.equal(row.now, null);
  assert.equal(row.next.id, 'C');
  assert.equal(row.action && row.action.kind, 'start');
  assert.match(row.action.label, /Start C/);
});

test('summary row: on a task branch the row carries now with that task', () => {
  const row = summarize(facts({ local: { branch: 'feat/D-x', files: [], ahead: 0, behind: 0, base: 'main' }, roadmap: { available: true, rows, derived: { D: { state: 'En curso', via: 'branch' } }, next: rows[1] } }));
  assert.deepEqual(row.now, { id: 'D', entrega: 'deliver D', resultadoVisible: 'see D' });
  assert.equal(row.next.id, 'B');
});

test('summary row: with no clones the next of the roadmap is kept as it was', () => {
  const row = summarize(facts({ roadmap: { available: true, rows, derived: {}, next: rows[2] } }));
  assert.equal(row.now, null);
  assert.equal(row.next.id, 'C');
});
