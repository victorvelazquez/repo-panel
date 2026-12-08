'use strict';
// RP287b: the room's order and merge from the command line, with the panel off. Both go through the one exit of RP221 and RP221b: the member,
// the five-field brief, the classes of A9 and A17, the pause, the cap (per member and per hour since RP300) and both logs (room-orders.jsonl and the room log), next to
// config.json, so the panel and the CLI share one pause and one cap. A merge always needs the person's confirmation; in the CLI that is the
// person typing the PR number (or the unit, or the member for a ship) in an interactive terminal, which an agent running the CLI never has.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const { createRoomOrders } = require('../server/roomorders.js');
const { createSalaOrders, personConfirms } = require('../server/salaorden.js');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp287b-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
const CLI = path.join(__dirname, '..', 'scripts', 'sala.js');
let n = 0;
const fresh = (name) => { const d = path.join(scratch, `${name}${n += 1}`); fs.mkdirSync(d, { recursive: true }); return d; };
const logLines = (dir) => {
  const f = path.join(dir, 'room-orders.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const roomLog = (dir, room) => {
  const d = path.join(dir, 'bitacora', room.toLowerCase(), 'reportes');
  if (!fs.existsSync(d)) return '';
  return fs.readdirSync(d).map((f) => { try { return fs.readFileSync(path.join(d, f), 'utf8'); } catch { return ''; } }).join('\n');
};

const BRIEF = Object.freeze({
  objective: 'Merge the green PR of the member',
  context: 'Its CI ended green',
  readings: 'The PR',
  delivery: 'The PR merged',
  limits: 'Only that PR',
});

// --- The exit point: merge ---

function mergeSetup({ merge, cap } = {}) {
  const dir = fresh('state');
  const calls = [];
  const orders = createRoomOrders({
    dir, send: async () => { throw new Error('no order here'); }, rooms: () => [{ name: 'Erp', repos: ['api'] }], repoOf: (id) => ({ id, path: `/r/${id}` }),
    ...(merge === null ? {} : { merge: merge || (async (repo, number) => { calls.push([repo.id, number]); return { merged: true }; }) }),
    ...(cap ? { cap } : {}),
  });
  return { dir, calls, orders };
}

test('a merge confirmed by the person goes through the exit: merged, logged as sending and sent, and in the room log', async () => {
  const { dir, calls, orders } = mergeSetup();
  assert.deepEqual(await orders.merge({ room: 'Erp', member: 'api', number: 7, brief: { ...BRIEF }, confirmedBy: 'person' }), { merged: true });
  assert.deepEqual(calls, [['api', 7]]);
  const lines = logLines(dir);
  assert.deepEqual(lines.map((l) => [l.kind, l.pr, l.result, l.by]), [['merge', 7, 'sending', 'person'], ['merge', 7, 'sent', 'person']]);
  assert.deepEqual(lines[0].brief, BRIEF);
  assert.match(roomLog(dir, 'Erp'), /merge #7 to api: sent/);
});

test('abuse: a merge without the person, outside the room, without brief, with a bad number or without a merger is refused, logged and never merges', async () => {
  const cases = [
    [{}, 403, 'needs-person'],
    [{ confirmedBy: 'room' }, 403, 'needs-person'],
    [{ member: 'web' }, 403, 'not-a-member'],
    [{ brief: { ...BRIEF, limits: '' } }, 400, 'brief'],
  ];
  for (const [over, status, reason] of cases) {
    const { dir, calls, orders } = mergeSetup();
    await assert.rejects(orders.merge({ room: 'Erp', member: 'api', number: 7, brief: { ...BRIEF }, ...over }), { status });
    assert.equal(calls.length, 0);
    assert.deepEqual(logLines(dir).map((l) => [l.kind, l.result, l.reason]), [['merge', 'refused', reason]]);
  }
  const proto = Object.create({ confirmedBy: 'person' });
  Object.assign(proto, { room: 'Erp', member: 'api', number: 7, brief: { ...BRIEF } });
  const p = mergeSetup();
  await assert.rejects(p.orders.merge(proto), { status: 403 });
  assert.equal(p.calls.length, 0, "an inherited confirmedBy is not the person's");
  for (const number of [undefined, '7', 7.5, -1]) {
    const b = mergeSetup();
    await assert.rejects(b.orders.merge({ room: 'Erp', member: 'api', number, brief: { ...BRIEF }, confirmedBy: 'person' }), { status: 400 });
    assert.equal(b.calls.length, 0);
  }
  const none = mergeSetup({ merge: null });
  await assert.rejects(none.orders.merge({ room: 'Erp', member: 'api', number: 7, brief: { ...BRIEF }, confirmedBy: 'person' }), { status: 503 });
  assert.deepEqual(logLines(none.dir).map((l) => l.reason), ['no-merger']);
});

test('abuse: a paused room or a member at its cap does not merge; a failed merge is logged as failed', async () => {
  const paused = mergeSetup();
  paused.orders.setPaused('Erp', true);
  await assert.rejects(paused.orders.merge({ room: 'Erp', member: 'api', number: 7, brief: { ...BRIEF }, confirmedBy: 'person' }), { status: 409 });
  assert.equal(paused.calls.length, 0);
  assert.equal(logLines(paused.dir).at(-1).reason, 'paused');

  const capped = mergeSetup({ cap: 1 });
  await capped.orders.merge({ room: 'Erp', member: 'api', number: 7, brief: { ...BRIEF }, confirmedBy: 'person' });
  await assert.rejects(capped.orders.merge({ room: 'Erp', member: 'api', number: 8, brief: { ...BRIEF }, confirmedBy: 'person' }), { status: 429 });
  assert.deepEqual(capped.calls, [['api', 7]]);

  const broken = mergeSetup({ merge: async () => { const e = new Error('Not ready to merge: Some checks failed'); e.status = 409; throw e; } });
  await assert.rejects(broken.orders.merge({ room: 'Erp', member: 'api', number: 7, brief: { ...BRIEF }, confirmedBy: 'person' }), { status: 500 });
  assert.deepEqual(logLines(broken.dir).map((l) => l.result), ['sending', 'failed']);
});

test('an order kind is still one of next, ship and base: merge is not an order', async () => {
  const { orders } = mergeSetup();
  await assert.rejects(orders.order({ room: 'Erp', member: 'api', kind: 'merge', brief: { ...BRIEF } }), { status: 400 });
});

// --- The CLI's room: sala.json members, the feed and the person's terminal ---

// An agent dir with one live session (this process's pid) working in `cwd`.
function agent(cwd) {
  const root = fresh('agent');
  fs.mkdirSync(path.join(root, 'desktop', 'sessions'), { recursive: true });
  const snap = { schema: 'gentle-shell.desktop-feed/v1', identity: { sessionId: 'sid-1', cwd, realCwd: cwd, pid: process.pid, mode: 'tui' }, activity: { state: 'idle', label: 'Idle' } };
  fs.writeFileSync(path.join(root, 'desktop', 'sessions', 's1.json'), JSON.stringify(snap));
  return root;
}
const ok = (stdout) => ({ code: 0, stdout, stderr: '' });
function fakeGitGh({ branch = 'main', dirty = '', prs = [] } = {}) {
  const git = async (cwd, args) => {
    const a = args.join(' ');
    if (a === 'symbolic-ref --short -q HEAD') return ok(`${branch}\n`);
    if (a === 'status --porcelain') return ok(dirty);
    if (a === 'symbolic-ref refs/remotes/origin/HEAD') return ok('refs/remotes/origin/main\n');
    return { code: 128, stdout: '', stderr: 'no' };
  };
  const gh = async () => ok(JSON.stringify(prs));
  return { git, gh };
}
function salaSetup(opts = {}) {
  const dir = fresh('config');
  const api = fresh('api');
  const sent = [];
  const merged = [];
  const sala = { nombre: 'Erp', dir: fresh('sala'), miembros: [{ nombre: 'api', ruta: api, carril: null }] };
  const orders = createSalaOrders({
    sala, dir, roots: opts.noSession ? [] : [agent(api)], ...fakeGitGh(opts),
    feedSend: async (target, text) => { sent.push([target.sessionId, text]); return { ok: true, attempts: 1 }; },
    merge: async (repo, number) => { merged.push([repo.path, number]); return { merged: true }; },
  });
  return { dir, api, sent, merged, orders };
}

test('orden sends the fixed command to the only live session of a sala.json member, through the exit point and its logs', async () => {
  const s = salaSetup();
  await s.orders.orden({ member: 'api', kind: 'next', brief: { ...BRIEF } });
  assert.deepEqual(s.sent, [['sid-1', '/flow-next']]);
  assert.deepEqual(logLines(s.dir).map((l) => [l.room, l.member, l.kind, l.result]), [['Erp', 'api', 'next', 'sending'], ['Erp', 'api', 'next', 'sent']]);
  const p = salaSetup();
  await p.orders.orden({ member: 'api', kind: 'next', unit: 'A2', brief: { ...BRIEF }, confirmedBy: 'person' });
  assert.deepEqual(p.sent, [['sid-1', '/flow-next A2']]);
});

test('abuse: orden keeps the classes of A9 and A17 and fails closed: nothing reaches the session', async () => {
  const cases = [
    [{}, { kind: 'next', unit: 'A2' }, 'needs-person'],
    [{}, { kind: 'ship' }, 'needs-person'],
    [{ dirty: ' M a.js\n' }, { kind: 'next' }, 'not-free'],
    [{ prs: [{ number: 3 }] }, { kind: 'base' }, 'pr-open'],
  ];
  for (const [state, order, reason] of cases) {
    const s = salaSetup(state);
    await assert.rejects(s.orders.orden({ member: 'api', brief: { ...BRIEF }, ...order }));
    assert.equal(s.sent.length, 0);
    assert.equal(logLines(s.dir).at(-1).reason, reason);
  }
  const bad = salaSetup();
  await assert.rejects(bad.orders.orden({ member: 'api', kind: 'next', unit: 'A2; /flow-ship', brief: { ...BRIEF }, confirmedBy: 'person' }), { status: 400 });
  assert.equal(bad.sent.length, 0);
  const none = salaSetup({ noSession: true });
  await assert.rejects(none.orders.orden({ member: 'api', kind: 'next', brief: { ...BRIEF } }), { status: 409 });
  assert.deepEqual(logLines(none.dir).map((l) => l.result), ['sending', 'failed']);
});

test('fusionar merges the PR of a sala.json member with the person, through the exit point', async () => {
  const s = salaSetup();
  await s.orders.fusionar({ member: 'api', number: 7, brief: { ...BRIEF }, confirmedBy: 'person' });
  assert.deepEqual(s.merged, [[s.api, 7]]);
  assert.deepEqual(logLines(s.dir).map((l) => [l.kind, l.result]), [['merge', 'sending'], ['merge', 'sent']]);
});

test("personConfirms: only an interactive terminal where the person types the expected text counts", async () => {
  let asked = 0;
  const ask = (answer) => async () => { asked += 1; return answer; };
  assert.equal(await personConfirms({ isTTY: false, ask: ask('7'), expected: '7' }), false);
  assert.equal(asked, 0, 'without a terminal nobody is asked');
  assert.equal(await personConfirms({ isTTY: true, ask: ask(' 7 \n'), expected: '7' }), true);
  assert.equal(await personConfirms({ isTTY: true, ask: ask('y'), expected: '7' }), false);
  assert.equal(await personConfirms({ isTTY: true, ask: async () => { throw new Error('closed'); }, expected: '7' }), false);
});

// --- The CLI ---

const run = (args, env = {}) => new Promise((resolve) => {
  execFile(process.execPath, [CLI, ...args], { env: { ...process.env, ...env } }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
});

test('abuse: the CLI run by an agent (no terminal) refuses fusionar and orden ship, logs the refusal next to config.json and merges nothing', async () => {
  const cfg = fresh('cfg');
  const salaDir = fresh('sala');
  fs.writeFileSync(path.join(salaDir, 'sala.json'), JSON.stringify({ nombre: 'Erp', miembros: [{ nombre: 'api', ruta: fresh('api') }] }));
  const briefFile = path.join(salaDir, 'brief.json');
  fs.writeFileSync(briefFile, JSON.stringify(BRIEF));
  const env = { REPO_PANEL_CONFIG: path.join(cfg, 'config.json'), REPO_PANEL_FEED_ROOTS: fresh('noagents') };
  const merge = await run(['fusionar', 'api', '7', '--brief', briefFile, '--dir', salaDir], env);
  assert.equal(merge.code, 1);
  const out = JSON.parse(merge.stdout);
  assert.equal(out.ok, false);
  assert.equal(out.error.status, 403);
  assert.deepEqual(logLines(cfg).map((l) => [l.room, l.kind, l.result, l.reason]), [['Erp', 'merge', 'refused', 'needs-person']]);
  assert.match(roomLog(cfg, 'Erp'), /merge #7 to api: refused/);
});

test('the CLI refuses bad usage with exit 2 and writes nothing', async () => {
  const cfg = fresh('cfg');
  const env = { REPO_PANEL_CONFIG: path.join(cfg, 'config.json') };
  for (const args of [['orden', 'api', 'next'], ['orden', 'api', 'push', '--brief', 'x.json'], ['fusionar', 'api', 'siete', '--brief', 'x.json'], ['fusionar']]) {
    const res = await run(args, env);
    assert.equal(res.code, 2, args.join(' '));
    assert.match(res.stderr, /usage/);
  }
  assert.deepEqual(logLines(cfg), []);
});
