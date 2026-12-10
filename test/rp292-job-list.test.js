'use strict';
// RP292 (C4 of MEJORAS, 28-nov): POST /api/pi refused a delivery with 409 «1 background job running» while job_list showed the lane's jobs stopped. Two changes:
// (1) the count follows job_list: an answer of job_list (not an error) lists the session's jobs, so a job it shows stopped or exited is over (a job it does not list, or with a status nobody knows, still counts:
//     a job started in the same turn may not be in the list yet, and a wrong end would let a delivery reach a session that still runs one);
// (2) the 409 names what it sees: the jobId of a job (`job-2`) and the taskId of a background subagent (`subagent <taskId>`). The label and the outputPath of a job never leave the server (RP105).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp292-'));
const sessionsBase = path.join(scratch, 'sessions');
const repoDir = path.join(scratch, 'repo');
for (const d of [sessionsBase, repoDir]) fs.mkdirSync(d);
const configFile = path.join(scratch, 'config.json');
process.env.REPO_PANEL_CONFIG = configFile;
process.env.REPO_PANEL_SESSIONS_DIR = sessionsBase;
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));

const lib = require('../lib.js');
const S = require('../server/sessions.js');
const J = require('../server/jobs.js');
const { piSend } = require('../server/pi.js');
const { createServer } = require('../server/http.js');

