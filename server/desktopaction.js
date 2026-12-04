'use strict';
// RP257b: the panel acts on a Gentle Shell session it does not host (one of the desktop feed, found by findSession) by leaving one
// action in its inbox (gentle-shell.desktop-action/v1) and waiting for the session's answer in its outbox. The list of actions is
// closed and every check runs BEFORE anything is written: a consent is never answered, a profile confirmation token is never sent
// (that dialog is the person's), and the permission mode is one of the four Gentle Shell knows (any of them, by decision of the person
// on 2026-12-04; the session still refuses an escalation written while it works). The panel never creates the inbox and never
// writes through a link.
// Ported from sala-kit/src/feed.js (sendAction), up to date with Gentle Shell 5.1.0 (docs/desktop-feed.md) plus
// set_permission_mode and abort_turn.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { redactText } = require('./redact.js');

const ACTION_SCHEMA = 'gentle-shell.desktop-action/v1';
const NAME = /^[A-Za-z0-9_-]{1,128}$/;
const CONSENT = ['granted', 'declined'];
// C0, DEL and C1 controls; a prompt may still carry new lines and tabs.
const PROMPT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
// A profile name the person can read: no controls, no bidi, 1-128 characters.
const PROFILE = /^[^\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]{1,128}$/;
// Gentle Shell takes the option of answer_question as its index.
const MAX_OPTION = 63;
const MODES = ['normal', 'auto', 'yolo', 'super-yolo'];
const FORMAT = /\p{Cf}/gu;
// NFKC first: a fullwidth `ｇｒａｎｔｅｄ` is still a consent.
const bare = (label) => String(label).normalize('NFKC').replace(/[\p{Cf}\s]/gu, '').toLowerCase();

const keysOf = (args) => (args && typeof args === 'object' && !Array.isArray(args) ? Object.keys(args).sort().join(',') : null);

// The closed list: any other kind, or other args, is refused before writing.
function allowed(kind, args) {
  const keys = keysOf(args);
  if (kind === 'send_prompt') {
    const text = keys === 'text' && typeof args.text === 'string' ? args.text : '';
    return text.trim() !== '' && text.length <= 4000 && !PROMPT_CONTROL.test(text);
  }
  if (kind === 'answer_question') {
    return keys === 'option,toolCallId,via' && args.via === 'session' && typeof args.toolCallId === 'string'
      && NAME.test(args.toolCallId) && Number.isInteger(args.option) && args.option >= 0 && args.option <= MAX_OPTION;
  }
  // Only by name: a confirmation token is the person's, never the panel's.
  if (kind === 'apply_profile') return keys === 'name' && typeof args.name === 'string' && args.name.trim() !== '' && PROFILE.test(args.name);
  if (kind === 'set_permission_mode') return keys === 'mode' && MODES.includes(args.mode);
  if (kind === 'abort_turn') return keys === '';
  return false;
}

// An answer goes only to the question the session has open (one the desktop may answer), to one of its options, and never to
// a consent, not even disguised with invisible characters or spaces.
function answerable(target, args) {
  const q = target.question;
  if (!q || q.terminalOnly || q.kind !== 'choice' && q.kind !== 'questionnaire') return false;
  if (q.id !== args.toolCallId || args.option >= q.options.length) return false;
  const label = bare(q.options[args.option]);
  return label !== '' && !CONSENT.includes(label);
}

function refuse(code, message) {
  return { ok: false, error: { code, message } };
}
// The refusals the panel gives before anything reaches the inbox (RP284 tells them from the session's own).
const UNSENT = new WeakSet();
function unsent(code, message) {
  const res = refuse(code, message);
  UNSENT.add(res);
  return res;
}

// Every string of the session's answer, redacted and without format characters; `scrub` removes the panel token first.
function cleanData(value, scrub, depth = 0) {
  if (typeof value === 'string') return redactText(scrub(value.replace(FORMAT, ''))).slice(0, 4000);
  if (value === null || typeof value !== 'object') return typeof value === 'number' || typeof value === 'boolean' ? value : null;
  if (depth >= 6) return null;
  if (Array.isArray(value)) return value.slice(0, 64).map((v) => cleanData(v, scrub, depth + 1));
  return Object.fromEntries(Object.keys(value).slice(0, 64).map((k) => [cleanData(k, scrub, 8), cleanData(value[k], scrub, depth + 1)]));
}
const line = (value, scrub, max) => (typeof value === 'string' ? redactText(scrub(value.replace(FORMAT, ''))).replace(/\s+/g, ' ').trim().slice(0, max) : '');

