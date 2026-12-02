'use strict';
// RP296c: with the autopilot on, a question the agent marked reversible is answered by the server with its recommended option, at once in `auto-nowait` and
// after 45 minutes in `auto`, and the answer goes to autopilot-log.jsonl as provisional. The mark is exact and raw: a `select` whose title starts with
// `[reversible]` and whose first option, and only that one, ends with ` (Recomendada)`. Anything else (a permission, a consent, a confirm, an unmarked or
// badly marked question) stays the person's: the autopilot waits and warns once, as in RP296.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-rp296c-'));
process.env.REPO_PANEL_CONFIG = path.join(dir, 'config.json');

const test = require('node:test');
const assert = require('node:assert/strict');
const ap = require('../server/autopilot.js');
const { createRpcHost } = require('../server/rpchost.js');

test.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

const ID = 'r1';
const MIN = 60000;
const row = (id, o = {}) => ({ id, estado: 'Pendiente', dependsOn: [], notas: '', entrega: `Entrega ${id}`, resultadoVisible: `Visible ${id}`, ficha: '—', ...o });
const marked = (o = {}) => ({ requestId: 'q1', method: 'select', title: '[reversible] Which name for the helper?', options: ['rowText (Recomendada)', 'formatRow'], ...o });

// The autopilot mid-task (after /flow-next T1), with a session that asks `dialog`.
function world(o = {}) {
  const w = { mode: 'auto-nowait', state: 'idle', dialogs: [], answers: [], sends: [], notices: [], log: [], clock: 1000, ...o };
  const host = {
    stateOf: () => w.state,
    outcomeOf: () => null,
    attentionOf: () => ({ state: w.state, dialogs: w.state === 'asking' ? w.dialogs : [] }),
    answer: async (id, requestId, answer) => {
      if (w.answerFails) throw Object.assign(new Error(w.answerFails), { status: 409 });
      w.answers.push([id, requestId, answer]); w.dialogs = []; w.state = 'busy'; return { ok: true };
    },
    renew: async () => ({}),
  };
  w.ap = ap.createAutopilot({
    repos: () => (w.mode === 'off' ? [] : [{ id: ID, path: 'C:\\dev\\a', name: 'a', autopilot: { mode: w.mode, hold: [] } }]),
    host: w.hostOf ? w.hostOf(w) : host,
    send: async (repo, key, opts = {}) => { w.sends.push(opts.unit ? `${key} ${opts.unit}` : key); w.state = 'busy'; return { sent: true, confirmed: true }; },
    tree: async () => ({ current: 'main', base: 'main', dirty: false }),
    roadmap: async () => ({ available: true, rows: [row('T1')], derived: {} }),
    panelState: async () => ({ state: 'working', at: new Date(w.clock).toISOString() }),
    prs: async () => ({ prs: [] }),
    prFiles: async () => [],
    merge: async () => {},
    notify: (id, n) => w.notices.push(n.kind),
    log: (e) => w.log.push(e),
    now: () => w.clock,
  });
  w.ask = (d) => { w.dialogs = [d]; w.state = 'asking'; };
  w.started = async () => { await w.ap.tick(); w.clock += 10; };
  return w;
}
const provisional = (w) => w.log.filter((e) => e.event === 'provisional');

test('rp296c-a: in auto-nowait a marked reversible question is answered at once with the recommended option, and logged as provisional', async () => {
  const w = world();
  await w.started();
  w.ask(marked());
  await w.ap.tick();
  assert.deepEqual(w.answers, [[ID, 'q1', { value: 'rowText (Recomendada)' }]]);
  const p = provisional(w);
  assert.equal(p.length, 1);
  assert.equal(p[0].repo, ID);
  assert.equal(p[0].unit, 'T1');
  assert.equal(p[0].requestId, 'q1');
  assert.equal(p[0].question, '[reversible] Which name for the helper?');
  assert.equal(p[0].answer, 'rowText (Recomendada)');
  assert.deepEqual(p[0].options, ['rowText (Recomendada)', 'formatRow']);
  assert.equal(p[0].after, 0);
  // Nothing else reaches the session and nobody is warned: the cycle goes on.
  assert.deepEqual(w.sends, ['flow-next T1']);
  assert.deepEqual(w.notices, []);
  assert.equal(w.ap.status(ID).paused, null);
  await w.ap.tick();
  assert.equal(w.answers.length, 1);
});

