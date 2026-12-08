'use strict';
// RP287a: the room's round without a model and without sending anything. `loadSala` reads the members from `sala.json` in the
// room folder; `ronda` reads, for each member, its feed sessions, its branch and whether the tree is clean, its open PRs with CI
// and its next roadmap row. `scripts/sala.js ronda` is the CLI; it works with the panel off.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const { loadSala, ronda } = require('../server/ronda.js');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp287a-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
const CLI = path.join(__dirname, '..', 'scripts', 'sala.js');
let n = 0;

function room(content) {
  const dir = path.join(scratch, `sala${n += 1}`);
  fs.mkdirSync(dir);
  if (content !== undefined) fs.writeFileSync(path.join(dir, 'sala.json'), typeof content === 'string' ? content : JSON.stringify(content));
  return dir;
}

function member(name) {
  const dir = path.join(scratch, `${name}${n += 1}`);
  fs.mkdirSync(dir);
  return dir;
}

// An agent dir with one live session (this process's pid) working in `cwd`.
function agent(cwd, extra = {}) {
  const root = path.join(scratch, `agent${n += 1}`);
  fs.mkdirSync(path.join(root, 'desktop', 'sessions'), { recursive: true });
  fs.mkdirSync(path.join(root, 'desktop', 'inbox', 's1'), { recursive: true });
  const snap = { schema: 'gentle-shell.desktop-feed/v1', identity: { sessionId: 'sid-1', cwd, realCwd: cwd, pid: process.pid, mode: 'tui' }, activity: { state: 'idle', label: 'Idle' }, ...extra };
  fs.writeFileSync(path.join(root, 'desktop', 'sessions', 's1.json'), JSON.stringify(snap));
  return root;
}

const ROADMAP = '# R\n\n| ID | Entrega | Depende de | Estado | Notas |\n| --- | --- | --- | --- | --- |\n'
  + '| A1 | Primera | — | Completada | |\n| A2 | Segunda cosa | A1 | Pendiente | |\n';
const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';

// Fake git and gh that answer only the reads the round may make, and record every call.
function fakes({ branch = 'feat/a2', dirty = '', roadmap = ROADMAP, prs = [], repo = true } = {}) {
  const calls = [];
  const ok = (stdout) => ({ code: 0, stdout, stderr: '' });
  const fail = { code: 128, stdout: '', stderr: 'fatal: not a git repository' };
  const git = async (cwd, args) => {
    calls.push(['git', ...args]);
    if (!repo) return fail;
    const a = args.join(' ');
    if (a === 'rev-parse --abbrev-ref HEAD') return ok(`${branch}\n`);
    if (a === 'status --porcelain') return ok(dirty);
    if (a === 'symbolic-ref refs/remotes/origin/HEAD') return ok('refs/remotes/origin/main\n');
    if (a === 'show origin/main:docs/ROADMAP.md') return roadmap === null ? fail : ok(roadmap);
    return fail;
  };
  const gh = async (cwd, args) => {
    calls.push(['gh', ...args]);
    return ok(JSON.stringify(prs));
  };
  return { git, gh, calls };
}

test('loadSala reads the members of sala.json and resolves a relative path against the room folder', () => {
  const dir = room({ nombre: 'erp', miembros: [{ nombre: 'api', ruta: '../api', carril: 'backend' }, { nombre: 'web', ruta: path.join(scratch, 'web') }] });
  const res = loadSala(dir);
  assert.equal(res.ok, true);
  assert.equal(res.sala.nombre, 'erp');
  assert.deepEqual(res.sala.miembros, [
    { nombre: 'api', ruta: path.resolve(dir, '../api'), carril: 'backend' },
    { nombre: 'web', ruta: path.join(scratch, 'web'), carril: null },
  ]);
});

test('loadSala refuses a missing, broken or invalid sala.json, naming what is wrong', () => {
  assert.equal(loadSala(room()).error.code, 'no_sala');
  assert.equal(loadSala(room('{ not json')).error.code, 'bad_sala');
  assert.equal(loadSala(room({ miembros: [] })).error.code, 'bad_sala');
  const dup = loadSala(room({ miembros: [{ nombre: 'a', ruta: 'x' }, { nombre: 'A', ruta: 'y' }] }));
  assert.equal(dup.error.code, 'bad_sala');
  assert.match(dup.error.message, /repeated/);
  const noPath = loadSala(room({ miembros: [{ nombre: 'a' }] }));
  assert.match(noPath.error.message, /miembros\[0\]\.ruta/);
});

