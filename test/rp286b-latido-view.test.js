'use strict';
// RP286b: the Projects tab of a room shows its last heartbeat and summary (GET /api/room/latido). V.latidoOf turns what the page read into
// what the screen shows: the hour of each event (the host's local hour, as the log writes it), whether the heartbeat is late, and the
// loading, failed and empty states. Pure and total.
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../public/view.js');

// The log writes local hours without a zone; here the host is at UTC-3 (offset -180).
const OFF = -180;
const NOW = Date.parse('2026-12-07T15:40:00Z'); // 12:40 local
const latido = { hora: '2026-12-07T12:30:00', tipo: 'estado', origen: 'latido', texto: 'Latido · carriles: erp free' };
const resumen = { hora: '2026-12-07T12:00:00', tipo: 'resumen', texto: 'Carriles: erp free. PR abiertos: ninguno.' };
const loaded = (data) => ({ state: 'loaded', data });

test('a fresh heartbeat and summary show their text and local hour', () => {
  assert.deepEqual(V.latidoOf(loaded({ latido, resumen }), NOW, OFF), {
    state: 'ok',
    latido: { texto: latido.texto, when: '12:30', late: false },
    resumen: { texto: resumen.texto, when: '12:00' },
  });
});

test('a heartbeat older than 45 minutes is late; another day shows its date', () => {
  const old = { ...latido, hora: '2026-12-06T23:50:00' };
  assert.deepEqual(V.latidoOf(loaded({ latido: old, resumen: null }), NOW, OFF), {
    state: 'ok',
    latido: { texto: old.texto, when: '2026-12-06 23:50', late: true },
    resumen: null,
  });
  const edge = { ...latido, hora: '2026-12-07T11:55:00' }; // exactly 45 minutes: not late yet
  assert.equal(V.latidoOf(loaded({ latido: edge, resumen: null }), NOW, OFF).latido.late, false);
});

test('no heartbeat yet, loading, failed and garbage', () => {
  assert.deepEqual(V.latidoOf(loaded({ latido: null, resumen: null }), NOW, OFF), { state: 'none', latido: null, resumen: null });
  assert.deepEqual(V.latidoOf({ state: 'loading' }, NOW, OFF), { state: 'loading', latido: null, resumen: null });
  assert.deepEqual(V.latidoOf(undefined, NOW, OFF), { state: 'loading', latido: null, resumen: null });
  assert.deepEqual(V.latidoOf({ state: 'failed' }, NOW, OFF), { state: 'failed', latido: null, resumen: null });
  assert.deepEqual(V.latidoOf(loaded({ latido: { hora: 7, texto: null } }), NOW, OFF), { state: 'none', latido: null, resumen: null });
});

test('a summary alone still shows', () => {
  assert.deepEqual(V.latidoOf(loaded({ latido: null, resumen }), NOW, OFF), { state: 'ok', latido: null, resumen: { texto: resumen.texto, when: '12:00' } });
});
