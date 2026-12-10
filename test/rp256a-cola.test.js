'use strict';
// RP256a: the queue of a room. For the members of `sala.json` it reads the roadmap of origin/<base> and their open PRs and orders
// every open task in waves (one task per member and per wave), with what each waiting task waits for. Computed on each request,
// never stored. `GET /api/room/cola?room=<name>` serves it for a room of the panel's config.json.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const lib = require('../lib.js');
const { loadSala } = require('../server/ronda.js');
const { buildCola, cola, colaOfRoom } = require('../server/cola.js');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp256a-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));

const roadmap = (rows) => `# R\n\n| ID | Entrega | Resultado visible | Depende de | Estado | Notas | Ficha |\n| --- | --- | --- | --- | --- | --- | --- |\n${
  rows.map(([id, deps, estado, notas = '']) => `| ${id} | Entrega ${id} | Ver ${id} | ${deps || '—'} | ${estado} | ${notas} | — |`).join('\n')}\n`;
const member = (nombre, prefijo, rows, prs = []) => ({ nombre, prefijo, read: lib.parseRoadmap(roadmap(rows)), prs });
const ids = (c) => c.olas.map((ola) => ola.map((t) => `${t.miembro}:${t.id}`));

test('rp256a-a: one task per member and per wave, in row order, a task after the wave of its dependency', () => {
  const c = buildCola([
    member('core', 'CORE', [['A1', '', 'Completada'], ['A2', 'A1', 'Pendiente'], ['A3', 'A2', 'Pendiente']]),
    member('web', 'WEB', [['B1', '', 'Pendiente'], ['B2', '', 'Pendiente']]),
  ]);
  assert.deepEqual(ids(c), [['core:A2', 'web:B1'], ['core:A3', 'web:B2']]);
  assert.deepEqual(c.olas[1][0].esperaA, ['A2']);
  assert.equal(c.olas[0][0].entrega, 'Entrega A2');
  assert.deepEqual(c.esperan, []);
});

test('rp256a-b: a prefixed dependency waits for the wave of the other member; an unknown prefix is informative', () => {
  const c = buildCola([
    member('core', 'CORE', [['A1', '', 'Pendiente'], ['A2', '', 'Pendiente']]),
    member('web', 'WEB', [['B1', 'CORE-A2', 'Pendiente'], ['B2', 'OTRO-X1, decisión de la persona', 'Pendiente']]),
  ]);
  assert.deepEqual(ids(c), [['core:A1', 'web:B2'], ['core:A2'], ['web:B1']]);
  assert.deepEqual(c.olas[2][0].esperaA, ['CORE-A2']);
  assert.deepEqual(c.olas[0][1].esperaA, []);
});

test('rp256a-c: in-flight tasks (En curso, or a PR whose title ends in its ID) go first and are marked', () => {
  const c = buildCola([member('core', 'CORE', [['A1', '', 'Pendiente'], ['A2', '', 'En curso'], ['A3', '', 'Pendiente']],
    [{ title: 'feat: algo (A3)' }])]);
  assert.deepEqual(ids(c), [['core:A2'], ['core:A3'], ['core:A1']]);
  assert.equal(c.olas[0][0].estado, 'en curso');
  assert.equal(c.olas[1][0].estado, 'en revisión');
  assert.equal(c.olas[2][0].estado, undefined);
});

test('rp256a-d: blocked rows, unresolved dependencies, cycles and unreadable members wait, with their reason', () => {
  const c = buildCola([
    member('core', 'CORE', [['A1', '', 'Bloqueada', 'espera la API'], ['A2', 'A1', 'Pendiente'], ['A3', 'WEB-Z9', 'Pendiente']]),
    member('web', 'WEB', [['B1', 'B2', 'Pendiente'], ['B2', 'B1', 'Pendiente']]),
    { nombre: 'roto', prefijo: 'ROTO', read: { error: 'no-roadmap' }, prs: [] },
    member('ok', null, [['C1', 'ROTO-X1', 'Pendiente']]),
  ]);
  assert.deepEqual(ids(c), []);
  const by = Object.fromEntries(c.esperan.map((w) => [`${w.miembro}:${w.id || ''}`, w.motivos]));
  assert.deepEqual(by['core:A1'], [{ tipo: 'bloqueada', notas: 'espera la API' }]);
  assert.deepEqual(by['core:A2'], [{ tipo: 'espera', dep: 'A1', bloqueada: true }]);
  assert.deepEqual(by['core:A3'], [{ tipo: 'sin-resolver', dep: 'WEB-Z9' }]);
  assert.deepEqual(by['web:B1'], [{ tipo: 'ciclo', ruta: ['B1', 'B2', 'B1'] }]);
  assert.deepEqual(by['roto:'], [{ tipo: 'ilegible', error: 'no-roadmap' }]);
  assert.deepEqual(by['ok:C1'], [{ tipo: 'sin-resolver', dep: 'ROTO-X1' }]);
});

test('rp256a-e: texts from outside are redacted and cut', () => {
  const c = buildCola([member('core', 'CORE', [['A1', '', 'Pendiente']])].map((m) => {
    m.read.rows[0].entrega = `token ghp_${'a'.repeat(36)} ${'x'.repeat(400)}`;
    return m;
  }));
  const e = c.olas[0][0].entrega;
  assert.ok(!e.includes('ghp_aaaa'), e);
  assert.ok(e.length <= 200);
});

