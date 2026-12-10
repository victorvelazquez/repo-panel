'use strict';
// RP308a: a long roadmap can be split into several tables with the same header line (a continuation table), so
// viewers that render one block at a time (some stop at 32 KB of text per block) still show it. They read as one table.
const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../lib.js');

const HEAD = '| ID | Entrega | Depende de | Estado | Notas |\n| --- | --- | --- | --- | --- |\n';
const shape = (r) => ({
  rows: r.rows.map((x) => [x.id, x.estado, x.line]),
  next: r.next && r.next.id,
  problems: r.problems.map((p) => [p.code, p.line, p.severity]),
});

test('rows of a continuation table after a blank line or a heading join the first table', () => {
  const md = `${HEAD}| A | a | — | Completada | |\n\n### Más\n\n${HEAD}| B | b | A | Pendiente | |\n\n${HEAD}| C | c | B | Pendiente | |\n`;
  const r = lib.parseRoadmap(md);
  assert.deepEqual(shape(r), {
    rows: [['A', 'Completada', 3], ['B', 'Pendiente', 9], ['C', 'Pendiente', 13]],
    next: 'B',
    problems: [],
  });
  assert.deepEqual(r.rows[2].dependsOn, ['B']);
  assert.equal(r.progress.total, 3);
});

test('an ID repeated across tables is still a duplicate', () => {
  const r = lib.parseRoadmap(`${HEAD}| A | a | — | Pendiente | |\n\n${HEAD}| A | b | — | Pendiente | |\n`);
  assert.deepEqual(shape(r).problems, [['duplicate-id', 7, 'error']]);
});

test('a table with other columns is not a continuation', () => {
  const other = '| ID | Entrega | Depende de | Estado |\n| --- | --- | --- | --- |\n| X | x | — | Pendiente |\n';
  const r = lib.parseRoadmap(`${HEAD}| A | a | — | Pendiente | |\n\n${other}`);
  assert.deepEqual(r.rows.map((x) => x.id), ['A']);
});

test('a continuation table cut by a text line is reported, like the first one', () => {
  const r = lib.parseRoadmap(`${HEAD}| A | a | — | Pendiente | |\n\n${HEAD}| B | b | — | Pendiente | |\ncorte\n| C | c | — | Pendiente | |\n`);
  assert.deepEqual(r.rows.map((x) => x.id), ['A', 'B']);
  assert.deepEqual(shape(r).problems, [['table-cut', 8, 'error']]);
});

test('a single table reads exactly as before', () => {
  const r = lib.parseRoadmap(`${HEAD}| A | a | — | Completada | |\n| B | b | A | Pendiente | |\n\n| C | c | — | Pendiente | |\n`);
  assert.deepEqual(shape(r), {
    rows: [['A', 'Completada', 3], ['B', 'Pendiente', 4]],
    next: 'B',
    problems: [['row-after-blank', 6, 'error']],
  });
});

// The roadmap must stay readable as it grows: every table small enough for block-by-block viewers, the three
// header lines short, and the notes of a closed row one line (the detail goes to its ficha).
const LIMITS = { rows: 40, tableChars: 20000, headerChars: 600, doneNoteChars: 300 };
function sizeProblems(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  lines.slice(0, 6).forEach((l, i) => {
    if (/^\*\*(Dónde está|Qué sigue|Qué lo bloquea):\*\*/.test(l) && l.length > LIMITS.headerChars) {
      out.push(`line ${i + 1}: header line has ${l.length} characters (max ${LIMITS.headerChars}); keep only the current state`);
    }
  });
  for (let i = 0; i < lines.length;) {
    if (!lines[i].startsWith('|')) { i++; continue; }
    let j = i;
    while (j < lines.length && lines[j].startsWith('|')) j++;
    const rows = j - i - 2;
    const chars = lines.slice(i, j).join('\n').length;
    if (rows > LIMITS.rows || chars > LIMITS.tableChars) {
      out.push(`line ${i + 1}: table has ${rows} rows and ${chars} characters (max ${LIMITS.rows} and ${LIMITS.tableChars}); start a new table with the same header`);
    }
    i = j;
  }
  for (const r of lib.parseRoadmap(text).rows) {
    if (r.estado === 'Completada' && r.notas.length > LIMITS.doneNoteChars) {
      out.push(`line ${r.line}: ${r.id} is Completada with ${r.notas.length} characters of Notas (max ${LIMITS.doneNoteChars}); move the detail to its ficha`);
    }
  }
  return out;
}

test('the size check names an oversized table, header line and closed note', () => {
  const rows = Array.from({ length: 41 }, (_, i) => `| A${i} | a | — | Pendiente | |`).join('\n');
  const md = `**Dónde está:** ${'x'.repeat(600)}\n\n${HEAD}${rows}\n| B | b | — | Completada | ${'n'.repeat(301)} |\n`;
  assert.deepEqual(sizeProblems(md).map((p) => p.split(':')[0]), ['line 1', 'line 3', 'line 46']);
});

// RP310: closed rows live in docs/ROADMAP-historial.md, so docs/ROADMAP.md keeps only the open ones.
function closedRowProblems(text) {
  return lib.parseRoadmap(text).rows.filter((r) => r.estado === 'Completada')
    .map((r) => `line ${r.line}: ${r.id} is Completada; move the row to docs/ROADMAP-historial.md`);
}

test('the open-rows check names a Completada row left in the roadmap', () => {
  const md = `${HEAD}| A | a | — | Pendiente | |\n| B | b | — | Completada | |\n`;
  assert.deepEqual(closedRowProblems(md), ['line 4: B is Completada; move the row to docs/ROADMAP-historial.md']);
});

const readDoc = (name) => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'docs', name), 'utf8');

test("this repository's own docs/ROADMAP.md stays within the size limits and keeps only open rows", () => {
  const text = readDoc('ROADMAP.md');
  assert.deepEqual([...sizeProblems(text), ...closedRowProblems(text)], []);
});

test("this repository's own docs/ROADMAP-historial.md stays within the size limits, without header lines", () => {
  const text = readDoc('ROADMAP-historial.md');
  assert.deepEqual(sizeProblems(text), []);
  assert.deepEqual(text.split('\n').filter((l) => /^\*\*(Dónde está|Qué sigue|Qué lo bloquea):\*\*/.test(l)), []);
});

test("this repository's roadmap and its history read as one roadmap with no errors", () => {
  const r = lib.parseRoadmapWithHistory(readDoc('ROADMAP.md'), readDoc('ROADMAP-historial.md'));
  assert.deepEqual(r.problems.filter((p) => p.severity === 'error'), []);
  assert.ok(r.rows.some((x) => x.file === 'history'));
});