test('rp296c-b (abuse): in auto it is not answered before 45 minutes; the person is warned once and can answer first', async () => {
  const w = world({ mode: 'auto' });
  await w.started();
  w.ask(marked());
  await w.ap.tick();
  assert.deepEqual(w.notices, ['autopilot-question']);
  w.clock += 45 * MIN - 1; await w.ap.tick();
  assert.deepEqual(w.answers, []);
  w.clock += 1; await w.ap.tick();
  assert.deepEqual(w.answers, [[ID, 'q1', { value: 'rowText (Recomendada)' }]]);
  assert.equal(provisional(w)[0].after, 45 * MIN);
  assert.deepEqual(w.notices, ['autopilot-question']);
});

test('rp296c-c (abuse): in auto the 45 minutes count from each question, not from the first one of the task', async () => {
  const w = world({ mode: 'auto' });
  await w.started();
  w.ask(marked());
  await w.ap.tick();
  w.clock += 10 * MIN; w.dialogs = []; w.state = 'busy'; await w.ap.tick(); // the person answered it
  w.clock += 50 * MIN; w.ask(marked({ requestId: 'q2' })); await w.ap.tick();
  assert.deepEqual(w.answers, []);
  w.clock += 45 * MIN; await w.ap.tick();
  assert.deepEqual(w.answers, [[ID, 'q2', { value: 'rowText (Recomendada)' }]]);
});

test('rp296c-c2 (abuse): in auto a question replaced by another one while the session still asks starts its own 45 minutes', async () => {
  const w = world({ mode: 'auto' });
  await w.started();
  w.ask(marked());
  await w.ap.tick();
  w.clock += 44 * MIN; w.ask(marked({ requestId: 'q2' })); await w.ap.tick();
  w.clock += 2 * MIN; await w.ap.tick();
  assert.deepEqual(w.answers, []);
  w.clock += 43 * MIN; await w.ap.tick();
  assert.deepEqual(w.answers, [[ID, 'q2', { value: 'rowText (Recomendada)' }]]);
});

