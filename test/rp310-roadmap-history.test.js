'use strict';
// RP310: closed rows can live in a history file next to the roadmap (docs/ROADMAP-historial.md for docs/ROADMAP.md),
// with the same table header. The panel reads both as one roadmap, so the plan an agent reads stays small while the
// counts and the dependencies on closed rows stay the same.
const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../lib.js');

const HEAD = '| ID | Entrega | Depende de | Estado | Notas |\n| --- | --- | --- | --- | --- |\n';
const MAIN = `# Roadmap\n\n**Dónde está:** x\n\n${HEAD}| B | b | A | Pendiente | |\n| C | c | Z | Pendiente | |\n`;
const HIST = `# Historial\n\n${HEAD}| A | a | — | Completada | |\n`;

test('the history path sits next to the roadmap', () => {
  assert.equal(lib.roadmapHistoryPath('docs/ROADMAP.md'), 'docs/ROADMAP-historial.md');
  assert.equal(lib.roadmapHistoryPath('plan/tareas.md'), 'plan/tareas-historial.md');
});

test('rows of the history join the roadmap: dependencies, progress and next see them', () => {
  const r = lib.parseRoadmapWithHistory(MAIN, HIST);
  assert.deepEqual(r.rows.map((x) => [x.id, x.estado, x.line, x.file || 'roadmap']), [
    ['B', 'Pendiente', 7, 'roadmap'], ['C', 'Pendiente', 8, 'roadmap'], ['A', 'Completada', 5, 'history'],
  ]);
  assert.deepEqual(r.rows[0].dependsOn, ['A']);
  assert.deepEqual(r.rows[0].externalDeps, []);
  assert.equal(r.next.id, 'B');
  assert.equal(r.progress.total, 3);
  assert.equal(r.header.dondeEsta, 'x');
});

test('a problem in the history names the history and its own line', () => {
  const r = lib.parseRoadmapWithHistory(MAIN, `${HIST}| B | otra | — | Completada | |\n`);
  assert.deepEqual(r.problems.filter((p) => p.severity === 'error').map((p) => [p.code, p.line, p.file || 'roadmap']), [['duplicate-id', 6, 'history']]);
});

test('without a history the roadmap reads exactly as before', () => {
  assert.deepEqual(lib.parseRoadmapWithHistory(MAIN, null), lib.parseRoadmap(MAIN));
});

test('a history whose table has other columns is reported, not silently dropped', () => {
  const r = lib.parseRoadmapWithHistory(MAIN, '# Historial\n\n| ID | Estado |\n| --- | --- |\n| A | Completada |\n');
  assert.deepEqual(r.rows.map((x) => x.id), ['B', 'C']);
  assert.deepEqual(r.problems.filter((p) => p.code === 'history-unread').map((p) => [p.severity, p.file]), [['error', 'history']]);
});
