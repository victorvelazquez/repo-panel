'use strict';
// RP297a: the report of the automatic period, folded from autopilot-log.jsonl without a model, and «confirm» of a provisional decision, which only
// marks it as seen in the log (nothing is sent to any session).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-rp297a-'));
process.env.REPO_PANEL_CONFIG = path.join(dir, 'config.json');

const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../lib.js');
const ap = require('../server/autopilot.js');

const LOG = path.join(dir, 'autopilot-log.jsonl');
const e = (at, event, extra = {}) => ({ at: `2026-12-03T10:${String(at).padStart(2, '0')}:00.000Z`, repo: 'r1', event, ...extra });
const PROV = { unit: 'T2', requestId: 'q1', question: '[reversible] Name?', options: ['a (Recomendada)', 'b'], answer: 'a (Recomendada)', after: 'auto-nowait' };

test('no entries of the repo: no period, and every list empty', () => {
  const r = lib.autopilotReport([{ ...e(1, 'mode', { mode: 'auto' }), repo: 'other' }], 'r1');
  assert.deepEqual(r, { period: null, taken: [], prs: [], provisional: [], parked: [], stops: [], errors: [], usage: [] });
});

test('only the last period counts: an earlier one turned off stays out, and a period with no off is open', () => {
  const entries = [
    e(1, 'mode', { mode: 'auto' }), e(2, 'sent', { key: 'flow-next', unit: 'OLD' }), e(3, 'mode', { mode: 'off' }),
    e(4, 'mode', { mode: 'auto-nowait' }), e(5, 'mode', { mode: 'auto' }), e(6, 'sent', { key: 'flow-next', unit: 'T1' }),
  ];
  const r = lib.autopilotReport(entries, 'r1');
  assert.deepEqual(r.period, { from: e(4, 'x').at, to: null, open: true, mode: 'auto' });
  assert.deepEqual(r.taken, ['T1']);
  const closed = lib.autopilotReport([...entries, e(7, 'mode', { mode: 'off' }), e(8, 'sent', { key: 'flow-next', unit: 'AFTER' })], 'r1');
  assert.deepEqual(closed.period, { from: e(4, 'x').at, to: e(7, 'x').at, open: false, mode: 'off' });
  assert.deepEqual(closed.taken, ['T1']);
});

test('a log written before the mode was logged: the period starts at its first entry', () => {
  const r = lib.autopilotReport([e(1, 'sent', { key: 'flow-next', unit: 'T1' })], 'r1');
  assert.deepEqual(r.period, { from: e(1, 'x').at, to: null, open: true, mode: null });
});

test('each kind of entry lands in its list; error texts never reach the report; other repos and broken entries are skipped', () => {
  const entries = [
    e(1, 'mode', { mode: 'auto' }), null, 'text', { ...e(2, 'sent', { key: 'flow-next', unit: 'X' }), repo: 'r2' },
    e(3, 'sent', { key: 'flow-next', unit: 'T1' }), e(4, 'sent', { key: 'flow-ship', unit: 'T1' }), e(5, 'pr', { unit: 'T1', pr: 7 }), e(6, 'merged', { unit: 'T1', pr: 7 }),
    e(7, 'sent', { key: 'flow-next', unit: 'T2' }), e(8, 'provisional', PROV), e(9, 'pr', { unit: 'T2', pr: 8 }), e(10, 'parked', { unit: 'T2', pr: 8, reason: 'hold' }),
    e(11, 'usage-wait', { unit: 'T3', phase: 'pick', percent: 91, resetsAt: '2026-12-03T13:00:00.000Z' }), e(12, 'usage-resume', { unit: 'T3', phase: 'pick' }),
    e(13, 'merge-error', { unit: 'T3', pr: 9, error: 'token ghp_secret' }), e(14, 'paused', { unit: 'T3', pr: 9, reason: 'merge-failed' }),
  ];
  const r = lib.autopilotReport(entries, 'r1');
  assert.deepEqual(r.taken, ['T1', 'T2']);
  assert.deepEqual(r.prs, [{ pr: 7, unit: 'T1', merged: true }, { pr: 8, unit: 'T2', merged: false }]);
  assert.deepEqual(r.provisional, [{ at: e(8, 'x').at, unit: 'T2', requestId: 'q1', question: PROV.question, options: PROV.options, answer: PROV.answer, seen: false, reverted: null }]);
  assert.deepEqual(r.parked, [{ unit: 'T2', pr: 8, reason: 'hold' }]);
  assert.deepEqual(r.usage, [{ at: e(11, 'x').at, percent: 91, resetsAt: '2026-12-03T13:00:00.000Z', resumedAt: e(12, 'x').at }]);
  assert.deepEqual(r.errors, [{ at: e(13, 'x').at, event: 'merge-error', unit: 'T3' }]);
  assert.deepEqual(r.stops, [{ at: e(14, 'x').at, unit: 'T3', reason: 'merge-failed' }]);
  assert.ok(!JSON.stringify(r).includes('ghp_secret'));
});

