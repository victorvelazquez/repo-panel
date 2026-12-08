#!/usr/bin/env node
'use strict';
// RP287a: the room from the command line, with the panel off. `ronda` reads the members of `sala.json` in the room folder (--dir, or
// the current folder) and prints the state of each one: its sessions in the Gentle Shell feed (REPO_PANEL_FEED_ROOTS, or
// ~/.gentle-shell/agent and ~/.pi/agent), its branch and clean tree, its open PRs with CI and its next roadmap row. It only reads.
// Exit 0 done, 2 bad usage or no usable sala.json (one JSON line { ok: false, error } on stdout).

const path = require('node:path');
const { loadSala, ronda } = require('../server/ronda.js');

const USAGE = 'usage: node scripts/sala.js ronda [--dir <room folder>] [--json]\n'
  + '  ronda   read the state of every member of sala.json; sends nothing\n'
  + '  --dir   folder of the room (default: the current folder)\n'
  + '  --json  print the round as one JSON line\n';

function parse(argv) {
  const [cmd, ...rest] = argv;
  if (cmd !== 'ronda') return null;
  const out = { dir: process.cwd(), json: false };
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--json') out.json = true;
    else if (rest[i] === '--dir' && i + 1 < rest.length && !rest[i + 1].startsWith('--')) out.dir = path.resolve(rest[i += 1]);
    else return null;
  }
  return out;
}

function memberLines(m) {
  const lines = [`${m.nombre}${m.carril ? ` [${m.carril}]` : ''}`];
  if (m.rama) lines.push(`  rama ${m.rama}${m.limpio === false ? ' (con cambios)' : ''}`);
  for (const s of m.sesiones) lines.push(`  sesión ${s.id}: ${s.state}${s.question ? ` — pregunta: ${s.question.text}` : ''}`);
  if (!m.sesiones.length) lines.push('  sin sesión viva');
  for (const p of m.prs) lines.push(`  PR #${p.number} ${p.title} — CI ${p.ci}${p.draft ? ' (borrador)' : ''}`);
  if (m.siguiente) lines.push(`  siguiente ${m.siguiente.id}: ${m.siguiente.entrega}`);
  if (m.problemas.length) lines.push(`  problemas: ${m.problemas.join(', ')}`);
  return lines;
}

async function main() {
  const args = parse(process.argv.slice(2));
  if (!args) {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }
  const loaded = loadSala(args.dir);
  if (!loaded.ok) {
    process.stdout.write(`${JSON.stringify(loaded)}\n`);
    process.exitCode = 2;
    return;
  }
  const res = await ronda({ sala: loaded.sala });
  if (args.json) {
    process.stdout.write(`${JSON.stringify(res)}\n`);
    return;
  }
  const lines = [`Sala ${res.sala} — ${res.at}`, ...res.miembros.flatMap(memberLines), ...res.avisos.map((w) => `aviso: ${w}`)];
  process.stdout.write(`${lines.join('\n')}\n`);
}

main();
