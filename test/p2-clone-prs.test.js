'use strict';
// P2 (RP-9): clones of one remote list the same open PRs; each clone shows only its own. A PR whose head another clone of that remote has checked out
// belongs to that clone and leaves this one; a PR no clone has checked out stays on every clone that lists it, so nothing disappears from the board.
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../public/view.js');

const pr = (number, head) => ({ number, head, url: `https://github.com/o/erp/pull/${number}` });
const [A, B, C] = [pr(1, 'feat/a'), pr(2, 'feat/b'), pr(3, 'release-please--main')];
const clones = [
  { id: 'erp1', branch: 'feat/a', prs: [A, B, C] },
  { id: 'erp2', branch: 'feat/b', prs: [A, B, C] },
  { id: 'erp3', branch: 'main', prs: [A, B, C] },
];
const nums = (list) => list.map((p) => p.number);

test('p2-a: each clone keeps its own branch PR and drops the one another clone has checked out', () => {
  assert.deepEqual(nums(V.clonePrs('erp1', clones)), [1, 3]);
  assert.deepEqual(nums(V.clonePrs('erp2', clones)), [2, 3]);
});

test('p2-b: a clone on the base branch shows only the PRs no clone has checked out', () => {
  assert.deepEqual(nums(V.clonePrs('erp3', clones)), [3]);
});

test('p2-c: a repo with no other clone of its remote keeps every PR, as before', () => {
  const other = { id: 'web', branch: 'feat/a', prs: [pr(1, 'feat/a')].map((p) => ({ ...p, url: 'https://github.com/o/web/pull/1' })) };
  assert.deepEqual(nums(V.clonePrs('web', [...clones, other])), [1]);
  // A repo of another remote on a branch of the same name never takes a PR away.
  assert.deepEqual(nums(V.clonePrs('erp2', [...clones, { id: 'x', branch: 'feat/c', prs: [] }, { id: 'y', branch: 'feat/a', prs: null }])), [2, 3]);
});

test('p2-d: a clone whose data has not loaded yet takes nothing away, and bad input gives an empty list', () => {
  const loading = [{ id: 'erp1', branch: 'feat/a', prs: [A, B, C] }, { id: 'erp2', branch: null, prs: null }];
  assert.deepEqual(nums(V.clonePrs('erp1', loading)), [1, 2, 3]);
  assert.deepEqual(V.clonePrs('nope', clones), []);
  assert.deepEqual(V.clonePrs('erp1', null), []);
});