test('a seen entry marks its provisional decision, even after the period ended', () => {
  const entries = [e(1, 'mode', { mode: 'auto' }), e(2, 'provisional', PROV), e(3, 'mode', { mode: 'off' }), e(4, 'seen', { requestId: 'q1' })];
  assert.equal(lib.autopilotReport(entries, 'r1').provisional[0].seen, true);
});

function writeConfig() {
  fs.writeFileSync(process.env.REPO_PANEL_CONFIG, JSON.stringify({ groups: [{ name: 'g', repos: [{ path: 'C:\\dev\\a' }] }] }));
  fs.rmSync(LOG, { force: true });
}
const ID = lib.repoId('C:\\dev\\a');
const lines = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

test('setting the mode writes a mode entry; a refused mode writes none', async () => {
  writeConfig();
  await ap.setModeChecked(ID, 'off', undefined, () => ({ ready: true }));
  await assert.rejects(ap.setModeChecked(ID, 'auto', undefined, () => ({ ready: false, missing: ['x'] })), (err) => err.status === 409);
  await ap.setModeChecked(ID, 'auto', undefined, () => ({ ready: true }));
  assert.deepEqual(lines().map((l) => [l.repo, l.event, l.mode]), [[ID, 'mode', 'off'], [ID, 'mode', 'auto']]);
});

test('reportFor reads the log of one repo and skips broken lines', () => {
  writeConfig();
  fs.writeFileSync(LOG, `${JSON.stringify({ ...e(1, 'mode', { mode: 'auto' }), repo: ID })}\n{broken\n${JSON.stringify({ ...e(2, 'sent', { key: 'flow-next', unit: 'T1' }), repo: ID })}\n`);
  const r = ap.reportFor(ID);
  assert.equal(r.period.mode, 'auto');
  assert.deepEqual(r.taken, ['T1']);
  assert.throws(() => ap.reportFor('nope'), (err) => err.status === 404);
});

test('markSeen: only a provisional decision of that repo, once; anything else is refused and the log does not change', () => {
  writeConfig();
  fs.writeFileSync(LOG, `${JSON.stringify({ ...e(1, 'provisional', PROV), repo: ID })}\n${JSON.stringify({ ...e(2, 'provisional', { ...PROV, requestId: 'q2' }), repo: 'other' })}\n`);
  const before = fs.readFileSync(LOG, 'utf8');
  assert.throws(() => ap.markSeen(ID, 'q2'), (err) => err.status === 404);
  assert.throws(() => ap.markSeen(ID, 'missing'), (err) => err.status === 404);
  assert.throws(() => ap.markSeen(ID, 42), (err) => err.status === 400);
  assert.throws(() => ap.markSeen('nope', 'q1'), (err) => err.status === 404);
  assert.equal(fs.readFileSync(LOG, 'utf8'), before);
  ap.markSeen(ID, 'q1');
  assert.throws(() => ap.markSeen(ID, 'q1'), (err) => err.status === 409);
  assert.deepEqual(lines().slice(2).map((l) => [l.repo, l.event, l.requestId]), [[ID, 'seen', 'q1']]);
  assert.equal(ap.reportFor(ID).provisional[0].seen, true);
});