const ZWSP = String.fromCharCode(0x200b);
const RLO = String.fromCharCode(0x202e);
const UNMARKED = {
  'a confirm (a consent or a permission)': marked({ method: 'confirm', options: [] }),
  'a confirm that carries marked options': marked({ method: 'confirm' }),
  'an input that carries marked options': marked({ method: 'input' }),
  'an input': marked({ method: 'input', options: [] }),
  'an editor': marked({ method: 'editor', options: [] }),
  'a select without the title mark': marked({ title: 'Which name for the helper?' }),
  'a permission whose title holds the mark later': marked({ title: 'Allow the command `echo [reversible]`?', options: ['Allow (Recomendada)', 'Deny'] }),
  'an invisible character before the mark': marked({ title: `${ZWSP}[reversible] Which name?` }),
  'an invisible character inside the mark': marked({ title: `[rever${ZWSP}sible] Which name?` }),
  'a direction mark before the mark': marked({ title: `${RLO}[reversible] Which name?` }),
  'a space before the mark': marked({ title: ' [reversible] Which name?' }),
  'another case': marked({ title: '[Reversible] Which name?' }),
  'full-width brackets': marked({ title: `${String.fromCharCode(0xff3b)}reversible${String.fromCharCode(0xff3d)} Which name?` }),
  'a word glued to the mark': marked({ title: '[reversible]Which name?' }),
  'an invisible character right after the mark': marked({ title: `[reversible] ${ZWSP}Which name?` }),
  'a direction mark right after the mark': marked({ title: `[reversible] ${RLO}Which name?` }),
  'a recommended option that shows nothing': marked({ options: [`${RLO} (Recomendada)`, 'formatRow'] }),
  'another option recommended in lower case': marked({ options: ['rowText (Recomendada)', 'formatRow (recomendada)'] }),
  'another option with the bare word': marked({ options: ['rowText (Recomendada)', 'formatRow Recomendada'] }),
  'another option with full-width brackets': marked({ options: ['rowText (Recomendada)', `formatRow ${String.fromCharCode(0xff08)}Recomendada${String.fromCharCode(0xff09)}`] }),
  'a braille blank after the mark': marked({ title: `[reversible] ${String.fromCharCode(0x2800)}` }),
  'a next line after the mark': marked({ title: `[reversible] ${String.fromCharCode(0x85)}Which?` }),
  'a lone combining mark after the mark': marked({ title: `[reversible] ${String.fromCharCode(0x301)}` }),
  'a lone surrogate after the mark': marked({ title: `[reversible] ${String.fromCharCode(0xd800)}` }),
  'a recommended label that is a braille blank': marked({ options: [`${String.fromCharCode(0x2800)} (Recomendada)`, 'formatRow'] }),
  'the recommended option second': marked({ options: ['formatRow', 'rowText (Recomendada)'] }),
  'two recommended options': marked({ options: ['rowText (Recomendada)', 'formatRow (Recomendada)'] }),
  'the recommendation not at the end': marked({ options: ['rowText (Recomendada) or not', 'formatRow'] }),
  'an invisible character after the recommendation': marked({ options: [`rowText (Recomendada)${ZWSP}`, 'formatRow'] }),
  'only the recommendation, no option': marked({ options: [' (Recomendada)', 'formatRow'] }),
  'no options': marked({ options: [] }),
  'options that are not text': marked({ options: [{ label: 'rowText (Recomendada)' }, 'formatRow'] }),
  'a title that is not text': marked({ title: ['[reversible] x'] }),
};
for (const [name, dialog] of Object.entries(UNMARKED)) {
  test(`rp296c-d (abuse): ${name} is never answered, in auto-nowait nor in auto after hours; the person is warned once`, async () => {
    for (const mode of ['auto-nowait', 'auto']) {
      const w = world({ mode });
      await w.started();
      w.ask(dialog);
      await w.ap.tick();
      w.clock += 10 * 60 * MIN; await w.ap.tick();
      assert.deepEqual(w.answers, [], mode);
      assert.deepEqual(provisional(w), [], mode);
      assert.deepEqual(w.notices, ['autopilot-question'], mode);
      assert.deepEqual(w.sends, ['flow-next T1'], mode);
    }
  });
}

test('rp296c-i (abuse): after the autopilot answers in auto, a permission that opens next is warned again', async () => {
  const w = world({ mode: 'auto' });
  await w.started();
  w.ask(marked()); await w.ap.tick();
  w.clock += 45 * MIN; await w.ap.tick();
  assert.equal(w.answers.length, 1);
  w.ask(marked({ requestId: 'p1', method: 'confirm', title: 'Allow bash?', options: [] }));
  await w.ap.tick();
  assert.deepEqual(w.notices, ['autopilot-question', 'autopilot-question']);
  assert.equal(w.answers.length, 1);
});

test('rp296c-j: a marked question in Spanish, with accents and an emoji, is answered', async () => {
  const w = world();
  await w.started();
  w.ask(marked({ title: '[reversible] ¿Qué nombre?', options: ['Ñandú 🦜 (Recomendada)', 'Árbol'] }));
  await w.ap.tick();
  assert.deepEqual(w.answers, [[ID, 'q1', { value: 'Ñandú 🦜 (Recomendada)' }]]);
});

