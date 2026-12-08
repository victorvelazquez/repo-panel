#!/usr/bin/env node
'use strict';
// RP287a: the room from the command line, with the panel off. `ronda` reads the members of `sala.json` in the room folder (--dir, or
// the current folder) and prints the state of each one: its sessions in the Gentle Shell feed (REPO_PANEL_FEED_ROOTS, or
// ~/.gentle-shell/agent and ~/.pi/agent), its branch and clean tree, its open PRs with CI and its next roadmap row. It only reads.
// RP287b: `orden` sends a member a fixed command and `fusionar` merges a member's PR, both through the exit point of the room's orders
// (server/roomorders.js) and its logs next to config.json. `orden ship`, `orden next <ID>` and `fusionar` need the person, who confirms
// by typing the member, the ID or the PR number in an interactive terminal; run without one (by an agent), they are refused and logged.
// Exit 0 done, 1 refused or failed (one JSON line { ok: false, error } on stdout), 2 bad usage or no usable sala.json.

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { loadSala, ronda } = require('../server/ronda.js');
const { createSalaOrders, personConfirms } = require('../server/salaorden.js');

const USAGE = 'usage: node scripts/sala.js ronda [--dir <room folder>] [--json]\n'
  + '       node scripts/sala.js orden <member> <next [<ID>]|base|ship> --brief <file> [--dir <room folder>]\n'
  + '       node scripts/sala.js fusionar <member> <PR number> --brief <file> [--dir <room folder>]\n'
  + '  ronda     read the state of every member of sala.json; sends nothing\n'
  + '  orden     send the member /flow-next, /flow-base or /flow-ship through the room\'s exit point\n'
  + '  fusionar  merge the member\'s pull request through the room\'s exit point\n'
  + '  --brief   JSON file with objective, context, readings, delivery and limits\n'
  + '  --dir     folder of the room (default: the current folder)\n'
  + '  --json    print the round as one JSON line\n'
  + 'orden ship, orden next <ID> and fusionar ask the person to type the member, the ID or the PR number in an interactive terminal.\n';

const ORDER_KINDS = ['next', 'base', 'ship'];

function parse(argv) {
  const [cmd, ...rest] = argv;
  if (!['ronda', 'orden', 'fusionar'].includes(cmd)) return null;
  const out = { cmd, dir: process.cwd(), json: false, words: [] };
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a === '--json' && cmd === 'ronda') out.json = true;
    else if ((a === '--dir' || (a === '--brief' && cmd !== 'ronda')) && i + 1 < rest.length && !rest[i + 1].startsWith('--')) out[a.slice(2)] = path.resolve(rest[i += 1]);
    else if (a.startsWith('--')) return null;
    else out.words.push(a);
  }
  if (cmd === 'ronda') return out.words.length ? null : out;
  if (!out.brief) return null;
  const [member, second, third, ...extra] = out.words;
  if (!member || extra.length) return null;
  if (cmd === 'fusionar') {
    if (third !== undefined || !/^[1-9]\d{0,8}$/.test(second || '')) return null;
    return { ...out, member, number: Number(second) };
  }
  if (!ORDER_KINDS.includes(second) || (third !== undefined && second !== 'next')) return null;
  return { ...out, member, kind: second, ...(third !== undefined ? { unit: third } : {}) };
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

// The brief of the file, or null when it cannot be read as JSON (the exit point refuses and logs a missing brief).
function readBrief(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

const askLine = (question) => new Promise((resolve, reject) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  rl.on('close', () => reject(new Error('closed')));
  rl.question(question, (answer) => { rl.removeAllListeners('close'); rl.close(); resolve(answer); });
});

// What the person types to confirm, or null when the order needs no confirmation.
function expectedOf(args) {
  if (args.cmd === 'fusionar') return String(args.number);
  if (args.kind === 'ship') return args.member;
  return args.unit !== undefined ? args.unit : null;
}

async function act(args, sala) {
  const orders = createSalaOrders({ sala });
  const brief = readBrief(args.brief);
  const expected = expectedOf(args);
  const confirmed = expected !== null && await personConfirms({
    isTTY: Boolean(process.stdin.isTTY && process.stderr.isTTY),
    ask: () => askLine(`${args.cmd === 'fusionar' ? `Merge PR #${args.number} of ${args.member}` : `Order ${args.kind} to ${args.member}`}. Type ${expected} to confirm: `),
    expected,
  });
  const extra = confirmed ? { confirmedBy: 'person' } : {};
  try {
    const data = args.cmd === 'fusionar'
      ? await orders.fusionar({ member: args.member, number: args.number, brief, ...extra })
      : await orders.orden({ member: args.member, kind: args.kind, ...(args.unit !== undefined ? { unit: args.unit } : {}), brief, ...extra });
    process.stdout.write(`${JSON.stringify({ ok: true, data })}\n`);
  } catch (e) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: { status: e.status || 500, message: e.status ? e.message : 'failed' } })}\n`);
    process.exitCode = 1;
  }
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
  if (args.cmd !== 'ronda') {
    await act(args, loaded.sala);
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