function salaDir(name, miembros) {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'sala.json'), JSON.stringify({ nombre: name, miembros }));
  return dir;
}

test('rp256a-f: sala.json takes an optional prefijo (capitals and digits, not repeated); a sala.json without it still loads', () => {
  const ok = loadSala(salaDir('s1', [{ nombre: 'core', ruta: 'core', prefijo: 'CORE' }, { nombre: 'web', ruta: 'web' }]));
  assert.equal(ok.ok, true);
  assert.equal(ok.sala.miembros[0].prefijo, 'CORE');
  assert.equal("prefijo" in ok.sala.miembros[1], false);
  for (const bad of ['core', 'CO RE', 7]) {
    const r = loadSala(salaDir(`s-${String(bad).replace(/\W/g, '')}`, [{ nombre: 'core', ruta: 'core', prefijo: bad }]));
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'bad_sala');
  }
  const dup = loadSala(salaDir('s-dup', [{ nombre: 'a', ruta: 'a', prefijo: 'X' }, { nombre: 'b', ruta: 'b', prefijo: 'X' }]));
  assert.equal(dup.ok, false);
  assert.match(dup.error.message, /prefijo/);
});

const fakeGit = (roadmaps) => async (cwd, args) => {
  const name = path.basename(cwd);
  if (args[0] === 'symbolic-ref') return { code: 0, stdout: 'refs/remotes/origin/main\n' };
  if (args[0] === 'show' && args[1].endsWith(':docs/ROADMAP.md') && roadmaps[name]) return { code: 0, stdout: roadmaps[name] };
  if (args[0] === 'show' && args[1].endsWith(':docs/ROADMAP-historial.md') && roadmaps[`${name}-historial`]) return { code: 0, stdout: roadmaps[`${name}-historial`] };
  return { code: 128, stdout: '', stderr: 'fatal' };
};
const fakeGh = (prs) => async (cwd) => (prs[path.basename(cwd)] === null ? { code: 1, stdout: '' } : { code: 0, stdout: JSON.stringify(prs[path.basename(cwd)] || []) });

test('rp256a-g: cola reads origin/<base> and the open PRs of each member, never fetches, and a member that fails never hides the others', async () => {
  const calls = [];
  const git = fakeGit({ core: roadmap([['A1', '', 'Pendiente']]), web: roadmap([['B1', 'CORE-A1', 'Pendiente']]) });
  const sala = loadSala(salaDir('s2', [{ nombre: 'core', ruta: 'core', prefijo: 'CORE' }, { nombre: 'web', ruta: 'web' }, { nombre: 'nada', ruta: 'nada' }])).sala;
  const c = await cola({ sala, git: (cwd, args) => { calls.push(args[0]); return git(cwd, args); }, gh: fakeGh({ core: [], web: null }), now: () => new Date('2026-12-09T12:00:00Z') });
  assert.equal(c.sala, 's2');
  assert.equal(c.at, '2026-12-09T12:00:00.000Z');
  assert.deepEqual(ids(c), [['core:A1'], ['web:B1']]);
  assert.deepEqual(c.esperan, [{ miembro: 'nada', motivos: [{ tipo: 'ilegible', error: 'no-roadmap' }] }]);
  assert.deepEqual(c.avisos, [{ miembro: 'web', codigo: 'gh-failed' }]);
  assert.ok(!calls.includes('fetch'));
});

test('rp256a-h: colaOfRoom answers 404 for an unknown room or a room without sala.json, 400 for a bad one', async () => {
  const good = salaDir('s3', [{ nombre: 'core', ruta: 'core', prefijo: 'CORE' }]);
  const none = path.join(scratch, 'none'); fs.mkdirSync(none);
  const bad = path.join(scratch, 'bad'); fs.mkdirSync(bad); fs.writeFileSync(path.join(bad, 'sala.json'), '{');
  const rooms = () => [{ name: 'Good', path: good, repos: [] }, { name: 'None', path: none, repos: [] }, { name: 'Bad', path: bad, repos: [] }];
  const deps = { rooms, git: fakeGit({ core: roadmap([['A1', '', 'Pendiente']]) }), gh: fakeGh({}) };
  const c = await colaOfRoom(' good ', deps);
  assert.deepEqual(ids(c), [['core:A1']]);
  for (const [name, status] of [['nope', 404], ['None', 404], ['Bad', 400], [undefined, 404]]) {
    await assert.rejects(colaOfRoom(name, deps), (e) => e.status === status);
  }
});

test('rp310: cola reads the history next to the roadmap, so a row of another member that waits on a closed row in it can run', async () => {
  const git = fakeGit({
    core: roadmap([['A3', '', 'Pendiente']]), 'core-historial': roadmap([['A1', '', 'Completada']]),
    web: roadmap([['B1', 'CORE-A1', 'Pendiente']]),
  });
  const sala = loadSala(salaDir('s-hist', [{ nombre: 'core', ruta: 'core', prefijo: 'CORE' }, { nombre: 'web', ruta: 'web' }])).sala;
  const c = await cola({ sala, git, gh: fakeGh({ core: [], web: [] }), now: () => new Date('2026-12-09T12:00:00Z') });
  assert.deepEqual(ids(c), [['core:A3', 'web:B1']]);
  assert.deepEqual(c.esperan, []);
});
