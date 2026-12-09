#!/usr/bin/env node
'use strict';
// RP285: the room log from the command line, with the panel off. The commands of upen-ceo's bitacora.mjs, plus presencia.
// The folder is BITACORA_ESTADO (the variable of bitacora.mjs, so the log upen-ceo writes today reads the same), or with --sala <name> the
// log the panel keeps for that room of config.json (bitacora/<room>/ next to config.json; REPO_PANEL_CONFIG picks the file), or with
// --dir <room folder> the same folder for the name of its sala.json (RP287c).
// Exit 0 done, 2 refused or bad usage (the reason on stderr).

const fs = require('node:fs');
const path = require('node:path');
const { createBitacora, roomLogDir } = require('../server/bitacora.js');

const USAGE = 'usage: node scripts/sala-bitacora.js [--sala <room> | --dir <room folder>] <command>\n'
  + '  registrar <operativa|planeamiento> <sessionId> [name]   register the session of a role\n'
  + '  sesion <operativa|planeamiento>                         print the registered session id\n'
  + '  evento                                                  append the JSON event read from stdin\n'
  + '  leer [--todo]                                           events after the read mark (JSONL)\n'
  + '  marcar                                                  move the read mark to now\n'
  + '  pendientes                                              decisions without an answer (JSONL)\n'
  + '  presencia                                               presence and deadline in minutes\n'
  + '  arranque                                                compact handover for a new session\n'
  + '--dir takes the room name from sala.json in that folder, in config.json or not.\n'
  + 'Without --sala or --dir, the folder is BITACORA_ESTADO.\n';

const fail = (message) => { process.stderr.write(`${message}\n`); process.exit(2); };

function folder(argv) {
  const i = argv.indexOf('--sala');
  const d = argv.indexOf('--dir');
  // The folder of config.json, as the server computes it (server/http.js).
  const configDir = process.env.REPO_PANEL_CONFIG ? path.dirname(process.env.REPO_PANEL_CONFIG) : path.join(__dirname, '..');
  if (d !== -1) {
    // RP287c: a room of sala.json, in config.json or not: the log folder where `sala.js orden` writes its orders.
    const dir = argv[d + 1];
    if (i !== -1 || !dir || dir.startsWith('--')) fail(USAGE);
    const loaded = require('../server/ronda.js').loadSala(dir);
    if (!loaded.ok) fail(`${loaded.error.code}: ${loaded.error.message}`);
    // RP298a: the presence comes from the mode of the config.json room with the sala's name when it has one, as with --sala.
    const room = (require('../server/config.js').loadConfig().rooms || []).find((r) => r.name.toLowerCase() === loaded.sala.nombre.toLowerCase());
    return { dir: roomLogDir(path.join(configDir, 'bitacora'), loaded.sala.nombre), modo: room && Object.hasOwn(room, 'autopilot') ? room.autopilot : undefined, rest: argv.filter((_, j) => j !== d && j !== d + 1) };
  }
  if (i === -1) {
    if (!process.env.BITACORA_ESTADO) fail(`Give --sala <room> or set BITACORA_ESTADO\n${USAGE}`);
    return { dir: process.env.BITACORA_ESTADO, rest: argv };
  }
  const name = argv[i + 1];
  if (!name || name.startsWith('--')) fail(USAGE);
  const { loadConfig } = require('../server/config.js');
  const room = (loadConfig().rooms || []).find((r) => r.name.toLowerCase() === name.trim().toLowerCase());
  if (!room) fail(`Unknown room: ${name}`);
  // RP298a: the presence of a config.json room comes from its autopilot mode when it has one.
  return { dir: roomLogDir(path.join(configDir, 'bitacora'), room.name), modo: Object.hasOwn(room, 'autopilot') ? room.autopilot : undefined, rest: argv.filter((_, j) => j !== i && j !== i + 1) };
}

function main(argv) {
  const { dir, modo, rest: [cmd, ...args] } = folder(argv);
  const log = createBitacora({ dir, modo: () => modo });
  const jsonl = (events) => events.forEach((e) => process.stdout.write(`${JSON.stringify(e)}\n`));
  try {
    switch (cmd) {
      case 'registrar': {
        const [rol, id, ...name] = args;
        const before = log.registrar(rol, id, name.join(' '));
        return void process.stdout.write(before && before.id !== id ? `registered ${rol}; replaces ${before.id} (since ${before.desde})\n` : `registered ${rol}\n`);
      }
      case 'sesion': {
        const id = log.sesion(args[0]);
        if (!id) fail(`No session registered for ${args[0]}`);
        return void process.stdout.write(`${id}\n`);
      }
      case 'evento': {
        let e;
        try { e = JSON.parse(fs.readFileSync(0, 'utf8').trim()); } catch { fail('The event must be a JSON object on stdin'); }
        log.evento(e);
        return void process.stdout.write('ok\n');
      }
      case 'leer': return jsonl(log.leer({ todo: args.includes('--todo') }));
      case 'marcar': return void process.stdout.write(`read up to ${log.marcar()}\n`);
      case 'pendientes': return jsonl(log.pendientes());
      case 'presencia': { const p = log.presencia(); return void process.stdout.write(`${p.presencia} ${p.plazoMin}\n`); }
      case 'arranque': return void process.stdout.write(`${log.arranque()}\n`);
      default: return fail(USAGE);
    }
  } catch (e) { return fail(e.message); }
}

main(process.argv.slice(2));
