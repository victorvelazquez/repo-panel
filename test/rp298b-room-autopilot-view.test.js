'use strict';
// RP298b: what the page says about the autopilot of a room (its entry of /api/config) and of a member while its room drives it
// (GET /api/autopilot gives that member `room`, the name of the room whose mode it runs with).
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/resumen.js');

test('roomAutopilotView: a room without the field does not drive its members', () => {
  for (const room of [null, undefined, {}, { name: 'sala', repos: ['a'] }]) {
    const v = R.roomAutopilotView(room);
    assert.equal(v.set, false);
    assert.equal(v.on, false);
    assert.equal(v.label, 'Per member');
  }
});

test('roomAutopilotView: a room with a mode drives its members with it; a value that is not a mode counts as Manual, like the server', () => {
  assert.deepEqual(R.roomAutopilotView({ name: 'sala', autopilot: 'auto' }), { set: true, mode: 'auto', on: true, label: 'Auto', line: 'Room autopilot Auto: every member runs with it' });
  assert.equal(R.roomAutopilotView({ autopilot: 'auto-nowait' }).label, 'Auto, no wait');
  for (const bad of ['off', 'yolo', null, 3]) {
    const v = R.roomAutopilotView({ autopilot: bad });
    assert.equal(v.set, true);
    assert.equal(v.mode, 'off');
    assert.equal(v.on, false);
    assert.equal(v.label, 'Manual');
  }
});

test('roomAutopilotModes: the three modes plus Per member, which sends null and is pressed while the room drives nothing', () => {
  const unset = R.roomAutopilotModes({ name: 'sala' });
  assert.deepEqual(unset.map((m) => [m.mode, m.pressed]), [['off', false], ['auto', false], ['auto-nowait', false], [null, true]]);
  assert.equal(unset[3].disabled, true); // already per member: nothing to send
  const set = R.roomAutopilotModes({ name: 'sala', autopilot: 'auto' });
  assert.deepEqual(set.map((m) => [m.mode, m.pressed, m.disabled]), [['off', false, false], ['auto', true, false], ['auto-nowait', false, false], [null, false, false]]);
  assert.ok(R.roomAutopilotModes({ autopilot: 'auto' }, true).every((m) => m.disabled)); // busy: nothing can be sent twice
});

test('autopilotModes: a member whose room drives it cannot pick its own mode, and says where to change it', () => {
  const modes = R.autopilotModes({ mode: 'auto', room: 'sala' });
  assert.ok(modes.every((m) => m.disabled));
  assert.ok(modes.every((m) => m.title === 'Set by room sala: change it in the chat of the room'));
  assert.equal(modes.find((m) => m.pressed).mode, 'auto');
  assert.equal(R.autopilotView({ mode: 'auto', phase: 'pick', room: 'sala' }).room, 'sala');
});

test('autopilotModes: a member without a room keeps its switch as before', () => {
  const modes = R.autopilotModes({ mode: 'off' });
  assert.ok(modes.every((m) => !m.disabled && m.title === ''));
  assert.equal(Object.hasOwn(R.autopilotView({ mode: 'auto', phase: 'pick' }), 'room'), false);
});