test('ronda reports each member: session and question, branch, clean tree, open PR with CI and next row', async () => {
  const api = member('api');
  const roots = [agent(api, { pendingQuestion: { toolCallId: 'q1', question: '¿Sigo?', options: [{ label: 'Sí' }] } })];
  const prs = [{ number: 7, title: `Fix ${TOKEN}`, headRefName: 'feat/a2', statusCheckRollup: [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }] }];
  const f = fakes({ dirty: ' M a.js\n', prs });
  const res = await ronda({ sala: { nombre: 'erp', miembros: [{ nombre: 'api', ruta: api, carril: 'backend' }] }, roots, git: f.git, gh: f.gh });
  assert.equal(res.sala, 'erp');
  const [m] = res.miembros;
  assert.equal(m.nombre, 'api');
  assert.equal(m.carril, 'backend');
  assert.equal(m.sesiones.length, 1);
  assert.equal(m.sesiones[0].state, 'needs-you');
  assert.equal(m.sesiones[0].question.text, '¿Sigo?');
  assert.equal(m.rama, 'feat/a2');
  assert.equal(m.base, 'main', 'RP287c: the base branch, so a skill can tell whether the member is on it');
  assert.equal(m.limpio, false);
  assert.deepEqual(m.siguiente, { id: 'A2', entrega: 'Segunda cosa' });
  assert.equal(m.prs.length, 1);
  assert.equal(m.prs[0].number, 7);
  assert.equal(m.prs[0].ci, 'failed');
  assert.ok(!JSON.stringify(res).includes(TOKEN), 'a token in a PR title never gets out');
  assert.deepEqual(m.problemas, []);
});

test('a member that is not a repo is reported with its problem and does not hide the others', async () => {
  const good = member('good');
  const bad = member('bad');
  const g = fakes();
  const b = fakes({ repo: false });
  const git = (cwd, args) => (cwd === bad ? b.git(cwd, args) : g.git(cwd, args));
  const res = await ronda({ sala: { nombre: 's', miembros: [{ nombre: 'bad', ruta: bad, carril: null }, { nombre: 'good', ruta: good, carril: null }] }, roots: [], git, gh: g.gh });
  assert.deepEqual(res.miembros.map((m) => m.nombre), ['bad', 'good']);
  assert.deepEqual(res.miembros[0].problemas, ['no-repo']);
  assert.equal(res.miembros[0].rama, null);
  assert.equal(res.miembros[0].base, null);
  assert.ok(!b.calls.some((c) => c[0] === 'gh'), 'no gh call for a folder that is not a repo');
  assert.equal(res.miembros[1].rama, 'feat/a2');
  assert.equal(res.miembros[1].limpio, true);
});

test('a missing roadmap or a failing gh is a problem of that member, not a failure of the round', async () => {
  const dir = member('m');
  const f = fakes({ roadmap: null });
  const gh = async () => ({ code: 1, stdout: '', stderr: 'gh: not logged in' });
  const res = await ronda({ sala: { nombre: 's', miembros: [{ nombre: 'm', ruta: dir, carril: null }] }, roots: [], git: f.git, gh });
  assert.deepEqual(res.miembros[0].problemas, ['no-roadmap', 'gh-failed']);
  assert.equal(res.miembros[0].siguiente, null);
  assert.deepEqual(res.miembros[0].prs, []);
});

test('the round only reads: no git or gh command that writes, nothing in the inbox, nothing in the room folder', async () => {
  const api = member('api');
  const dir = room({ miembros: [{ nombre: 'api', ruta: api }] });
  const root = agent(api);
  const before = fs.readdirSync(dir);
  const f = fakes();
  await ronda({ sala: loadSala(dir).sala, roots: [root], git: f.git, gh: f.gh });
  const reads = new Set(['git rev-parse', 'git status', 'git symbolic-ref', 'git show', 'gh pr']);
  for (const c of f.calls) assert.ok(reads.has(`${c[0]} ${c[1]}`), `unexpected command: ${c.join(' ')}`);
  assert.ok(f.calls.filter((c) => c[0] === 'gh').every((c) => c[2] === 'list'));
  assert.deepEqual(fs.readdirSync(path.join(root, 'desktop', 'inbox', 's1')), []);
  assert.deepEqual(fs.readdirSync(dir), before);
});

function cli(args, env = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env: { ...process.env, REPO_PANEL_FEED_ROOTS: path.join(scratch, 'none'), ...env } }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  });
}

test('the CLI: bad usage and a room without sala.json exit 2; a room prints the round as JSON or text', async () => {
  const usage = await cli(['nada']);
  assert.equal(usage.code, 2);
  assert.match(usage.stderr, /usage: node scripts\/sala\.js/);

  const none = await cli(['ronda', '--dir', room()]);
  assert.equal(none.code, 2);
  assert.equal(JSON.parse(none.stdout).error.code, 'no_sala');

  const plain = member('plain');
  const dir = room({ nombre: 'demo', miembros: [{ nombre: 'plain', ruta: plain }] });
  const json = await cli(['ronda', '--dir', dir, '--json']);
  assert.equal(json.code, 0, json.stderr);
  const out = JSON.parse(json.stdout);
  assert.equal(out.sala, 'demo');
  assert.deepEqual(out.miembros[0].problemas, ['no-repo']);

  const text = await cli(['ronda', '--dir', dir]);
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /plain/);
  assert.match(text.stdout, /no-repo/);
});
