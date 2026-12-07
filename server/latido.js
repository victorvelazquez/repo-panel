'use strict';
// RP286: the heartbeat (latido) and the hourly summary (resumen) of every room, in the server and without a model. They take the place of
// upen-ceo's latido.mjs and vigia.mjs resumen and keep their format: every 30 minutes one { tipo: 'estado', origen: 'latido', carril: 'todos' }
// event in the room's log (server/bitacora.js) with its members' sessions, open PRs, the fusion events since the last heartbeat, free RAM and
// roadmap progress; every hour one { tipo: 'resumen' } event, only when its fingerprint (huella, kept in the event) changed since the last one.
// Both cadences are read from the log, so a restart writes nothing new and a missed interval is not made up. Only reads what the panel already
// has (the Summary rows and the cached PRs); a source that fails leaves its field as missing data, and a tick never throws.
const os = require('node:os');
const path = require('node:path');
const { HttpError } = require('./errors.js');
const { loadConfig } = require('./config.js');
const { redactText } = require('./redact.js');
const { createBitacora, roomLogDir } = require('./bitacora.js');

const LATIDO_MIN = 30;
const RESUMEN_MIN = 60;
const TICK_MS = 5 * 60e3;
const RAM_MINIMA_GB = 3;
const TITLE_MAX = 200;
const GB = 1024 ** 3;

const porcentaje = (hecha, total) => (total ? Math.round((100 * hecha) / total) : 0);
const titleOf = (t) => Array.from(redactText(String(t ?? '').replace(/\s+/g, ' ').trim())).slice(0, TITLE_MAX).join('');
const isLatido = (e) => e.tipo === 'estado' && e.origen === 'latido';

// The heartbeat event from what the panel read; `previo` is the last heartbeat of the room (or null) and `ev` the room's log.
function latidoEvent({ members, prsOf, ramBytes, ev, previo, desde }) {
  const carriles = {};
  const prs = {};
  const repos = [];
  const antes = new Map((previo && previo.avance && Array.isArray(previo.avance.repos) ? previo.avance.repos : []).map((r) => [r.repo, r]));
  for (const { id, row } of members) {
    const name = (row && row.name) || id;
    carriles[name] = (row && row.session && row.session.state) || '?';
    let list = null;
    try { list = prsOf(id); } catch { list = null; }
    prs[name] = Array.isArray(list) ? list.map((p) => ({ number: Number.isSafeInteger(p && p.number) ? p.number : null, title: titleOf(p && p.title) })) : null;
    const p = row && row.progress;
    if (!p || !Number.isInteger(p.total) || !Number.isInteger(p.completada)) { repos.push({ repo: name, error: 'sin datos' }); continue; }
    const prev = antes.get(name);
    repos.push({ repo: name, total: p.total, hecha: p.completada, porcentaje: porcentaje(p.completada, p.total), nuevasHechas: prev && Number.isInteger(prev.hecha) ? Math.max(0, p.completada - prev.hecha) : 0 });
  }
  const ok = repos.filter((r) => !r.error);
  const sum = (k) => ok.reduce((n, r) => n + r[k], 0);
  const total = { total: sum('total'), hecha: sum('hecha') };
  total.porcentaje = porcentaje(total.hecha, total.total);
  const fusiones = ev.filter((e) => e.tipo === 'fusion' && typeof e.hora === 'string' && e.hora > desde).map(({ hora, carril, pr }) => ({ hora, carril, pr }));
  const gb = Number.isFinite(ramBytes) && ramBytes > 0 ? ramBytes / GB : null;
  const ramLibreGB = gb === null ? null : Math.round(gb * 10) / 10;
  const ramBaja = gb === null ? null : gb < RAM_MINIMA_GB;
  const sinDatos = Object.keys(prs).filter((n) => prs[n] === null);
  const abiertos = Object.values(prs).reduce((n, l) => n + (l ? l.length : 0), 0);
  const avanceTexto = !repos.length ? 'sin miembros' : !ok.length ? 'sin datos'
    : `${total.porcentaje} % (${total.hecha} de ${total.total} hechas; ${repos.map((r) => `${r.repo} ${r.error ? 'sin datos' : `${r.porcentaje} %`}`).join(', ')})`;
  const texto = [
    `Latido · carriles: ${Object.entries(carriles).map(([n, s]) => `${n} ${s}`).join(', ')}`,
    `PR abiertos: ${sinDatos.length ? `sin datos de ${sinDatos.join(', ')}` : abiertos}`,
    `fusiones: ${fusiones.length}`,
    `RAM libre: ${ramLibreGB === null ? 'sin datos' : `${ramLibreGB} GB${ramBaja ? ' (baja)' : ''}`}`,
    `avance: ${avanceTexto}`,
  ].join(' · ');
  return { tipo: 'estado', origen: 'latido', carril: 'todos', texto, carriles, prs, fusiones, fusionesDesde: desde, ramLibreGB, ramBaja, avance: { repos, total } };
}

