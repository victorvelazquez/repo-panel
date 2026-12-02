'use strict';
// Requirements of a repo to show well in the panel, plus the per-machine prerequisites. The panel only
// detects: it reads the remote base branch and never writes to another repo (the agent applies the remedies).
const fs = require('node:fs');
const path = require('node:path');
const checks = require('../checks.js');
const { HttpError } = require('./errors.js');
const lib = require('../lib.js');
const { run, git, firstLine } = require('./exec.js');
const { roomOf, roomByPath } = require('./config.js');
const { remoteFile } = require('./roadmap.js');
const { resolveRuntime } = require('./piruntime.js');

const REGISTRY_PATH = path.join(__dirname, '..', 'requirements.json');
let registry = null;

function loadRegistry() {
  if (registry) return registry;
  let parsed = null;
  try { parsed = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8')); } catch { /* reported below */ }
  if (!parsed || !Array.isArray(parsed.requirements)) throw new HttpError(500, 'requirements.json is missing or invalid');
  registry = parsed;
  return registry;
}

// Whether Git ignores .panel/state.json in the repo's working tree (a local fact, not read from the base branch):
// `git check-ignore -q` exits 0 when ignored and 1 when not; anything else (no repo, no folder, git missing) is unavailable.
async function panelIgnored(repo, gitRun) {
  const r = await gitRun(repo.path, ['check-ignore', '-q', '.panel/state.json']).catch(() => null);
  if (r && r.code === 0) return { available: true, ignored: true };
  if (r && r.code === 1) return { available: true, ignored: false };
  return { available: false, reason: 'error' };
}

// Reads the files of `paths` ({ role: relative path }) from the remote base branch and evaluates `list` of the registry.
async function evaluateRepo(repo, paths, list, room, local = null, extra = {}) {
  const reg = loadRegistry();
  const roles = Object.keys(paths);
  const read = await Promise.all(roles.map((role) => remoteFile(repo, paths[role])));
  const files = Object.fromEntries(roles.map((role, i) => [role, { ...read[i], path: paths[role] }]));
  // Every read resolves the same base, so the first one tells whether it exists.
  const first = read[0];
  const status = first.reason === 'no-repo' || first.reason === 'no-base' ? first.reason : 'ok';
  const base = { status, name: first.base };
  const { results, summary } = checks.evaluate(reg, { ...extra, base, files, room, local }, list);
  return { available: status === 'ok', base: first.base || null, results, summary };
}

// A repo that belongs to a room also gets the member-only requirements and a `room` field; any other repo's answer is unchanged.
// The repo that is the folder of a room is judged with the room requirements instead ({ isRoom: true }). It is looked up
// only when `room` was omitted, or through `roomRepo`; an explicit null room stays hermetic (it never reads the config).
async function requirementsFor(repo, room, { git: gitRun = git, roomRepo } = {}) {
  const omitted = room === undefined;
  if (omitted) room = roomOf(repo.id);
  const own = roomRepo !== undefined ? roomRepo : (omitted ? roomByPath(repo.path) : null);
  if (own) {
    const out = await roomRequirementsFor({ ...own, id: repo.id, path: repo.path });
    return { ...out, room: { name: own.name }, isRoom: true };
  }
  const paths = { agents: 'AGENTS.md', roadmap: repo.roadmap || 'docs/ROADMAP.md', adoption: 'docs/ORQUESTACION.md' };
  const local = { panelIgnored: await panelIgnored(repo, gitRun) };
  const out = await evaluateRepo(repo, paths, 'requirements', room ? { name: room.name } : null, local);
  return room ? { ...out, room: { name: room.name } } : out;
}

// The room repo itself: AGENTS.md and the link map, which lives at the root or under estrategia/.
function roomRequirementsFor(room) {
  const repo = { id: room.id || lib.repoId(room.path), path: room.path };
  return evaluateRepo(repo, { agents: 'AGENTS.md', enlaces: 'ENLACES.md', enlacesAlt: 'estrategia/ENLACES.md' }, 'roomRequirements', null);
}

// RP296f: what the repo needs before its autopilot turns on (`autopilotRequirements`): `ready` when the base branch was read and every required
// one passes; `missing` names the required ids that do not. The hold list comes from config.json: the person writes it, never the agent.
async function autopilotRequirementsFor(repo) {
  const holdChosen = !!(repo.autopilot && Array.isArray(repo.autopilot.hold));
  const paths = { agents: 'AGENTS.md', roadmap: repo.roadmap || 'docs/ROADMAP.md' };
  const out = await evaluateRepo({ ...repo, id: repo.id || lib.repoId(repo.path) }, paths, 'autopilotRequirements', null, null, { autopilot: { holdChosen } });
  const missing = out.results.filter((r) => r.level === 'required' && r.status !== 'pass').map((r) => r.id);
  return { ...out, ready: out.available && out.summary.ready, missing, holdChosen };
}

const TOOLS = [
  { id: 'git', cmd: 'git', args: ['--version'] },
  { id: 'gh', cmd: 'gh', args: ['auth', 'status'] },
];

// RPC1a: the pi item says which runtime the panel uses, its version and how it was chosen (or why none can be).
async function piItem(resolve) {
  const r = await Promise.resolve().then(resolve).catch(() => null);
  if (!r) return { id: 'pi', ok: false, detail: 'could not detect pi' };
  if (!r.active) return { id: 'pi', ok: false, detail: r.problem || 'not available' };
  return { id: 'pi', ok: true, detail: `${r.active.label}${r.active.version ? ` ${r.active.version}` : ''} (${r.mode})` };
}

// The runner and the pi detection are injectable so tests do not need the real tools. A missing tool is ok:false, never an error.
async function prerequisites(runner = run, resolve = () => resolveRuntime()) {
  const items = await Promise.all(TOOLS.map(async ({ id, cmd, args }) => {
    const r = await runner(cmd, args, { timeout: 15000 }).catch(() => ({ code: -1, stdout: '', stderr: '' }));
    const ok = r.code === 0;
    const detail = ok ? firstLine(r.stdout) || firstLine(r.stderr) : firstLine(r.stderr) || firstLine(r.stdout);
    return { id, ok, detail: detail || (ok ? 'ok' : 'not available') };
  }));
  return { items: [...items, await piItem(resolve)] };
}

// The version of the whole set of rules, written in requirements.json: the order cites it and each repo records it.
const padronVersion = () => loadRegistry().padron || null;

module.exports = { requirementsFor, roomRequirementsFor, autopilotRequirementsFor, prerequisites, padronVersion };
