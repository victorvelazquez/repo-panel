'use strict';
// RP256a: the queue of a room. Every open task of every member of `sala.json`, in the
// order the room runs them, grouped in waves that can run in parallel (one task per member and per wave), and for each task that
// gets no wave, why it waits. It reads the roadmap of origin/<base> and the open PRs of each member; nothing is fetched (the panel
// fetches its repos itself), nothing is stored and nothing is written. A member that cannot be read never hides the others.
// `GET /api/room/cola?room=<name>` serves it for a room of the panel's config.json; the screen is RP256b.

const lib = require('../lib.js');
const { git: realGit, gh: realGh } = require('./exec.js');
const { loadConfig } = require('./config.js');
const { HttpError } = require('./errors.js');
const { redactText } = require('./redact.js');
const { loadSala } = require('./ronda.js');

const TEXT_MAX = 200;
// A dependency on another member: its prefijo, a dash and the row ID (CORE-E09).
const CROSS = /^([A-Z][A-Z0-9]*)-(\S+)$/;
// The task ID goes at the end of a pull request title, in parentheses.
const TITLE_ID = /\(([^()]+)\)\s*$/;

const clip = (s) => redactText(String(s ?? '')).replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX);

// A row of the member, a row of the member with that prefijo (cross), unresolved, or informative (another project, a decision).
function findDep(dep, own, byPrefijo) {
  const row = own.read.rows.find((r) => r.id === dep);
  if (row) return { row };
  const match = CROSS.exec(dep);
  const target = match && byPrefijo.get(match[1]);
  if (!target) return { informative: true };
  if (target.read.error) return { unresolved: true };
  const found = target.read.rows.find((r) => r.id === match[2] || r.id === dep);
  return found ? { row: found, cross: target } : { unresolved: true };
}

const inReview = (row, m) => (m.prs || []).some((pr) => {
  const id = TITLE_ID.exec(String(pr.title || ''));
  return id && (id[1] === row.id || (m.prefijo && id[1] === `${m.prefijo}-${row.id}`));
});

// A task waits only on rows that are not Completada on the remote base.
function openTasks(m, byPrefijo) {
  return m.read.rows.filter((row) => row.estado !== 'Completada').map((row) => {
    const t = { m, row, deps: [], unresolved: [], status: null };
    if (row.estado !== 'Bloqueada') {
      if (inReview(row, m)) t.status = 'en revisión';
      else if (row.estado === 'En curso') t.status = 'en curso';
    }
    for (const dep of [...row.dependsOn, ...row.externalDeps]) {
      const f = findDep(dep, m, byPrefijo);
      if (f.unresolved) t.unresolved.push(dep);
      else if (f.row && f.row.estado !== 'Completada') t.deps.push({ label: dep, row: f.row });
    }
    return t;
  });
}

// The path back to start through tasks that never got a wave, or null.
function findCycle(start) {
  const seen = new Set();
  const walk = (t, trail) => {
    for (const { task } of t.deps) {
      if (!task || task.wave) continue;
      if (task === start) return [...trail, start];
      if (seen.has(task)) continue;
      seen.add(task);
      const found = walk(task, [...trail, task]);
      if (found) return found;
    }
    return null;
  };
  return walk(start, [start]);
}

const label = (t, from) => (t.m === from || !t.m.prefijo ? t.row.id : `${t.m.prefijo}-${t.row.id}`);

function waitReasons(t) {
  if (t.row.estado === 'Bloqueada') return [{ tipo: 'bloqueada', notas: clip(t.row.notas) }];
  const reasons = t.unresolved.map((dep) => ({ tipo: 'sin-resolver', dep: clip(dep) }));
  const cycle = findCycle(t);
  if (cycle) return [...reasons, { tipo: 'ciclo', ruta: cycle.map((c) => clip(label(c, t.m))) }];
  for (const d of t.deps.filter((dep) => !dep.task || !dep.task.wave)) {
    reasons.push(d.row.estado === 'Bloqueada' ? { tipo: 'espera', dep: clip(d.label), bloqueada: true } : { tipo: 'espera', dep: clip(d.label) });
  }
  return reasons;
}

