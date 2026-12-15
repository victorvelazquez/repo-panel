'use strict';
const test = require('node:test');
const { after } = test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const { realRepoSkip } = require('./repo-in-temp.js');

const ROOT = path.join(__dirname, '..');
const SERVER = path.join(ROOT, 'server.js');
const SCRIPTS = path.join(ROOT, 'scripts');
const TRAY = path.join(SCRIPTS, 'tray.ps1');
const INSTALL = path.join(SCRIPTS, 'install-tray.ps1');
const UNINSTALL = path.join(SCRIPTS, 'uninstall-tray.ps1');
const WIN = process.platform === 'win32';
const opts = { skip: WIN ? false : 'the tray scripts are Windows only (PowerShell + System.Windows.Forms)' };
// The tests that run an install script (dry run) or need the repository outside temp: skipped in a copy inside the OS temp folder.
const realRepo = { skip: realRepoSkip(ROOT, 'tray') };
const PS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];

const children = [];
const dirs = [];
after(() => {
  for (const c of children) { try { process.kill(c.pid); } catch { /* already gone */ } }
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function tempConfig(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-panel-tray-'));
  dirs.push(dir);
  const file = path.join(dir, 'config.json');
  if (content !== undefined) fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
}

// `agent: false` opens a fresh connection every time. The default agent keeps sockets alive (Node 19+), and a
// socket to the server that a restart just ended would be reused while spawnSync still blocks the event loop.
const health = (port) => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 1500, agent: false }, (res) => {
    let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => { try { resolve(JSON.parse(d).app === 'repo-panel'); } catch { resolve(false); } });
  });
  req.on('timeout', () => req.destroy());
  req.on('error', () => resolve(false));
});

async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 150)); }
  return false;
}

async function startPanel(config) {
  const c = spawn(process.execPath, [SERVER], { env: { ...process.env, REPO_PANEL_CONFIG: config }, stdio: 'ignore' });
  children.push(c);
  const port = JSON.parse(fs.readFileSync(config, 'utf8')).port;
  assert.ok(await until(() => health(port)), 'the throwaway panel never answered /health');
  return c;
}

async function startUnrelated(port) {
  const code = `require('http').createServer((q, r) => r.end('{"app":"other"}')).listen(${port}, '127.0.0.1')`;
  const c = spawn(process.execPath, ['-e', code], { stdio: 'ignore' });
  children.push(c);
  assert.ok(await until(() => new Promise((r) => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); })));
  return c;
}

// Runs a script in Windows PowerShell 5.1; REPO_PANEL_CONFIG is always set explicitly so the real config.json is never read.
function ps(file, args, env) {
  const r = spawnSync('powershell.exe', [...PS, '-File', file, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60000 });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}
const jsonLine = (out) => JSON.parse(out.split(/\r?\n/).filter((l) => l.startsWith('{')).pop());