const plainDir = (d) => {
  const stat = fs.lstatSync(d, { throwIfNoEntry: false });
  return !!stat && stat.isDirectory();
};

// The answer file: undefined while it is missing, BROKEN while it does not parse (the session may still be writing it), null when
// it is not a plain file.
const BROKEN = Symbol('broken');
function readAnswer(file) {
  let stat;
  try {
    stat = fs.lstatSync(file, { throwIfNoEntry: false });
  } catch {
    return undefined; // a file where a folder of the way goes (ENOTDIR on Linux): no answer yet, so it ends in timeout
  }
  if (!stat) return undefined;
  if (!stat.isFile()) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return BROKEN;
  }
}
// An answer that still does not parse after this long is broken, not half written.
const BROKEN_MS = 500;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Leaves one action in the inbox of `target` (from findSession) and waits for its answer: { ok: true, data } or { ok: false, error }.
async function sendAction(target, kind, args, { timeoutMs = 10000, scrub = (s) => s } = {}) {
  if (!allowed(kind, args)) return unsent('not_allowed', `the panel does not send ${line(kind, scrub, 64) || 'that action'} with those args`);
  if (!target || typeof target.root !== 'string' || !NAME.test(target.name || '') || typeof target.sessionId !== 'string') {
    return unsent('invalid_target', 'the session is not valid');
  }
  if (kind === 'answer_question' && !answerable(target, args)) return unsent('not_allowed', 'the answer does not fit the question the session has open');

  const desktop = path.join(target.root, 'desktop');
  const inbox = path.join(desktop, 'inbox', target.name);
  const id = `panel-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;
  const actionFile = path.join(inbox, `${id}.json`);
  const action = { schema: ACTION_SCHEMA, id, sessionId: target.sessionId, kind, args, createdAt: new Date().toISOString() };
  try {
    // Every folder on the way is a plain folder: a link would carry the write elsewhere. The session creates them; the panel never does.
    if (![desktop, path.dirname(inbox), inbox].every(plainDir)) return unsent('no_inbox', 'the session has no inbox');
    fs.writeFileSync(actionFile, JSON.stringify(action), { flag: 'wx', mode: 0o600 });
  } catch (err) {
    return unsent('write_failed', `the action could not be left in the inbox (${err.code || 'error'})`);
  }

  const answerFile = path.join(desktop, 'outbox', target.name, `${id}.json`);
  const deadline = Date.now() + timeoutMs;
  let brokenSince = null;
  while (Date.now() < deadline) {
    await sleep(Math.min(25, timeoutMs));
    const answer = readAnswer(answerFile);
    if (answer === undefined) continue;
    if (answer === BROKEN) {
      brokenSince = brokenSince === null ? Date.now() : brokenSince;
      if (Date.now() - brokenSince < BROKEN_MS) continue;
    }
    if (!answer || typeof answer !== 'object' || Array.isArray(answer) || answer.id !== id || answer.sessionId !== target.sessionId || answer.kind !== kind) return refuse('invalid_answer', 'the answer of the session is not valid');
    if (answer.ok === true) return { ok: true, data: cleanData(answer.data === undefined ? null : answer.data, scrub) };
    const error = answer.error && typeof answer.error === 'object' ? answer.error : {};
    return refuse(line(error.code, scrub, 64) || 'error', line(error.message, scrub, 500) || 'no detail');
  }
  try {
    fs.rmSync(actionFile, { force: true });
  } catch {
    // something else took its place; the answer is still a timeout
  }
  return refuse('timeout', `the session did not answer in ${timeoutMs / 1000} s`);
}

// RP284: a message to another session. While the session has a question open it refuses the prompt (`question_open`), so the
// message is sent again, each time as a new action, every `retryMs` for up to `giveUpMs`. Any other answer ends at once: a
// session that refuses a shell line or an extension command is never asked twice. { ...answer of sendAction, attempts }.
async function sendPrompt(target, text, { retryMs = 5000, giveUpMs = 120000, now = Date.now, wait = sleep, ...opts } = {}) {
  const start = now();
  for (let attempts = 1; ; attempts += 1) {
    const res = await sendAction(target, 'send_prompt', { text }, opts);
    if (UNSENT.has(res)) return { ...res, attempts: attempts - 1 };
    if (res.ok || res.error.code !== 'question_open') return { ...res, attempts };
    if (now() - start + retryMs > giveUpMs) {
      return { ok: false, error: { code: 'question_open', message: `the session kept a question open for ${giveUpMs / 1000} s; the message did not get in` }, attempts };
    }
    await wait(retryMs);
  }
}

module.exports = { sendAction, sendPrompt, ACTION_SCHEMA, MODES };