// members: [{ nombre, prefijo, read: lib.parseRoadmap(...) | { error }, prs: [{ title }] | null, prsError? }].
// Each wave takes, per member, the first task whose dependencies ran in an earlier wave; in-flight tasks first, then row order.
function buildCola(members) {
  const byPrefijo = new Map(members.filter((m) => m.prefijo).map((m) => [m.prefijo, m]));
  const readable = members.filter((m) => !m.read.error);
  const tasks = new Map(readable.map((m) => [m, openTasks(m, byPrefijo)]));
  const byRow = new Map([...tasks.values()].flat().map((t) => [t.row, t]));
  for (const t of byRow.values()) for (const d of t.deps) d.task = byRow.get(d.row);

  const lists = readable.map((m) => tasks.get(m).filter((t) => t.row.estado !== 'Bloqueada')
    .map((t, i) => ({ t, i })).sort((a, b) => (a.t.status ? 0 : 1) - (b.t.status ? 0 : 1) || a.i - b.i).map(({ t }) => t));
  const olas = [];
  for (let wave = 1; ; wave += 1) {
    const ready = (t) => t.status || (t.unresolved.length === 0 && t.deps.every((d) => d.task && d.task.wave && d.task.wave < wave));
    const picked = [];
    for (const list of lists) {
      const i = list.findIndex(ready);
      if (i !== -1) picked.push(list.splice(i, 1)[0]);
    }
    if (!picked.length) break;
    for (const t of picked) t.wave = wave;
    olas.push(picked.map((t) => ({
      miembro: t.m.nombre, id: clip(t.row.id), entrega: clip(t.row.entrega),
      esperaA: t.deps.map((d) => clip(d.label)), ...(t.status && { estado: t.status }),
    })));
  }

  const esperan = [];
  const avisos = [];
  for (const m of members) {
    if (m.read.error) {
      esperan.push({ miembro: m.nombre, motivos: [{ tipo: 'ilegible', error: m.read.error }] });
      continue;
    }
    if (m.prsError) avisos.push({ miembro: m.nombre, codigo: m.prsError });
    for (const t of tasks.get(m).filter((task) => !task.wave)) {
      esperan.push({ miembro: m.nombre, id: clip(t.row.id), entrega: clip(t.row.entrega), motivos: waitReasons(t) });
    }
  }
  return { olas, esperan, avisos };
}

async function readMember(m, git, gh) {
  const sym = await git(m.ruta, ['symbolic-ref', 'refs/remotes/origin/HEAD']).catch(() => null);
  const base = lib.parseBaseBranch(sym && sym.code === 0 ? sym.stdout : '');
  const [show, hist, prs] = await Promise.all([
    git(m.ruta, ['show', `origin/${base}:docs/ROADMAP.md`]).catch(() => null),
    git(m.ruta, ['show', `origin/${base}:${lib.roadmapHistoryPath('docs/ROADMAP.md')}`]).catch(() => null),
    gh(m.ruta, ['pr', 'list', '--state', 'open', '--limit', '50', '--json', 'title']).catch(() => null),
  ]);
  const out = { nombre: m.nombre, prefijo: m.prefijo || null, read: { error: 'no-roadmap' }, prs: [] };
  if (show && show.code === 0) out.read = lib.parseRoadmapWithHistory(show.stdout, hist && hist.code === 0 ? hist.stdout : null);
  let list = null;
  try { list = prs && prs.code === 0 ? JSON.parse(prs.stdout) : null; } catch { list = null; }
  if (Array.isArray(list)) out.prs = list.filter((p) => p && typeof p.title === 'string');
  else out.prsError = 'gh-failed';
  return out;
}

// { sala, at, olas, esperan, avisos }. `git` and `gh` are injectable so tests need no real repos.
async function cola({ sala, git = realGit, gh = realGh, now = () => new Date() }) {
  const members = await Promise.all(sala.miembros.map((m) => readMember(m, git, gh)));
  return { sala: sala.nombre, at: now().toISOString(), ...buildCola(members) };
}

// The queue of a room of config.json, read from the sala.json in its folder.
async function colaOfRoom(name, { rooms = () => loadConfig().rooms || [], ...deps } = {}) {
  const list = rooms();
  const room = typeof name === 'string' && Array.isArray(list) && list.find((r) => r && typeof r.name === 'string' && r.name.toLowerCase() === name.trim().toLowerCase());
  if (!room) throw new HttpError(404, 'No room with that name');
  const loaded = loadSala(room.path);
  if (!loaded.ok) throw new HttpError(loaded.error.code === 'no_sala' ? 404 : 400, loaded.error.message);
  return cola({ sala: loaded.sala, ...deps });
}

module.exports = { buildCola, cola, colaOfRoom };
