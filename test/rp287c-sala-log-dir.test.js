'use strict';

// RP287c: the room skills keep the log of a room of sala.json that is not in config.json. `sala-bitacora.js --dir <room folder>` uses the
// log folder where `sala.js orden` already writes its orders: bitacora/<name of sala.json>/ next to config.json.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { createBitacora, roomLogDir } = require('../server/bitacora.js');

const CLI = path.join(__dirname, '..', 'scripts', 'sala-bitacora.js');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rp287c-'));
const config = path.join(scratch, 'config.json');
fs.writeFileSync(config, JSON.stringify({ repos: [], rooms: [] }));
const env = { ...process.env, REPO_PANEL_CONFIG: config, BITACORA_ESTADO: '' };
const room = path.join(scratch, 'room');
fs.mkdirSync(room);
fs.writeFileSync(path.join(room, 'sala.json'), JSON.stringify({ nombre: 'Erp Norte', miembros: [{ nombre: 'api', ruta: '../api' }] }));
const orderLog = roomLogDir(path.join(scratch, 'bitacora'), 'Erp Norte');

test('--dir writes and reads the log of a room of sala.json outside config.json, in the folder its orders use', () => {
  assert.equal(execFileSync(process.execPath, [CLI, '--dir', room, 'evento'], { env, input: '{"tipo":"aviso","texto":"desde la skill"}' }).toString(), 'ok\n');
  createBitacora({ dir: orderLog }).evento({ tipo: 'orden', texto: 'orden de la CLI' });
  const out = execFileSync(process.execPath, [CLI, '--dir', room, 'leer', '--todo'], { env }).toString();
  assert.match(out, /"texto":"desde la skill"/);
  assert.match(out, /"texto":"orden de la CLI"/);
  assert.equal(execFileSync(process.execPath, [CLI, '--dir', room, 'registrar', 'operativa', 's1', 'Sala'], { env }).toString(), 'registered operativa\n');
  assert.equal(execFileSync(process.execPath, [CLI, '--dir', room, 'sesion', 'operativa'], { env }).toString(), 's1\n');
});

test('sesion of a role nobody registered prints nothing and exits 2, so the skills never pass an empty --session on', () => {
  const r = spawnSync(process.execPath, [CLI, '--dir', room, 'sesion', 'planeamiento'], { env });
  assert.equal(r.status, 2);
  assert.equal(r.stdout.toString(), '');
});

test('--dir without a usable sala.json, or with --sala too, exits 2 and writes nothing', () => {
  const empty = path.join(scratch, 'empty');
  fs.mkdirSync(empty);
  const none = spawnSync(process.execPath, [CLI, '--dir', empty, 'evento'], { env, input: '{"tipo":"aviso","texto":"x"}' });
  assert.equal(none.status, 2);
  assert.match(none.stderr.toString(), /sala\.json/);
  assert.equal(none.stdout.toString(), '');
  const both = spawnSync(process.execPath, [CLI, '--dir', room, '--sala', 'Erp Norte', 'leer'], { env });
  assert.equal(both.status, 2);
  assert.equal(both.stdout.toString(), '');
  assert.deepEqual(fs.readdirSync(scratch).sort(), ['bitacora', 'config.json', 'empty', 'room']);
  assert.deepEqual(fs.readdirSync(path.join(scratch, 'bitacora')), ['erp-norte']);
});
