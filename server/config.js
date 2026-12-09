'use strict';
// Config file: groups of repos, rooms, snoozed PRs, dismissed warnings, adopted pi sessions, the pi runtime and the manual priority order. REPO_PANEL_CONFIG picks the file.
const fs = require('node:fs');
const path = require('node:path');
const lib = require('../lib.js');
const { HttpError } = require('./errors.js');

const ROOT = path.join(__dirname, '..');
const CONFIG_PATH = process.env.REPO_PANEL_CONFIG || path.join(ROOT, 'config.json');

// RP296: the autopilot of a repo, { mode, hold }. A mode the panel does not understand is off (it never turns on by a typo); `hold` keeps only
// relative path prefixes (no absolute path, no `..`) whose PRs the autopilot leaves open for the person, written the Git way (`/`, no leading
// `./` or `/`) so they match the paths of a PR. A repo with no hold list holds `public/` (the screens the person approves by looking), and so does
// a list whose entries are all unusable: only an explicit `[]` holds nothing. RP296f: `hold` is kept only when someone wrote it (the person
// chooses it; the autopilot requirement `autopilot-hold` reads that), so read it through holdOf, never `autopilot.hold`.
const AUTOPILOT_MODES = ['off', 'auto', 'auto-nowait'];
const DEFAULT_HOLD = ['public/'];
const gitPath = (p) => (typeof p === 'string' ? p.replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '') : p);
const holdPath = (p) => typeof p === 'string' && p.length > 0 && p.length <= 200 && !/[\x00-\x1f]/.test(p) && !/^(\/|[A-Za-z]:)/.test(p) && !p.split('/').includes('..');
function cleanAutopilot(v) {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const out = { mode: AUTOPILOT_MODES.includes(o.mode) ? o.mode : 'off' };
  if (Array.isArray(o.hold)) {
    const hold = [...new Set(o.hold.map(gitPath).filter(holdPath))];
    if (hold.length || !o.hold.length) out.hold = hold;
  }
  return out;
}
// RP298a: the autopilot a repo runs with. While its room has a mode set, the room's mode wins over the repo's own (and a value that is not a
// mode is off: a typo never turns it on); `room` names it. A repo in no room, or in a room without a mode, keeps its own. The hold list stays the repo's.
function effectiveAutopilot(repo, id, rooms) {
  const own = cleanAutopilot(repo && repo.autopilot);
  const room = (rooms || []).find((r) => r && Array.isArray(r.repos) && r.repos.includes(id) && Object.hasOwn(r, 'autopilot'));
  if (!room) return own;
  return { ...own, mode: AUTOPILOT_MODES.includes(room.autopilot) ? room.autopilot : 'off', room: room.name };
}

// The paths the autopilot holds for a repo: its chosen list, or `public/` when there is none.
const holdOf = (a) => (a && Array.isArray(a.hold) ? a.hold : [...DEFAULT_HOLD]);
// The hold entries the panel cannot use (POST /api/autopilot refuses them instead of dropping them).
const badHold = (list) => list.filter((p) => !holdPath(gitPath(p)));

// Keeps per-repo settings ("base": the branch work is merged into; "roadmap": its plan file; "autopilot", RP296) across a save.
function loadRepo(r) {
  if (typeof r === 'string') return { path: r };
  const roadmap = lib.safeRelPath(r.roadmap);
  return {
    path: r.path,
    ...(typeof r.base === 'string' && r.base ? { base: r.base } : {}),
    ...(roadmap ? { roadmap } : {}),
    ...(r.autopilot !== undefined ? { autopilot: cleanAutopilot(r.autopilot) } : {}),
  };
}

function cleanPriority(list) {
  const seen = new Set();
  return list.filter((n) => typeof n === 'string').map((n) => n.trim())
    .filter((n) => n && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()));
}

function cleanIds(list) {
  const seen = new Set();
  return list.filter((n) => typeof n === 'string' && n && !seen.has(n) && seen.add(n));
}

const ROOM_NAME_MAX = 60;

// Why a (trimmed) room name cannot be used, or null. `taken` holds the lowercase names already in use.
function nameProblem(name, taken) {
  if (!name) return 'name is empty';
  if (name.length > ROOM_NAME_MAX) return `name is longer than ${ROOM_NAME_MAX} characters`;
  if (taken.has(name.toLowerCase())) return 'name is already used by another room';
  return null;
}

const pathProblem = (p) => (typeof p === 'string' && path.isAbsolute(p) ? null : 'path must be absolute');

const ROOMS_NOT_LIST = 'rooms: must be a list';

