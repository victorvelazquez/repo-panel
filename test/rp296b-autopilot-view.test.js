'use strict';
// RP296b: what the page says about the autopilot of a repo, from what GET /api/autopilot gives ({ mode, hold, phase, unit, pr, paused, parked }).
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/resumen.js');

test('autopilotView: a missing, unknown or off mode is off and says nothing', () => {
  for (const a of [null, undefined, 7, 'auto', [], {}, { mode: 'off', phase: 'ci', paused: 'no-row' }, { mode: 'yolo' }]) {
    const v = R.autopilotView(a);
    assert.equal(v.mode, 'off');
    assert.equal(v.on, false);
    assert.equal(v.paused, false);
    assert.equal(v.line, '');
  }
});

test('autopilotView: a running autopilot names its mode and what it is doing', () => {
  assert.deepEqual(R.autopilotView({ mode: 'auto', phase: 'pick', unit: null, pr: null, paused: null, parked: [] }), { mode: 'auto', on: true, paused: false, label: 'Auto', line: 'Autopilot Auto: picking the next row' });
  assert.equal(R.autopilotView({ mode: 'auto-nowait', phase: 'next', unit: 'RP12' }).line, 'Autopilot Auto, no wait: working on RP12');
  assert.equal(R.autopilotView({ mode: 'auto', phase: 'ship', unit: 'RP12' }).line, 'Autopilot Auto: delivering RP12');
  assert.equal(R.autopilotView({ mode: 'auto', phase: 'ci', unit: 'RP12', pr: 41 }).line, 'Autopilot Auto: waiting for the CI of #41 (RP12)');
  assert.equal(R.autopilotView({ mode: 'auto', phase: 'fix', unit: 'RP12', pr: 41 }).line, 'Autopilot Auto: fixing the CI of #41 (RP12)');
  assert.equal(R.autopilotView({ mode: 'auto', phase: 'base', unit: 'RP12' }).line, 'Autopilot Auto: back to the base branch');
  assert.equal(R.autopilotView({ mode: 'auto', phase: null }).line, 'Autopilot Auto: starting');
});

test('autopilotView: a pause says it is paused and why, in words; an unknown reason is said as it came', () => {
  const v = R.autopilotView({ mode: 'auto', phase: 'ci', unit: 'RP12', pr: 41, paused: 'ci-failed-twice' });
  assert.equal(v.paused, true);
  assert.equal(v.on, true);
  assert.equal(v.line, 'Autopilot paused: the CI failed twice (RP12). Choose a mode again to resume');
  assert.equal(R.autopilotView({ mode: 'auto', paused: 'no-row' }).line, 'Autopilot paused: no row is ready. Choose a mode again to resume');
  assert.equal(R.autopilotView({ mode: 'auto', paused: 'turn-weird' }).line, 'Autopilot paused: turn-weird. Choose a mode again to resume');
});

test('autopilotView: the PRs it left open for the person are counted', () => {
  assert.equal(R.autopilotView({ mode: 'auto', phase: 'pick', parked: [{ unit: 'RP9', pr: 40 }] }).line, 'Autopilot Auto: picking the next row · 1 PR left open for you');
  assert.equal(R.autopilotView({ mode: 'auto', phase: 'pick', parked: ['RP9', 'RP10'] }).line, 'Autopilot Auto: picking the next row · 2 PRs left open for you');
});
