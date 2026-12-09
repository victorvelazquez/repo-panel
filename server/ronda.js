'use strict';
// RP287a: the room's round, without a model and without sending anything. The members come from `sala.json` in the room folder
// ({ nombre?, miembros: [{ nombre, ruta, carril?, prefijo? }], permisos? }; a relative `ruta` is resolved against that folder; `prefijo`, RP256a,
// names the member in a dependency of another member, as in CORE-E09), so it works
// with the panel off. For each member it reads its live sessions in the Gentle Shell feed, its branch and whether its tree is clean,
// its open PRs with their CI and the next row of its roadmap (on origin/<base>, as the panel reads it). It only reads: git and gh
// run read commands, nothing is fetched and nothing is written. A member that cannot be read is reported with its problems and
// never hides the others. Every text that comes from outside (PR titles, roadmap cells) is redacted and cut.

const fs = require('node:fs');
const path = require('node:path');
const lib = require('../lib.js');
const { git: realGit, gh: realGh } = require('./exec.js');
const { readFeed } = require('./desktopfeed.js');
const { redactText } = require('./redact.js');

const SALA_FILE = 'sala.json';
const MAX_SALA = 256 * 1024;
const NAME_MAX = 64;
const TEXT_MAX = 200;
const PREFIJO = /^[A-Z][A-Z0-9]{0,31}$/;
const PR_FIELDS = 'number,title,headRefName,isDraft,statusCheckRollup';

const clip = (s) => redactText(String(s ?? '')).replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX);
const fail = (code, message) => ({ ok: false, error: { code, message } });

// The room of `dir`: { ok: true, sala: { nombre, dir, miembros } } or { ok: false, error: { code: no_sala | bad_sala, message } }.
function loadSala(dir) {
  const file = path.join(dir, SALA_FILE);
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) return fail('no_sala', `no ${SALA_FILE} in ${dir}`);
  if (stat.size > MAX_SALA) return fail('bad_sala', `${SALA_FILE} is larger than 256 KiB`);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fail('bad_sala', `${SALA_FILE} is not valid JSON`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('bad_sala', `${SALA_FILE} must hold an object`);
  if (!Array.isArray(data.miembros) || !data.miembros.length) return fail('bad_sala', 'miembros must be a non-empty list');
  const seen = new Set();
  const prefijos = new Set();
  const miembros = [];
  for (const [i, m] of data.miembros.entries()) {
    const at = `miembros[${i}]`;
    if (!m || typeof m !== 'object') return fail('bad_sala', `${at} must be an object`);
    const nombre = typeof m.nombre === 'string' ? m.nombre.trim() : '';
    if (!nombre || nombre.length > NAME_MAX) return fail('bad_sala', `${at}.nombre must be a name of 1 to ${NAME_MAX} characters`);
    if (seen.has(nombre.toLowerCase())) return fail('bad_sala', `${at}.nombre is repeated: ${nombre}`);
    seen.add(nombre.toLowerCase());
    if (typeof m.ruta !== 'string' || !m.ruta.trim()) return fail('bad_sala', `${at}.ruta must be a folder`);
    if (m.carril !== undefined && m.carril !== null && typeof m.carril !== 'string') return fail('bad_sala', `${at}.carril must be text`);
    const prefijo = m.prefijo === undefined || m.prefijo === null ? null : m.prefijo;
    if (prefijo !== null && (typeof prefijo !== 'string' || !PREFIJO.test(prefijo))) return fail('bad_sala', `${at}.prefijo must be capitals and digits, for example CORE`);
    if (prefijo !== null && prefijos.has(prefijo)) return fail('bad_sala', `${at}.prefijo is repeated: ${prefijo}`);
    if (prefijo !== null) prefijos.add(prefijo);
    miembros.push({ nombre, ruta: path.resolve(dir, m.ruta.trim()), carril: m.carril ? m.carril.trim() || null : null, ...(prefijo !== null && { prefijo }) });
  }
  const nombre = typeof data.nombre === 'string' && data.nombre.trim() ? data.nombre.trim().slice(0, NAME_MAX) : path.basename(path.resolve(dir));
  return { ok: true, sala: { nombre, dir: path.resolve(dir), miembros } };
}

function parsePrs(stdout) {
  let list;
  try { list = JSON.parse(stdout); } catch { return null; }
  if (!Array.isArray(list)) return null;
  return list.filter((p) => p && Number.isInteger(p.number)).map((p) => ({
    number: p.number,
    title: clip(p.title),
    rama: clip(p.headRefName),
    draft: p.isDraft === true,
    ci: lib.summarizeChecks(Array.isArray(p.statusCheckRollup) ? p.statusCheckRollup : []).state,
  }));
}

async function readMember(m, sesiones, git, gh) {
  const out = { nombre: m.nombre, carril: m.carril, ruta: m.ruta, sesiones, rama: null, base: null, limpio: null, prs: [], siguiente: null, problemas: [] };
  const head = await git(m.ruta, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => null);
  if (!head || head.code !== 0) {
    out.problemas.push('no-repo');
    return out;
  }
  out.rama = clip(head.stdout);
  const [status, sym, prs] = await Promise.all([
    git(m.ruta, ['status', '--porcelain']).catch(() => null),
    git(m.ruta, ['symbolic-ref', 'refs/remotes/origin/HEAD']).catch(() => null),
    gh(m.ruta, ['pr', 'list', '--state', 'open', '--limit', '20', '--json', PR_FIELDS]).catch(() => null),
  ]);
  if (status && status.code === 0) out.limpio = status.stdout.trim() === '';
  else out.problemas.push('no-status');
  const base = lib.parseBaseBranch(sym && sym.code === 0 ? sym.stdout : '');
  out.base = clip(base);
  const show = await git(m.ruta, ['show', `origin/${base}:docs/ROADMAP.md`]).catch(() => null);
  const next = show && show.code === 0 ? lib.parseRoadmap(show.stdout).next : undefined;
  if (next === undefined) out.problemas.push('no-roadmap');
  else if (next) out.siguiente = { id: clip(next.id), entrega: clip(next.entrega) };
  const list = prs && prs.code === 0 ? parsePrs(prs.stdout) : null;
  if (list) out.prs = list;
  else out.problemas.push('gh-failed');
  return out;
}

// { sala, at, miembros: [...], avisos }. `roots`, `git`, `gh` and `alive` are injectable so tests need no real repos or sessions.
async function ronda({ sala, roots, git = realGit, gh = realGh, alive, now = () => new Date() } = {}) {
  const repos = sala.miembros.map((m, i) => ({ id: String(i), path: m.ruta }));
  const feed = readFeed({ ...(roots ? { roots } : {}), ...(alive ? { alive } : {}), repos });
  const miembros = await Promise.all(sala.miembros.map((m, i) => {
    const sesiones = (feed.sessions[String(i)] || []).map((s) => ({
      id: s.id, state: s.state, mode: s.mode, label: s.label,
      question: s.question ? { text: s.question.text, options: s.question.options, terminalOnly: s.question.terminalOnly } : null,
    }));
    return readMember(m, sesiones, git, gh);
  }));
  return { sala: sala.nombre, at: now().toISOString(), miembros, avisos: feed.warnings };
}

module.exports = { loadSala, ronda, SALA_FILE };