// The summary of the hour from the heartbeat just written and the usage windows; `hhmm(ms)` gives a local hour.
function resumenEvent(latido, usage, hhmm) {
  const u = usage && usage.available && !usage.stale && usage.five && usage.seven && usage.five.percent !== null && usage.seven.percent !== null ? usage : null;
  const huella = JSON.stringify({ carriles: latido.carriles, prs: latido.prs, c5: u ? u.five.percent : null, c7: u ? u.seven.percent : null });
  const prs = Object.entries(latido.prs).flatMap(([n, l]) => (l === null ? [`${n}: sin datos`] : l.map((p) => `${n} #${p.number} ${p.title}`)));
  const texto = [
    `Carriles: ${Object.entries(latido.carriles).map(([n, s]) => `${n} ${s}`).join(', ')}.`,
    `PR abiertos: ${prs.length ? prs.join('; ') : 'ninguno'}.`,
    u ? `Consumo: 5 h ${u.five.percent} % (reinicia ${hhmm(u.five.resetAt)}), 7 d ${u.seven.percent} % (reinicia ${hhmm(u.seven.resetAt)}).` : 'Consumo: sin datos.',
  ].join(' ');
  return { tipo: 'resumen', origen: 'latido', carril: 'todos', texto, huella };
}

// `rows()` the Summary rows, `prsOf(id)` the cached open PRs of a repo (null when not read), `usage()` the usage windows (server/usage.js).
// `offsetMinutes` is the local offset of the log's hours, as in server/bitacora.js (the host's by default).
function createLatido({ dir, rows, prsOf, usage = async () => null, freeMem = os.freemem, rooms = () => loadConfig().rooms || [], now = () => new Date(), offsetMinutes = null }) {
  const local = (ms) => {
    const off = offsetMinutes === null ? -new Date(ms).getTimezoneOffset() : offsetMinutes;
    return new Date(ms + off * 60e3).toISOString().slice(0, 19);
  };
  const logOf = (room) => createBitacora({ dir: roomLogDir(path.join(dir, 'bitacora'), room.name), now, offsetMinutes });
  const roomList = () => { try { const r = rooms(); return Array.isArray(r) ? r.filter((x) => x && typeof x.name === 'string') : []; } catch { return []; } };

  async function tickRoom(room, byId, t) {
    const log = logOf(room);
    const ev = log.leer({ todo: true });
    const previo = ev.filter(isLatido).at(-1) || null;
    if (previo && previo.hora > local(t - LATIDO_MIN * 60e3)) return;
    const members = room.repos.map((id) => ({ id, row: byId.get(id) || null }));
    let ramBytes = null;
    try { ramBytes = freeMem(); } catch { ramBytes = null; }
    const latido = log.evento(latidoEvent({ members, prsOf, ramBytes, ev, previo, desde: previo ? previo.hora : local(t - 24 * 3600e3) }));
    const ultimo = ev.filter((e) => e.tipo === 'resumen' && e.origen === 'latido').at(-1);
    if (ultimo && ultimo.hora > local(t - RESUMEN_MIN * 60e3)) return;
    let u = null;
    try { u = await usage(); } catch { u = null; }
    const resumen = resumenEvent(latido, u, (ms) => local(ms).slice(11, 16));
    if (!ultimo || ultimo.huella !== resumen.huella) log.evento(resumen);
  }

  // One pass over every room with members. Never throws: a room that fails is skipped until the next tick.
  async function tick() {
    const list = roomList().filter((r) => Array.isArray(r.repos) && r.repos.length);
    if (!list.length) return;
    let all;
    try { all = await rows(); } catch { return; }
    if (!Array.isArray(all)) return;
    const byId = new Map(all.filter((r) => r && r.id).map((r) => [r.id, r]));
    const t = now().getTime();
    for (const room of list) { try { await tickRoom(room, byId, t); } catch { /* the next tick tries again */ } }
  }

  // The last heartbeat and summary of a room, for the screen (RP286b).
  function last(name) {
    const room = typeof name === 'string' && roomList().find((r) => r.name.toLowerCase() === name.trim().toLowerCase());
    if (!room) throw new HttpError(404, 'No room with that name');
    const ev = logOf(room).leer({ todo: true });
    return { latido: ev.filter(isLatido).at(-1) || null, resumen: ev.filter((e) => e.tipo === 'resumen').at(-1) || null };
  }

  let timer = null;
  let running = false;
  const run = () => { if (running) return; running = true; tick().finally(() => { running = false; }); };
  function start() { if (timer) return; run(); timer = setInterval(run, TICK_MS); timer.unref(); }
  function stop() { clearInterval(timer); timer = null; }

  return { tick, last, start, stop };
}

module.exports = { createLatido, latidoEvent, resumenEvent, LATIDO_MIN, RESUMEN_MIN };