// Held under a symbol so it is never written to the file: what loadConfig could not use, kept for saveConfig.
const ROOM_INFO = Symbol('rooms');

// A room is a repo where the user coordinates a group of repos: { name, path (absolute), repos: [repoId] }.
// Names are unique (case-insensitive, first wins) and a repo id belongs to at most one room. An entry the panel
// does not understand is not used, but it is reported in `issues` and kept in `invalid` (with its position) so
// that a save writes it back untouched: a typo must never erase a room.
function cleanRooms(list) {
  const names = new Set();
  const members = new Set();
  const rooms = [];
  const issues = [];
  const invalid = [];
  list.forEach((r, index) => {
    let problem = null;
    if (!r || typeof r !== 'object' || Array.isArray(r)) problem = 'entry is not an object';
    else if (typeof r.name !== 'string') problem = 'name must be text';
    else if (typeof r.path !== 'string') problem = 'path must be text';
    else problem = nameProblem(r.name.trim(), names) || pathProblem(r.path);
    if (problem) { issues.push(`rooms[${index}]: ${problem}`); invalid.push({ index, raw: r }); return; }
    const name = r.name.trim();
    names.add(name.toLowerCase());
    const repos = cleanIds(Array.isArray(r.repos) ? r.repos : []).filter((id) => !members.has(id));
    for (const id of repos) members.add(id);
    // RP300: the cap of the room's orders is kept as typed, so a save never erases it; server/roomorders.js decides if it is usable.
    // RP298a: the room's autopilot mode is kept as typed too; effectiveAutopilot reads a value that is not a mode as off.
    rooms.push({ name, path: r.path, repos, ...(r.cap !== undefined ? { cap: r.cap } : {}), ...(r.autopilot !== undefined ? { autopilot: r.autopilot } : {}) });
  });
  return { rooms, issues, invalid };
}

const SESSION_ID = /^[A-Za-z0-9._-]{1,80}$/;

// Adopted pi sessions, { "<repoId>" | "room:<name>": { id, name, adoptedAt } }; an invalid entry is ignored.
function cleanSessions(map) {
  const out = {};
  if (!map || typeof map !== 'object' || Array.isArray(map)) return out;
  for (const [key, v] of Object.entries(map)) {
    if (!key || !v || typeof v !== 'object' || typeof v.id !== 'string' || !SESSION_ID.test(v.id)) continue;
    if (typeof v.name !== 'string' || typeof v.adoptedAt !== 'string' || Number.isNaN(Date.parse(v.adoptedAt))) continue;
    out[key] = { id: v.id, name: v.name.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 100), adoptedAt: v.adoptedAt };
  }
  return out;
}

const PI_RUNTIMES = ['auto', 'gentle-shell', 'pi'];
// F2: the permission mode GET /api/attention expects of every open session (the modes a session reports); the panel never sets it.
const PERMISSION_MODES = ['normal', 'auto', 'yolo', 'super-yolo'];

// The `pi` setting: which pi the panel runs. `runtime` is one of PI_RUNTIMES; `command` and `agentDir` are only ever written by hand in
// the file (the browser cannot set them) and are validated again before use. Anything else is dropped.
// RP106b: the options of the chat. Only booleans are read, and `showResults` is true ONLY for the value true (anything else is off): it lets the page ask for the
// start of the text of a tool result, which can hold secrets.
const cleanChat = (v) => ({ showResults: !!v && typeof v === 'object' && v.showResults === true });

function cleanPi(v) {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  if (PI_RUNTIMES.includes(v.runtime)) out.runtime = v.runtime;
  if (typeof v.command === 'string') out.command = v.command;
  if (typeof v.agentDir === 'string') out.agentDir = v.agentDir;
  if (PERMISSION_MODES.includes(v.permissionMode)) out.permissionMode = v.permissionMode;
  return out;
}

// Remote access (RP177): kept as typed (host trimmed and lowercased) so a typo is never erased by a save; server/remote.js decides if it is usable.
function cleanRemote(v) {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  if (typeof v.host === 'string') out.host = v.host.trim().toLowerCase();
  if (typeof v.secret === 'string') out.secret = v.secret;
  return out;
}