// RP403: ends the panel a -SelfTestRestart relaunched (conhost --headless node server.js), even when its test failed
// before reading newPid. First the newPid it reported, then, as a safety net, whatever listens on the throwaway port when
// /health there says repo-panel. Only a node.exe running server.js is ended, together with the headless conhost hosting it.
async function endThrowawayPanel(port, pid) {
  const ids = [Number(pid) || 0];
  const ports = (await health(port)) ? [port] : [];
  const cmd = [
    `$ids = @(${ids.join(',')}) + @(${ports.join(',') || '@()'} | ForEach-Object { Get-NetTCPConnection -LocalPort $_ -State Listen -ErrorAction SilentlyContinue | ForEach-Object OwningProcess })`,
    'foreach ($id in ($ids | Where-Object { $_ -gt 0 } | Sort-Object -Unique)) {',
    '  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id"',
    "  if (-not $p -or $p.Name -ne 'node.exe' -or $p.CommandLine -notmatch 'server\.js') { continue }",
    '  $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ParentProcessId)"',
    '  Stop-Process -Id $id -Force -ErrorAction SilentlyContinue',
    "  if ($parent -and $parent.Name -eq 'conhost.exe' -and $parent.CommandLine -match '--headless') { Stop-Process -Id $parent.ProcessId -Force -ErrorAction SilentlyContinue }",
    '}',
  ].join('\n');
  const r = spawnSync('powershell.exe', [...PS, '-Command', cmd], { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, `the throwaway panel cleanup failed: ${r.error || r.stderr}`);
}
const selfTest = (config, extra = []) => ps(TRAY, ['-SelfTest', '-ConfigPath', config, ...extra], { REPO_PANEL_CONFIG: config });

test('tray -SelfTest: reads the port from the config and sees the healthy throwaway panel and its owner', opts, async () => {
  const port = await freePort();
  const config = tempConfig({ port });
  const panel = await startPanel(config);
  const r = selfTest(config);
  assert.equal(r.code, 0, r.err);
  const j = jsonLine(r.out);
  assert.equal(j.port, port);
  assert.equal(j.healthy, true);
  assert.ok(j.listeners.includes(panel.pid));
  assert.ok(j.ownedListeners.includes(panel.pid));
  assert.deepEqual(j.menu, ['Open panel', 'Restart panel', 'Start panel', 'Restart tray', 'Quit tray']); // RP200: Restart tray
  assert.equal(typeof j.task, 'boolean');
  assert.equal(r.out.split(/\r?\n/).length, 1, 'exactly one line of output');
});

test('tray -SelfTest: an unused port is not healthy and has no listeners', opts, async () => {
  const port = await freePort();
  const r = selfTest(tempConfig({ port }));
  assert.equal(r.code, 0, r.err);
  const j = jsonLine(r.out);
  assert.equal(j.port, port);
  assert.equal(j.healthy, false);
  assert.deepEqual(j.listeners, []);
  assert.deepEqual(j.ownedListeners, []);
});

test('tray -SelfTest: a missing or invalid config falls back to port 4310 without crashing', opts, () => {
  for (const config of [tempConfig(), tempConfig('{ not json'), tempConfig({ port: 'abc' }), tempConfig({ port: 99999 })]) {
    const r = selfTest(config);
    assert.equal(r.code, 0, r.err);
    assert.equal(jsonLine(r.out).port, 4310);
  }
});

test('tray -SelfTest: an unrelated program on the port is listed but never owned', opts, async () => {
  const port = await freePort();
  const other = await startUnrelated(port);
  const r = selfTest(tempConfig({ port }));
  assert.equal(r.code, 0, r.err);
  const j = jsonLine(r.out);
  assert.ok(j.listeners.includes(other.pid));
  assert.deepEqual(j.ownedListeners, []);
  assert.equal(j.healthy, false);
});

test('tray -SelfTestRestart: ends and relaunches only the owned throwaway server', opts, async (t) => {
  const port = await freePort();
  const config = tempConfig({ port });
  const panel = await startPanel(config);
  const relaunched = {};
  t.after(() => endThrowawayPanel(port, relaunched.pid));
  const r = selfTest(config, ['-SelfTestRestart']);
  assert.equal(r.code, 0, r.err);
  const j = jsonLine(r.out);
  relaunched.pid = j.newPid;
  assert.equal(j.restarted, true);
  assert.equal(j.oldPid, panel.pid);
  assert.notEqual(j.newPid, panel.pid);
  assert.ok(await health(port), 'the relaunched server answers /health');
  assert.ok(await until(() => { try { process.kill(panel.pid, 0); return false; } catch { return true; } }, 5000), 'the old process is gone');
});

test('tray -SelfTestRestart: a node.cmd shim earlier on PATH does not break the relaunch', opts, async (t) => {
  const port = await freePort();
  const config = tempConfig({ port });
  const panel = await startPanel(config);
  const relaunched = {};
  t.after(() => endThrowawayPanel(port, relaunched.pid));
  const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-panel-shim-'));
  dirs.push(shimDir);
  fs.writeFileSync(path.join(shimDir, 'node.cmd'), ['@echo off', 'exit /b 1', ''].join(String.fromCharCode(13, 10)));
  const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const r = ps(TRAY, ['-SelfTest', '-ConfigPath', config, '-SelfTestRestart'], { REPO_PANEL_CONFIG: config, [pathKey]: shimDir + path.delimiter + process.env[pathKey] });
  assert.equal(r.code, 0, r.err);
  const j = jsonLine(r.out);
  relaunched.pid = j.newPid;
  assert.equal(j.restarted, true, 'the relaunch must use node.exe, not the shim');
  assert.equal(j.oldPid, panel.pid);
  assert.ok(await health(port), 'the relaunched server answers /health');
});

test('RP403: a -SelfTestRestart whose test failed before reading newPid leaves no panel on its port', opts, async (t) => {
  const port = await freePort();
  const config = tempConfig({ port });
  await startPanel(config);
  t.after(() => endThrowawayPanel(port));
  selfTest(config, ['-SelfTestRestart']); // the output is never read, as when an assertion fails first
  assert.ok(await health(port), 'the relaunched panel is up before the cleanup');
  await endThrowawayPanel(port);
  assert.ok(await until(async () => !(await health(port)), 5000), 'no panel answers on the throwaway port after the cleanup');
  assert.deepEqual(jsonLine(selfTest(config).out).listeners, [], 'nothing listens on the throwaway port');
});

test('RP403: the cleanup never ends an unrelated program, neither on the port nor by pid', opts, async () => {
  const port = await freePort();
  const other = await startUnrelated(port);
  await endThrowawayPanel(port, other.pid);
  process.kill(other.pid, 0); // throws if it was killed
});

test('tray -SelfTestRestart: never touches an unrelated program on the port', opts, async () => {
  const port = await freePort();
  const other = await startUnrelated(port);
  const r = selfTest(tempConfig({ port }), ['-SelfTestRestart']);
  assert.equal(r.code, 0, r.err);
  assert.equal(jsonLine(r.out).restarted, false);
  process.kill(other.pid, 0); // throws if it was killed
});

test('tray -SelfTestRestart: refuses to run when the config is outside the temp folder', realRepo, async () => {
  const port = await freePort();
  const tempCfg = tempConfig({ port });
  const panel = await startPanel(tempCfg);
  // The config really is outside the temp folder, but names the same port as the live throwaway server.
  const outside = path.join(ROOT, 'test', 'fixtures', `tray-outside-${process.pid}.json`);
  fs.writeFileSync(outside, JSON.stringify({ port }));
  try {
    const r = ps(TRAY, ['-SelfTestRestart', '-ConfigPath', outside], { REPO_PANEL_CONFIG: outside });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /temp/i);
    assert.equal(r.out, '');
    process.kill(panel.pid, 0); // still alive
    assert.ok(await health(port));
  } finally { fs.rmSync(outside, { force: true }); }
});

