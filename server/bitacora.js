'use strict';
// RP285: the room log (bitácora) in the room core, with the format of upen-ceo's bitacora.mjs so the log it writes today still reads the same.
// A log folder holds reportes/<YYYY-MM-DD>.jsonl, one file per local day with one event per line ({ hora, tipo, texto, ... }, hora first and
// local, without a zone), and sesiones.json ({ sesiones: { <role>: { id, nombre, desde } }, leidoHasta }). Only Node built-ins, so a CLI can
// use it with the panel off. The hour is always the log's own: a caller cannot backdate an event past the read mark.
// Presence: the last aviso with origen presencia; presente gives a 45-minute deadline, anything else (or none) is ausente with 0.
// RP298a: when the room has an autopilot mode (`modo()` gives it), presence comes from that mode instead: auto-nowait is ausente (0) and off or
// auto is presente (45); a value that is not a mode counts as off. The old avisos stay in the log as history.
const fs = require('node:fs');
const path = require('node:path');

const TIPOS = Object.freeze(['fusion', 'estado', 'decision', 'respuesta', 'bloqueo', 'falla', 'aviso', 'resumen', 'orden']);
const ROLES = Object.freeze(['operativa', 'planeamiento']);
const PLAZO_MIN = Object.freeze({ presente: 45, ausente: 0 });
const MODOS = Object.freeze({ off: 'presente', auto: 'presente', 'auto-nowait': 'ausente' });
const ARRANQUE_MAX = 25;

// The folder of a room's log inside `base`: the room name made safe for a folder, never a way out of `base`.
function roomLogDir(base, name) {
  const slug = typeof name === 'string' ? name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') : '';
  if (!slug || /^\.+$/.test(slug)) throw new Error('The room name cannot name a log folder');
  return path.join(base, slug);
}