function loadConfig() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { /* first run */ }
  const cleaned = Array.isArray(cfg.rooms) ? cleanRooms(cfg.rooms) : null;
  const out = {
    port: Number(cfg.port) || 4310,
    groups: Array.isArray(cfg.groups) ? cfg.groups.map((g) => ({
      name: String(g.name),
      repos: (g.repos || []).map(loadRepo),
    })) : [],
    // PRs the user parked, as "<repoId>:<number>" keys.
    snoozed: Array.isArray(cfg.snoozed) ? cfg.snoozed.filter((k) => typeof k === 'string') : [],
    // Repos whose "requirements missing" warning the user hid; written back only when present.
    ...(Array.isArray(cfg.dismissed) ? { dismissed: cleanIds(cfg.dismissed) } : {}),
    // Rooms the user declared by hand; written back only when present.
    ...(cleaned ? { rooms: cleaned.rooms } : {}),
    // F1: the repos GET /api/attention looks at when no room is named; written back only when present.
    ...(cfg.attentionRepos !== undefined ? { attentionRepos: Array.isArray(cfg.attentionRepos) ? cleanIds(cfg.attentionRepos) : [] } : {}),
    // The pi session the panel adopted per repo and room; written back only when present.
    ...(cfg.sessions !== undefined ? { sessions: cleanSessions(cfg.sessions) } : {}),
    // Which pi the panel runs; written back only when present.
    ...(cfg.pi !== undefined ? { pi: cleanPi(cfg.pi) } : {}),
    // Chat options; written back only when present.
    ...(cfg.chat !== undefined ? { chat: cleanChat(cfg.chat) } : {}),
    // Remote access (host and login secret); written back only when present.
    ...(cfg.remote !== undefined ? { remote: cleanRemote(cfg.remote) } : {}),
    // Optional manual order of the "Go work on" strip; written back only when present.
    ...(Array.isArray(cfg.priority) ? { priority: cleanPriority(cfg.priority) } : {}),
  };
  if (cleaned) out[ROOM_INFO] = { issues: cleaned.issues, invalid: cleaned.invalid };
  else if (cfg.rooms !== undefined) out[ROOM_INFO] = { issues: [ROOMS_NOT_LIST], invalid: [], notList: { value: cfg.rooms } };
  return out;
}

// Short reasons for the `rooms` entries of config.json that the panel ignores (empty when all are fine).
const roomIssues = (cfg) => (cfg[ROOM_INFO] ? cfg[ROOM_INFO].issues : []);

// Puts the ignored room entries back where they were, and a `rooms` that was not a list back as it was.
function withIgnoredRooms(cfg) {
  const info = cfg[ROOM_INFO];
  if (!info) return cfg;
  if (info.notList) return cfg.rooms === undefined ? { ...cfg, rooms: info.notList.value } : cfg;
  if (!info.invalid.length || !Array.isArray(cfg.rooms)) return cfg;
  const rooms = cfg.rooms.slice();
  for (const { index, raw } of info.invalid) rooms.splice(Math.min(index, rooms.length), 0, raw);
  return { ...cfg, rooms };
}

function saveConfig(cfg) {
  const tmp = `${CONFIG_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(withIgnoredRooms(cfg), null, 2));
  fs.renameSync(tmp, CONFIG_PATH);
}

function findRepo(id) {
  for (const g of loadConfig().groups) {
    for (const r of g.repos) if (lib.repoId(r.path) === id) return { ...r, id, group: g.name };
  }
  throw new HttpError(404, 'Unknown repository');
}

// The room a repo belongs to, or null.
function roomOf(id) {
  return (loadConfig().rooms || []).find((r) => r.repos.includes(id)) || null;
}

// Paths compare by text: slashes, trailing slashes and case do not matter (no path.resolve, so it behaves the same on Linux).
const normPath = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

// The room whose folder is `p`, or null. The repo that is a room's folder is the room itself, not one of its members.
function roomByPath(p) {
  if (typeof p !== 'string' || !p) return null;
  const want = normPath(p);
  return (loadConfig().rooms || []).find((r) => normPath(r.path) === want) || null;
}

// RP218: the repo of a group whose folder is `p` (compared like roomByPath), with its id and group, or null. A room is a repo of a group: its folder gets the chat and the git state of any repo.
function repoByPath(p) {
  if (typeof p !== 'string' || !p) return null;
  const want = normPath(p);
  for (const g of loadConfig().groups) {
    for (const r of g.repos) if (normPath(r.path) === want) return { ...r, id: lib.repoId(r.path), group: g.name };
  }
  return null;
}

module.exports = { loadConfig, saveConfig, findRepo, cleanAutopilot, effectiveAutopilot, holdOf, badHold, AUTOPILOT_MODES, roomOf, roomByPath, repoByPath, roomIssues, PI_RUNTIMES, PERMISSION_MODES, nameProblem, pathProblem, ROOM_NAME_MAX, ROOMS_NOT_LIST };