// Counts the tasks named repo-panel-tray. The count is compared before and after the dry run, because a machine where
// the tray was really installed already has one: the dry run must change nothing, whatever the starting state.
const trayTaskCount = () => spawnSync('powershell.exe', [...PS, '-Command', "@(Get-ScheduledTask -TaskName 'repo-panel-tray' -ErrorAction SilentlyContinue).Count"], { encoding: 'utf8' }).stdout.trim();

test('install-tray.ps1 -DryRun prints the task and action and registers nothing', realRepo, () => {
  const before = trayTaskCount();
  const r = ps(INSTALL, ['-DryRun'], {});
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /repo-panel-tray/);
  assert.match(r.out, /powershell\.exe/);
  assert.match(r.out, /-NoProfile -ExecutionPolicy Bypass -File/);
  assert.ok(r.out.includes(TRAY), 'names the full path of tray.ps1');
  assert.match(r.out, /dry run/i);
  assert.equal(trayTaskCount(), before, 'a dry run leaves the scheduled tasks as they were');
});

test('uninstall-tray.ps1 -DryRun registers or removes nothing', realRepo, () => {
  const r = ps(UNINSTALL, ['-DryRun'], {});
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /repo-panel-tray/);
  assert.match(r.out, /dry run/i);
});

test('the three tray scripts parse without errors in Windows PowerShell 5.1 and in PowerShell 7', opts, (t) => {
  const shells = ['powershell.exe', 'pwsh'].filter((s) => spawnSync(s, ['-NoProfile', '-Command', '1'], { encoding: 'utf8' }).status === 0);
  assert.ok(shells.includes('powershell.exe'));
  if (!shells.includes('pwsh')) t.diagnostic('pwsh not found: only Windows PowerShell 5.1 was checked');
  for (const shell of shells) {
    for (const file of [TRAY, INSTALL, UNINSTALL]) {
      const cmd = `$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}',[ref]$t,[ref]$e);if($e.Count){$e|ForEach-Object{$_.Message};exit 1}`;
      const r = spawnSync(shell, ['-NoProfile', '-Command', cmd], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${shell} ${path.basename(file)}: ${r.stdout}${r.stderr}`);
    }
  }
});

// ---------- RP27: the tray task runs without any console window ----------
// Closing the console window of a hidden powershell.exe killed the icon (task result 0xC000013A). Like the panel task, the
// tray task goes through conhost.exe --headless, which runs the program with no window to close.
const INSTALL_TEXT = fs.readFileSync(INSTALL, 'utf8').replace(/\r\n/g, '\n');
const installCode = INSTALL_TEXT.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');

test('install-tray.ps1 registers conhost.exe --headless with the full path of powershell.exe (script text only, never run)', () => {
  assert.match(installCode, /New-ScheduledTaskAction -Execute 'conhost\.exe'/);
  assert.match(installCode, /--headless/);
  assert.ok(/WindowsPowerShell\\v1\.0\\powershell\.exe/.test(installCode), 'names the full path of Windows PowerShell');
  assert.ok(!/-WindowStyle Hidden/.test(installCode), 'no hidden-window flag: there is no window at all');
  assert.ok(!/-Execute 'powershell\.exe'/.test(installCode), 'powershell.exe is no longer the task action itself');
});

test('install-tray.ps1 builds the argument once and registers the very text the dry run prints', () => {
  assert.match(installCode, /-Argument \$argument/);
  assert.equal(installCode.split('--headless').length - 1, 1, 'the argument is built once');
  // The refusal message says install-tray.ps1, which contains tray.ps1: count the script the task starts by its folder.
  assert.equal(installCode.split('scripts\\tray.ps1').length - 1, 1, 'and so is the script it starts');
  const dry = installCode.indexOf('if ($DryRun)');
  assert.ok(dry >= 0 && dry < installCode.indexOf('Register-ScheduledTask'), 'the dry-run exit comes before the registration');
});

test('install-tray.ps1 -DryRun describes the headless action and still registers nothing', realRepo, () => {
  const before = trayTaskCount();
  const r = ps(INSTALL, ['-DryRun'], {});
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Action:\s+conhost\.exe --headless /);
  assert.match(r.out, /WindowsPowerShell\\v1\.0\\powershell\.exe/);
  assert.match(r.out, /-NoProfile -ExecutionPolicy Bypass -File/);
  assert.ok(!/-WindowStyle Hidden/.test(r.out));
  assert.ok(r.out.includes(TRAY), 'names the full path of tray.ps1');
  assert.equal(trayTaskCount(), before);
});
