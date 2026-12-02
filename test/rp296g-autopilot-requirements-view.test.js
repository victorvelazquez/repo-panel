'use strict';
// RP296g: what the page says about the autopilot requirements of a repo (GET /api/autopilot/requirements) and how they hold the switch.
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/resumen.js');

const loaded = (results, extra = {}) => ({ state: 'loaded', data: { available: true, ready: results.every((r) => r.level !== 'required' || r.status === 'pass'), results, ...extra } });
const PILOTO = { id: 'piloto-block', title: "Panel 'piloto' block in AGENTS.md", level: 'required', status: 'fail' };
const HOLD = { id: 'autopilot-hold', title: 'Hold list chosen by the person', level: 'recommended', status: 'fail' };
const TABLE = { id: 'roadmap-table', title: 'Roadmap units table without errors', level: 'required', status: 'pass' };

test('rp296g-f: autopilotReqView says what is missing and whether the agent can do something about it', () => {
  const v = R.autopilotReqView(loaded([TABLE, PILOTO, HOLD]));
  assert.equal(v.state, 'missing');
  assert.deepEqual(v.open.map((r) => r.id), ['piloto-block', 'autopilot-hold']);
  assert.equal(v.canPut, true);
  assert.equal(v.blocked, "This repo does not meet the autopilot requirements: Panel 'piloto' block in AGENTS.md. See Conformity");
});

test('rp296g-g: only the hold list open: ready, nothing for the agent, the switch is free', () => {
  const v = R.autopilotReqView(loaded([TABLE, HOLD]));
  assert.equal(v.state, 'ready');
  assert.equal(v.canPut, false);
  assert.equal(v.blocked, '');
});

test('rp296g-h: loading holds nothing; a failed or unavailable read holds the switch with its reason', () => {
  for (const e of [undefined, null, { state: 'loading' }]) assert.deepEqual(R.autopilotReqView(e), { state: 'loading', open: [], canPut: false, blocked: '' });
  for (const e of [{ state: 'failed' }, { state: 'loaded', data: { available: false, results: [] } }, { state: 'loaded', data: null }]) {
    const v = R.autopilotReqView(e);
    assert.equal(v.state, 'failed');
    assert.equal(v.canPut, false);
    assert.equal(v.blocked, 'The autopilot requirements could not be read');
  }
});

test('rp296g-i: the switch disables only the modes that turn it on, with the reason; Manual always works', () => {
  const why = R.autopilotReqView(loaded([PILOTO])).blocked;
  assert.deepEqual(R.autopilotModes({ mode: 'off' }, false, why), [
    { mode: 'off', label: 'Manual', pressed: true, disabled: false, title: '' },
    { mode: 'auto', label: 'Auto', pressed: false, disabled: true, title: why },
    { mode: 'auto-nowait', label: 'Auto, no wait', pressed: false, disabled: true, title: why },
  ]);
  assert.deepEqual(R.autopilotModes({ mode: 'auto' }, false, '').map((m) => [m.pressed, m.disabled]), [[false, false], [true, false], [false, false]]);
  assert.deepEqual(R.autopilotModes({ mode: 'auto' }, true, why).map((m) => m.disabled), [true, true, true]);
});

test('rp296g-j: the requirements pause reads in words', () => {
  assert.equal(R.autopilotView({ mode: 'auto', paused: 'requirements' }).line, 'Autopilot paused: the repo no longer meets the autopilot requirements (see Conformity). Choose a mode again to resume');
});