test('rp296c-k (abuse): in auto-nowait, a permission that opens after the answer is warned once and never answered', async () => {
  const w = world();
  await w.started();
  w.ask(marked()); await w.ap.tick();
  w.ask(marked({ requestId: 'p1', title: 'Allow bash?', options: ['Allow', 'Deny'] }));
  await w.ap.tick(); w.clock += 10 * 60 * MIN; await w.ap.tick();
  assert.deepEqual(w.notices, ['autopilot-question']);
  assert.equal(w.answers.length, 1);
});

test('rp296c-l (abuse): passes that overlap answer a marked question once', async () => {
  const w = world();
  await w.started();
  w.ask(marked());
  await Promise.all([w.ap.tick(), w.ap.tick(), w.ap.tick()]);
  assert.equal(w.answers.length, 1);
});

test('rp296c-e (abuse): with two questions open, a marked one is not answered while an unmarked one waits for the person', async () => {
  const w = world();
  await w.started();
  w.dialogs = [marked({ title: 'Allow this command?', options: ['Allow', 'Deny'] }), marked({ requestId: 'q2' })]; w.state = 'asking';
  await w.ap.tick();
  assert.deepEqual(w.answers, []);
  assert.deepEqual(w.notices, ['autopilot-question']);
});

test('rp296c-f (abuse): a failed answer pauses the autopilot with answer-failed and logs it; nothing is logged as provisional', async () => {
  const w = world({ answerFails: 'That question is not waiting for an answer' });
  await w.started();
  w.ask(marked());
  await w.ap.tick();
  assert.equal(w.ap.status(ID).paused, 'answer-failed');
  assert.deepEqual(provisional(w), []);
  assert.equal(w.log.filter((e) => e.event === 'answer-error').length, 1);
  assert.deepEqual(w.notices, ['autopilot-paused']);
  w.clock += MIN; await w.ap.tick();
  assert.deepEqual(w.sends, ['flow-next T1']);
});

test('rp296c-g (abuse): with the mode off (or a host without the dialogs), a marked question is never answered', async () => {
  const off = world();
  await off.started();
  off.mode = 'off'; off.ask(marked());
  await off.ap.tick(); off.clock += 60 * MIN; await off.ap.tick();
  assert.deepEqual(off.answers, []);
  const bare = world({ hostOf: (self) => ({ stateOf: () => self.state, outcomeOf: () => null, renew: async () => ({}) }) });
  await bare.started();
  bare.ask(marked());
  await bare.ap.tick();
  assert.deepEqual(bare.notices, ['autopilot-question']);
  assert.deepEqual(provisional(bare), []);
});

test('rp296c-h: through the real host the answer reaches pi as the label of the recommended option', async () => {
  const answered = [];
  let state = 'idle';
  let pending = [];
  const createClient = () => ({
    start: async () => ({}),
    request: async (type) => (type === 'get_state' ? { sessionId: 'abcdef12-3456-7890-abcd-ef1234567890' } : {}),
    desktop: () => Promise.resolve(null),
    answerDialog: (id, a) => { if (!pending.some((d) => d.id === id)) return false; answered.push([id, a]); pending = []; state = 'busy'; return true; },
    pendingDialogs: () => pending,
    state: () => state,
    close() {},
  });
  const rpc = createRpcHost({ resolve: async () => ({ active: { id: 'gentle-shell', command: 'C:\\L\\gentle-shell\\bin\\gentle-shell.cmd' } }), repoOf: (id) => ({ id, path: 'C:\\r' }), publish: () => {}, adoptedOf: () => null, createClient, modeLog: { add: () => {} } });
  await rpc.start(ID);
  await new Promise((r) => setTimeout(r, 20));
  const w = world({ hostOf: () => rpc });
  await w.started();
  pending = [{ id: 'd7', method: 'select', title: '[reversible] Which name?', options: ['rowText (Recomendada)', 'formatRow'], message: '' }];
  state = 'asking';
  await w.ap.tick();
  assert.deepEqual(answered, [['d7', { value: 'rowText (Recomendada)' }]]);
  assert.equal(provisional(w)[0].requestId, 'd7');
});