// `offsetMinutes` is the local offset of the hour (east of UTC); by default the host's at that moment.
function createBitacora({ dir, now = () => new Date(), offsetMinutes = null, modo = () => undefined }) {
  const reg = path.join(dir, 'sesiones.json');
  const rep = path.join(dir, 'reportes');

  const ahora = () => {
    const t = now();
    const off = offsetMinutes === null ? -t.getTimezoneOffset() : offsetMinutes;
    return new Date(t.getTime() + off * 60e3).toISOString().slice(0, 19);
  };
  const leerReg = () => {
    try { const r = JSON.parse(fs.readFileSync(reg, 'utf8')); return { sesiones: r.sesiones && typeof r.sesiones === 'object' ? r.sesiones : {}, leidoHasta: r.leidoHasta ?? null }; } catch { return { sesiones: {}, leidoHasta: null }; }
  };
  const guardarReg = (r) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${reg}.tmp`, `${JSON.stringify(r, null, 2)}\n`);
    fs.renameSync(`${reg}.tmp`, reg);
  };

  // Every event, oldest file first; a line that is not JSON is skipped.
  function eventos() {
    let files;
    try { files = fs.readdirSync(rep).filter((f) => f.endsWith('.jsonl')).sort(); } catch { return []; }
    return files.flatMap((f) => fs.readFileSync(path.join(rep, f), 'utf8').split('\n').filter(Boolean)
      .flatMap((l) => { try { const e = JSON.parse(l); return e && typeof e === 'object' && !Array.isArray(e) ? [e] : []; } catch { return []; } }));
  }

  // Throws with the reason when the event is refused or cannot be written; nothing is written then.
  function evento(e) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) throw new Error('An event must be a JSON object');
    const { hora: _ignored, ...rest } = e;
    if (!TIPOS.includes(rest.tipo)) throw new Error(`Unknown tipo; use one of: ${TIPOS.join(', ')}`);
    if (!rest.texto) throw new Error('An event needs the texto field');
    if (/\uFFFD/.test(JSON.stringify(rest))) throw new Error('The event has broken characters (\\uFFFD)');
    if (rest.tipo === 'decision') {
      if (!rest.id) throw new Error('A decision needs an id (D-n)');
      rest.estado ??= 'pendiente';
    }
    const hora = ahora();
    fs.mkdirSync(rep, { recursive: true });
    fs.appendFileSync(path.join(rep, `${hora.slice(0, 10)}.jsonl`), `${JSON.stringify({ hora, ...rest })}\n`);
    return { hora, ...rest };
  }

  // The events after the read mark, or every event with { todo: true }.
  function leer({ todo = false } = {}) {
    const desde = todo ? null : leerReg().leidoHasta;
    return eventos().filter((e) => !desde || e.hora > desde);
  }

  function marcar() {
    const r = leerReg();
    r.leidoHasta = ahora();
    guardarReg(r);
    return r.leidoHasta;
  }

  const sinRespuesta = (ev) => {
    const respondidas = new Set(ev.filter((e) => e.tipo === 'respuesta').map((e) => e.id));
    return ev.filter((e) => e.tipo === 'decision' && !respondidas.has(e.id));
  };
  const pendientes = () => sinRespuesta(eventos());

  function presencia() {
    const m = modo();
    if (m !== undefined) {
      const fijo = Object.hasOwn(MODOS, m) ? m : 'off';
      return { presencia: MODOS[fijo], plazoMin: PLAZO_MIN[MODOS[fijo]], desde: null, modo: fijo };
    }
    const p = eventos().filter((e) => e.tipo === 'aviso' && e.origen === 'presencia').at(-1);
    const estado = p && p.presencia === 'presente' ? 'presente' : 'ausente';
    return { presencia: estado, plazoMin: PLAZO_MIN[estado], desde: p ? p.hora ?? null : null };
  }

  // Returns the session the role had before, or null.
  function registrar(rol, id, nombre = null) {
    if (!ROLES.includes(rol) || typeof id !== 'string' || !id) throw new Error(`Register a role (${ROLES.join(' or ')}) with a session id`);
    const r = leerReg();
    const previo = r.sesiones[rol] || null;
    r.sesiones[rol] = { id, nombre: nombre || null, desde: ahora() };
    guardarReg(r);
    return previo;
  }
  const sesion = (rol) => (leerReg().sesiones[rol] || {}).id || null;

  // The compact handover for a new session: the last state the operating session wrote (not the automatic heartbeat), what came after
  // (only the last heartbeat) and the pending decisions. It only reads: neither the read mark nor the log change.
  function arranque() {
    const ev = eventos();
    const corta = (t) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > 200 ? `${s.slice(0, 199)}…` : s; };
    const linea = (e) => `- ${(e.hora || '').slice(11, 16)} ${[e.tipo, e.id, e.carril, e.pr ? `#${e.pr}` : null].filter(Boolean).join(' ')}: ${corta(e.texto)}`;
    const estados = ev.filter((e) => e.tipo === 'estado' && !e.origen);
    const base = estados.filter((e) => !e.carril || e.carril === 'todos').at(-1) || estados.at(-1);
    const posteriores = base ? ev.slice(ev.lastIndexOf(base) + 1) : ev;
    const latido = (e) => e.tipo === 'estado' && e.origen === 'latido';
    const ultimoLatido = posteriores.filter(latido).at(-1);
    const resto = posteriores.filter((e) => !latido(e) || e === ultimoLatido);
    const partes = [base ? `Último estado (${base.hora}, ${base.carril || 'todos'}):\n${base.texto}` : 'Sin evento estado en la bitácora: hacé la ronda completa.'];
    if (resto.length) {
      const titulo = resto.length > ARRANQUE_MAX ? `${resto.length} eventos; los ${resto.length - ARRANQUE_MAX} más viejos se ven con leer --todo` : `${resto.length} eventos`;
      partes.push(`${base ? 'Desde entonces' : 'Últimos eventos'} (${titulo}):\n${resto.slice(-ARRANQUE_MAX).map(linea).join('\n')}`);
    }
    const pend = sinRespuesta(ev);
    partes.push(pend.length
      ? `Decisiones sin respuesta (${pend.length}):\n${pend.map((e) => `- ${e.id} (${e.hora})${e.carril ? ` ${e.carril}` : ''}: ${corta(e.texto)}${e.recomendacion ? ` · recomendación: ${corta(e.recomendacion)}` : ''}`).join('\n')}`
      : 'Decisiones sin respuesta (0).');
    return partes.join('\n\n');
  }

  return { evento, leer, marcar, pendientes, presencia, registrar, sesion, arranque };
}

module.exports = { createBitacora, roomLogDir, TIPOS, ROLES, PLAZO_MIN };