const T0 = Date.parse('2026-11-28T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const SEC = 'SECRET-LABEL-DO-NOT-LEAK';
const logOf = (n) => `C:\\Temp\\${SEC}\\gentle-jobs-x\\job-${n}.log`;
const toolResult = (tool, details, at, text = `${SEC} result`, isError = false) => ({ type: 'message', timestamp: iso(T0 + at), message: { role: 'toolResult', toolName: tool, content: [{ type: 'text', text }], details, isError } });
const gj = (n, o = {}) => ({ gentleJobs: { jobId: o.jobId || `job-${n}`, kind: 'command', label: SEC, status: o.status || 'running', exitCode: null, outputPath: logOf(n) } });
const jobStart = (n, at = 1000, o) => toolResult('bash_background', gj(n, o), at);
const agentStart = (id, at = 1000) => toolResult('subagent_run', { gentleAgents: { taskId: id, agent: 'a', label: SEC, mode: 'background', status: 'running' } }, at);
// The answer of job_list, as Gentle Shell writes it: one line per job, `jobId · status · label · time · outputPath`, and the count in details.
const listLine = (n, status) => `job-${n} · ${status} · ${SEC} · 1m 2s · ${logOf(n)}`;
const jobList = (rows, at = 3000) => toolResult('job_list', { gentleJobs: { count: rows.length } }, at, rows.map(([n, st]) => listLine(n, st)).join('\n'));
const noJobs = (at = 3000) => toolResult('job_list', {}, at, 'No background jobs in this session.');
const monitorStart = (n, at = 1000) => toolResult('monitor', gj(n), at);
const count = (entries) => J.countPending(entries, { since: T0 });
const names = (entries) => J.pendingNames(entries, { since: T0 });

// ---------- the count follows job_list ----------
test('l1: the MEJORAS case: two jobs started, job_list shows them stopped and exited, and none is pending', () => {
  const entries = [jobStart(1), jobStart(2, 1100), jobList([[1, 'stopped'], [2, 'exited 0']])];

  assert.equal(count(entries), 0);
});

test('l2: ABUSE: a job that job_list shows running, one it does not list and one with a status nobody knows still count', () => {
  const entries = [jobStart(1), jobStart(2, 1100), jobStart(3, 1200), jobStart(4, 1300), jobList([[1, 'stopped'], [2, 'running'], [4, 'paused']])];

  assert.deepEqual(names(entries), ['job-2', 'job-3', 'job-4']);
});

test('l3: ABUSE: a job_list with no jobs ends nothing (a job of the same turn may not be in it yet), and job_list never ends a background subagent', () => {
  const entries = [jobStart(1), agentStart('t-1'), noJobs(), jobList([[1, 'stopped']], 3100)];

  assert.equal(count([jobStart(1), noJobs()]), 1);
  assert.deepEqual(names(entries), ['subagent t-1']);
});

test('l6: a monitor that job_list shows «monitor running» still counts, and one shown «monitor stopped» is over', () => {
  const running = [monitorStart(64), jobList([[63, 'running'], [64, 'monitor running']])];
  const stopped = [monitorStart(64), jobList([[64, 'monitor stopped']])];

  assert.deepEqual(names(running), ['job-64']);
  assert.equal(count(stopped), 0);
});

test('l4: a job started after the job_list counts', () => {
  const entries = [jobStart(1), jobList([[1, 'stopped']]), jobStart(2, 4000)];

  assert.deepEqual(names(entries), ['job-2']);
});

test('l5: ABUSE: a job_list that is an error, says something else, or whose lines do not match its count changes nothing', () => {
  const start = [jobStart(1)];
  const bad = [
    toolResult('job_list', {}, 3000, 'Auto decision expired during mode lookup. The action was not run.', true),
    toolResult('job_list', { gentleJobs: { count: 1 } }, 3000, listLine(1, 'stopped'), true),
    toolResult('job_list', {}, 3000, 'something else'),
    toolResult('job_list', { gentleJobs: { count: 2 } }, 3000, listLine(1, 'stopped')),
    toolResult('job_list', { gentleJobs: { count: 1 } }, 3000, `not a job · stopped · x · 1s · ${logOf(1)}`),
    toolResult('job_list', { gentleJobs: { count: '1' } }, 3000, listLine(1, 'stopped')),
  ];

  for (const e of bad) assert.equal(count([...start, e]), 1, JSON.stringify(e.message.content));
});

// ---------- the names ----------
test('n1: a job is named by its jobId and a background subagent by its taskId; a jobId or taskId that is not one gives no name; the label and the path never appear', () => {
  const entries = [jobStart(1), agentStart('mxi6j5gh-1-s4pe'), jobStart(3, 1300, { jobId: `${SEC} job-3` }), agentStart('a b/../c')];

  assert.equal(count(entries), 4);
  assert.deepEqual(names(entries), ['job-1', 'subagent mxi6j5gh-1-s4pe']);
  assert.ok(!JSON.stringify(names(entries)).includes(SEC));
});

// ---------- the 409 of piSend ----------
const fakeHost = () => { const sent = []; return { sent, status: async () => ({ state: 'idle' }), prompt: async (id, t) => { sent.push(t); return { disposition: 'started' }; } }; };
const REPO = { id: 'r1', path: repoDir };
const refusal = (p) => p.then(() => null, (e) => [e.status, e.message]);

test('p1: the 409 names the jobs it sees and sends nothing', async () => {
  const h = fakeHost();

  const one = await refusal(piSend(REPO, 'flow-ship', h, undefined, { jobs: () => 1, jobNames: () => ['job-2'] }));
  const two = await refusal(piSend(REPO, 'flow-pr', h, undefined, { jobs: () => 2, jobNames: () => ['job-2', 'subagent t-1'] }));

  assert.deepEqual(one, [409, 'The session still has 1 background job running (job-2): wait for it to finish']);
  assert.deepEqual(two, [409, 'The session still has 2 background jobs running (job-2, subagent t-1): wait for them to finish']);
  assert.deepEqual(h.sent, []);
});

test('p2: without names the 409 keeps its text, and more than five names end with how many more', async () => {
  const many = ['job-1', 'job-2', 'job-3', 'job-4', 'job-5', 'job-6', 'job-7'];

  const plain = await refusal(piSend(REPO, 'flow-ship', fakeHost(), undefined, { jobs: () => 1 }));
  const empty = await refusal(piSend(REPO, 'flow-ship', fakeHost(), undefined, { jobs: () => 1, jobNames: () => [] }));
  const broken = await refusal(piSend(REPO, 'flow-ship', fakeHost(), undefined, { jobs: () => 1, jobNames: () => { throw new Error('x'); } }));
  const long = await refusal(piSend(REPO, 'flow-ship', fakeHost(), undefined, { jobs: () => 7, jobNames: () => many }));

  for (const r of [plain, empty, broken]) assert.deepEqual(r, [409, 'The session still has 1 background job running: wait for it to finish']);
  assert.deepEqual(long, [409, 'The session still has 7 background jobs running (job-1, job-2, job-3, job-4, job-5 and 2 more): wait for them to finish']);
});

// ---------- through the route, from the session file ----------
const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

async function postShip(lines) {
  const sid = `s292x${Math.random().toString(36).slice(2, 8)}`;
  const dir = S.sessionsDirFor(repoDir, sessionsBase);
  fs.mkdirSync(dir, { recursive: true });
  const header = { type: 'session', version: 3, id: sid, timestamp: iso(T0), cwd: repoDir };
  fs.writeFileSync(path.join(dir, `2026-11-28T10-00-00-000Z_${sid}.jsonl`), [header, ...lines].map((l) => JSON.stringify(l)).join('\n') + '\n');
  const id = lib.repoId(repoDir);
  const port = await freePort();
  fs.writeFileSync(configFile, JSON.stringify({ port, groups: [{ name: 'g', repos: [{ path: repoDir }] }], sessions: { [id]: { id: sid, name: 'panel:x', adoptedAt: iso(T0) } } }));
  const h = fakeHost();
  const server = createServer(port, { rpcHost: { ...h, startedAtOf: () => T0, closeAll() {} }, sessionsDir: sessionsBase, requirements: async () => { throw new Error('must not be read'); }, prs: async () => ({ repo: {}, prs: [] }), noSummaryStore: true });
  await new Promise((ok) => server.listen(port, '127.0.0.1', ok));
  const request = (method, p, body, token) => new Promise((ok, ko) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { ...(token ? { 'x-token': token } : {}), 'content-type': 'application/json' } }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => ok({ status: res.statusCode, body: d })); });
    req.on('error', ko);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  try {
    const token = /name="?token"? content="([0-9a-f]+)"/.exec((await request('GET', '/')).body)[1];
    const r = await request('POST', '/api/pi', { id, command: 'flow-ship' }, token);
    return { status: r.status, body: r.body, sent: h.sent };
  } finally { await new Promise((ok) => server.close(ok)); }
}

test('h1: POST /api/pi: with the lane\'s jobs stopped in job_list there is no 409; with one running, the 409 names it and the label and path stay in the server', async () => {
  const stopped = await postShip([jobStart(1), jobStart(2, 1100), jobList([[1, 'stopped'], [2, 'stopped']])]);
  const running = await postShip([jobStart(1), jobStart(2, 1100), jobList([[1, 'stopped'], [2, 'running']])]);

  assert.equal(stopped.status, 200);
  assert.deepEqual(stopped.sent, ['/flow-ship']);
  assert.deepEqual([running.status, JSON.parse(running.body).error], [409, 'The session still has 1 background job running (job-2): wait for it to finish']);
  assert.deepEqual(running.sent, []);
  assert.ok(!running.body.includes(SEC));
});
