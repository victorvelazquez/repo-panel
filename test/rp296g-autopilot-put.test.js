'use strict';
// RP296g: «Put in conditions» of the Autopilot group asks the agent only for what it can apply: the autopilot requirements that do
// not pass, never the hold list (the person chooses it). The order is built on the server; the browser only names the scope.
const test = require('node:test');
const assert = require('node:assert/strict');
const { piSend } = require('../server/pi.js');

const REPO = { id: 'r1', path: '/tmp/r1' };
function fakeHost() {
  const sent = [];
  return { sent, status: async () => ({ state: 'idle' }), prompt: async (id, text) => { sent.push(text); return { disposition: 'started' }; } };
}
const apReqs = (results, available = true) => async () => ({ available, results, ready: false, missing: [], holdChosen: false });
const standard = async () => ({ available: true, results: [{ id: 'agents-file', status: 'fail', level: 'required' }] });
const AP = [
  { id: 'roadmap-table', status: 'pass', level: 'required' },
  { id: 'piloto-block', status: 'fail', level: 'required' },
  { id: 'autopilot-hold', status: 'fail', level: 'recommended' },
];

test('rp296g-a: the autopilot scope sends the autopilot ids that fail and never autopilot-hold', async () => {
  const host = fakeHost();
  const r = await piSend(REPO, 'put-in-conditions', host, standard, { scope: 'autopilot', autopilotReqs: apReqs(AP) });
  assert.deepEqual(r, { sent: true, confirmed: true });
  assert.equal(host.sent.length, 1);
  assert.match(host.sent[0], /apply these requirement ids: piloto-block\. /);
  assert.doesNotMatch(host.sent[0], /autopilot-hold|agents-file|roadmap-table/);
});

test('rp296g-b (abuse): only the hold list missing sends nothing and says the person chooses it', async () => {
  const host = fakeHost();
  await assert.rejects(piSend(REPO, 'put-in-conditions', host, standard, { scope: 'autopilot', autopilotReqs: apReqs([AP[0], AP[2]]) }),
    (e) => e.status === 409 && e.message === 'Nothing here for the agent: the hold list is chosen by the person, in the panel');
  assert.equal(host.sent.length, 0);
});

test('rp296g-c: autopilot requirements that cannot be read send nothing', async () => {
  const host = fakeHost();
  await assert.rejects(piSend(REPO, 'put-in-conditions', host, standard, { scope: 'autopilot', autopilotReqs: apReqs(AP, false) }),
    (e) => e.status === 409 && /could not be evaluated/.test(e.message));
  await assert.rejects(piSend(REPO, 'put-in-conditions', host, standard, { scope: 'autopilot', autopilotReqs: async () => { throw new Error('boom'); } }),
    (e) => e.status === 409 && /could not be evaluated/.test(e.message));
  assert.equal(host.sent.length, 0);
});

test('rp296g-d: the scope goes only with put-in-conditions and only as autopilot', async () => {
  const host = fakeHost();
  await assert.rejects(piSend(REPO, 'flow-commit', host, standard, { scope: 'autopilot', autopilotReqs: apReqs(AP) }), (e) => e.status === 400);
  for (const scope of ['', 'AUTOPILOT', 'room', 1, {}, null]) {
    await assert.rejects(piSend(REPO, 'put-in-conditions', host, standard, { scope, autopilotReqs: apReqs(AP) }), (e) => e.status === 400);
  }
  assert.equal(host.sent.length, 0);
});

test('rp296g-e: without the scope, Put in conditions keeps sending the standard ids only', async () => {
  const host = fakeHost();
  let asked = 0;
  await piSend(REPO, 'put-in-conditions', host, standard, { autopilotReqs: async () => { asked += 1; return { available: true, results: AP }; } });
  assert.equal(asked, 0);
  assert.match(host.sent[0], /apply these requirement ids: agents-file\. /);
});

test('rp296g-k (abuse): a duplicated or required hold never reaches the order; only the hold, duplicated, is 409', async () => {
  const H = { id: 'autopilot-hold', status: 'fail', level: 'required' };
  const host = fakeHost();
  await piSend(REPO, 'put-in-conditions', host, standard, { scope: 'autopilot', autopilotReqs: apReqs([H, H, { id: 'x', status: 'odd' }]) });
  assert.match(host.sent[0], /requirement ids: x\. /);
  assert.doesNotMatch(host.sent[0], /autopilot-hold/);
  await assert.rejects(piSend(REPO, 'put-in-conditions', host, standard, { scope: 'autopilot', autopilotReqs: apReqs([H, { ...H, level: undefined }]) }), (e) => e.status === 409);
  assert.equal(host.sent.length, 1);
});

test('rp296g-l: refusal order: unknown command before the scope, the scope 400 and the hold 409 before the session state', async () => {
  await assert.rejects(piSend(REPO, 'nope', fakeHost(), standard, { scope: 'x' }), (e) => e.status === 400 && e.message === 'Unknown command');
  const busy = { status: async () => ({ state: 'busy' }), prompt: async () => assert.fail('sent') };
  await assert.rejects(piSend(REPO, 'put-in-conditions', busy, standard, { scope: 'autopilot ' }), (e) => e.status === 400);
  await assert.rejects(piSend(REPO, 'put-in-conditions', busy, standard, { scope: 'autopilot', autopilotReqs: apReqs([{ id: 'autopilot-hold', status: 'fail' }]) }), (e) => e.status === 409 && /hold list/.test(e.message));
});

test('rp296g-m: entries without a usable id are ignored, never an empty id in the order nor a 500', async () => {
  const host = fakeHost();
  await piSend(REPO, 'put-in-conditions', host, standard, { scope: 'autopilot', autopilotReqs: apReqs([null, 7, { status: 'fail' }, { id: '', status: 'fail' }, { id: 'piloto-block', status: 'fail', level: 'required' }]) });
  assert.match(host.sent[0], /requirement ids: piloto-block\. /);
});
