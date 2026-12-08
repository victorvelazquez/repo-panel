'use strict';
// RP301: an order of the room from the CLI reaches only the session of its member. server/salaorden.js reads the feed with every member of
// sala.json (as server/ronda.js does), so a session working in a nested folder belongs to the deepest member and never to the outer one.
// Regression of the independent verification of RP287b (2026-12-08): with `outer` and `outer/inner` in sala.json and one live session in
// `inner`, `orden outer base` reached the session of `inner`.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createSalaOrders } = require('../server/salaorden.js');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp301-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
let n = 0;
const fresh = (name) => { const d = path.join(scratch, `${name}${n += 1}`); fs.mkdirSync(d, { recursive: true }); return d; };
const logLines = (dir) => {
  const f = path.join(dir, 'room-orders.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};

const BRIEF = Object.freeze({
  objective: 'Bring the member back to its base branch',
  context: 'Its PR was merged',
  readings: 'The member state',
  delivery: 'The member on its base branch',
  limits: 'Only that member',
});

// An agent dir with one live session (this process's pid) per [sessionId, cwd].
function agent(sessions) {
  const root = fresh('agent');
  fs.mkdirSync(path.join(root, 'desktop', 'sessions'), { recursive: true });
  for (const [sessionId, cwd] of sessions) {
    const snap = { schema: 'gentle-shell.desktop-feed/v1', identity: { sessionId, cwd, realCwd: cwd, pid: process.pid, mode: 'tui' }, activity: { state: 'idle', label: 'Idle' } };
    fs.writeFileSync(path.join(root, 'desktop', 'sessions', `${sessionId}.json`), JSON.stringify(snap));
  }
  return root;
}
const ok = (stdout) => ({ code: 0, stdout, stderr: '' });
const git = async (cwd, args) => {
  const a = args.join(' ');
  if (a === 'symbolic-ref --short -q HEAD') return ok('main\n');
  if (a === 'status --porcelain') return ok('');
  if (a === 'symbolic-ref refs/remotes/origin/HEAD') return ok('refs/remotes/origin/main\n');
  return { code: 128, stdout: '', stderr: 'no' };
};
const gh = async () => ok('[]');

// `outer` and `outer/inner` as members of one sala; `live` names the members with a live session (sid-<member>).
function nestedSetup(live) {
  const dir = fresh('config');
  const outer = fresh('outer');
  const inner = path.join(outer, 'inner');
  fs.mkdirSync(inner);
  const paths = { outer, inner };
  const sent = [];
  const sala = { nombre: 'Erp', dir: fresh('sala'), miembros: [{ nombre: 'outer', ruta: outer, carril: null }, { nombre: 'inner', ruta: inner, carril: null }] };
  const orders = createSalaOrders({
    sala, dir, roots: [agent(live.map((m) => [`sid-${m}`, paths[m]]))], git, gh,
    feedSend: async (target, text) => { sent.push([target.sessionId, text]); return { ok: true, attempts: 1 }; },
    merge: async () => { throw new Error('no merge here'); },
  });
  return { dir, sent, orders };
}

test('abuse: with one live session only in outer/inner, an order to outer is refused with 409 and nothing reaches the session of inner', async () => {
  const s = nestedSetup(['inner']);
  await assert.rejects(s.orders.orden({ member: 'outer', kind: 'base', brief: { ...BRIEF } }), { status: 409 });
  assert.deepEqual(s.sent, []);
  assert.equal(logLines(s.dir).some((l) => l.result === 'sent'), false);
});

test('the order to inner still reaches the session working in outer/inner', async () => {
  const s = nestedSetup(['inner']);
  await s.orders.orden({ member: 'inner', kind: 'base', brief: { ...BRIEF } });
  assert.deepEqual(s.sent, [['sid-inner', '/flow-base']]);
});

// Found by the independent verification of RP301: the same session id published from inner and from outer (two feed roots, as
// feedRoots() gives) must never take the order to outer to the snapshot in inner.
test('abuse: a session id published from inner and from outer is never delivered to inner for an order to outer', async () => {
  const dir = fresh('config');
  const outer = fresh('outer');
  const inner = path.join(outer, 'inner');
  fs.mkdirSync(inner);
  const reached = [];
  const orders = createSalaOrders({
    sala: { nombre: 'Erp', dir: fresh('sala'), miembros: [{ nombre: 'outer', ruta: outer, carril: null }, { nombre: 'inner', ruta: inner, carril: null }] },
    dir, roots: [agent([['X', inner]]), agent([['X', outer]])], git, gh,
    feedSend: async (target) => {
      reached.push(JSON.parse(fs.readFileSync(path.join(target.root, 'desktop', 'sessions', `${target.name}.json`), 'utf8')).identity.cwd);
      return { ok: true, attempts: 1 };
    },
    merge: async () => { throw new Error('no merge here'); },
  });
  await orders.orden({ member: 'outer', kind: 'base', brief: { ...BRIEF } });
  assert.deepEqual(reached, [outer]);
});

test('with a live session in each, every order reaches the session of its own member', async () => {
  const s = nestedSetup(['outer', 'inner']);
  await s.orders.orden({ member: 'outer', kind: 'base', brief: { ...BRIEF } });
  await s.orders.orden({ member: 'inner', kind: 'base', brief: { ...BRIEF } });
  assert.deepEqual(s.sent, [['sid-outer', '/flow-base'], ['sid-inner', '/flow-base']]);
});
