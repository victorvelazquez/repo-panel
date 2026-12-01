'use strict';
// RP299: Pending in the Tasks tab follows the order in which `siguiente` takes the rows when each one is merged before the next is asked for:
// take the first Pendiente row whose table dependencies are done, count it as done and repeat. A row that waits for another one keeps its
// place in that sequence and says «after X»; the rows that can never be taken (they depend on a Bloqueada row or on a cycle) go last, with why.
const test = require('node:test');
const assert = require('node:assert/strict');
const { pendingSequence } = require('../lib.js');

const row = (id, estado, dependsOn = []) => ({ id, estado, dependsOn });
const ids = (seq) => seq.map((s) => s.id);

test('a row that waits for a later pending row is taken right after it, in its place of the sequence, with «after»', () => {
  const seq = pendingSequence([row('A', 'Completada'), row('X', 'Pendiente', ['Y']), row('Y', 'Pendiente'), row('Z', 'Pendiente', ['A'])]);
  assert.deepEqual(seq, [{ id: 'Y', after: [], stuck: [] }, { id: 'X', after: ['Y'], stuck: [] }, { id: 'Z', after: [], stuck: [] }]);
});

test('the rows already in progress (En curso in the file or a derived state) count as merged first and are not in the sequence', () => {
  const rows = [row('P', 'Pendiente', ['C']), row('C', 'En curso'), row('D', 'Pendiente'), row('Q', 'Pendiente', ['D']), row('R', 'Pendiente')];
  const seq = pendingSequence(rows, { D: { state: 'Lista' } });
  assert.deepEqual(ids(seq), ['P', 'Q', 'R']);
  assert.deepEqual(seq[0].after, ['C']);
  assert.deepEqual(seq[1].after, ['D']);
});

test('rows that can never be taken go last, each with the dependencies that hold it: a Bloqueada row, a stuck row or a cycle', () => {
  const rows = [
    row('S1', 'Pendiente', ['B']), row('S2', 'Pendiente', ['S1']), row('K1', 'Pendiente', ['K2']), row('K2', 'Pendiente', ['K1']),
    row('B', 'Bloqueada'), row('OK', 'Pendiente', ['B2']), row('B2', 'Completada'),
  ];
  assert.deepEqual(pendingSequence(rows), [
    { id: 'OK', after: [], stuck: [] },
    { id: 'S1', after: [], stuck: ['B'] }, { id: 'S2', after: [], stuck: ['S1'] },
    { id: 'K1', after: [], stuck: ['K2'] }, { id: 'K2', after: [], stuck: ['K1'] },
  ]);
});

test('it is the order /flow-next takes: the first takeable row each time, not the free ones first', () => {
  const rows = [row('N', 'Pendiente'), row('W1', 'Pendiente', ['N']), row('F1', 'Pendiente'), row('W2', 'Pendiente', ['W1']), row('F2', 'Pendiente')];
  assert.deepEqual(ids(pendingSequence(rows)), ['N', 'W1', 'F1', 'W2', 'F2']);
});

test('it is total: odd input gives [], a repeated id counts once (the first row) and a dependency that is not a row is not waited for', () => {
  for (const bad of [undefined, null, 'x', 3, {}]) assert.deepEqual(pendingSequence(bad), []);
  const rows = [null, 7, { id: '' }, row('A', 'Pendiente', ['ghost']), row('A', 'Completada'), { id: 'B', estado: 'Pendiente' }];
  assert.deepEqual(pendingSequence(rows, 'nope'), [{ id: 'A', after: [], stuck: [] }, { id: 'B', after: [], stuck: [] }]);
});
