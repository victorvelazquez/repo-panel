'use strict';
// P6: a strong notice when the cards are stale. One pure rule decides whether the data is old and says how old: the Summary failed (its age
// counts from the last good Summary) or the server has been silent for more than 90 s while the page is visible (RP181; its age counts from
// the last answer). The page turns it into a red notice with Refresh and a dimmed list.
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../public/view.js');

const NOW = 10_000_000;
const MIN = 60_000;
const base = { now: NOW, aliveAt: NOW, visibleAt: 0, hidden: false, failed: false, summaryAt: NOW };

test('fresh data: no notice', () => {
  assert.equal(V.staleNotice(base), null);
  assert.equal(V.staleNotice({ ...base, aliveAt: NOW - 90_000 }), null, 'exactly 90 s is not yet');
});

test('a silent server for more than 90 s: stale, aged from the last answer', () => {
  assert.deepEqual(V.staleNotice({ ...base, aliveAt: NOW - 4 * MIN - 10_000 }), { text: 'Not updating · last data 4 min ago' });
  assert.deepEqual(V.staleNotice({ ...base, aliveAt: NOW - 91_000 }), { text: 'Not updating · last data 1 min ago' });
  assert.deepEqual(V.staleNotice({ ...base, aliveAt: NOW - 125 * MIN }), { text: 'Not updating · last data 2 h ago' });
});

test('a failed Summary: stale at once, aged from the last good Summary', () => {
  assert.deepEqual(V.staleNotice({ ...base, failed: true, summaryAt: NOW - 3 * MIN }), { text: 'Not updating · last data 3 min ago' });
  assert.deepEqual(V.staleNotice({ ...base, failed: true, summaryAt: NOW - 20_000 }), { text: 'Not updating · last data less than a minute ago' });
  assert.deepEqual(V.staleNotice({ ...base, failed: true, summaryAt: null }), { text: 'Not updating · no data yet' });
});

test('a page nobody sees, or one that just came back, says nothing', () => {
  assert.equal(V.staleNotice({ ...base, aliveAt: NOW - 5 * MIN, hidden: true }), null);
  assert.equal(V.staleNotice({ ...base, failed: true, hidden: true }), null);
  assert.equal(V.staleNotice({ ...base, aliveAt: NOW - 5 * MIN, visibleAt: NOW - 5_000 }), null);
});

test('values that are not times never raise the notice', () => {
  assert.equal(V.staleNotice(null), null);
  assert.equal(V.staleNotice(), null);
  assert.equal(V.staleNotice({ ...base, now: NaN, failed: true }), null);
});
