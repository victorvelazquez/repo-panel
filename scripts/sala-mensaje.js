#!/usr/bin/env node
'use strict';
// RP284: one session sends a message to another Gentle Shell session of a repo through the desktop feed, without the panel
// running. It finds the live session in the agent dirs (REPO_PANEL_FEED_ROOTS, or ~/.gentle-shell/agent and ~/.pi/agent), leaves
// a send_prompt in its inbox and, while the session has a question open, tries again every 5 s for up to 2 minutes.
// Prints one JSON line: { ok, data, attempts } or { ok: false, error: { code, message } }. Exit 0 got in, 1 it reached the inbox and
// did not get in (refused, or no answer), 2 nothing was sent.

const path = require('node:path');
const { readFeed, findSession, feedRoots } = require('../server/desktopfeed.js');
const { sendPrompt } = require('../server/desktopaction.js');

const USAGE = 'usage: node scripts/sala-mensaje.js --repo <folder> [--session <sessionId>] <text...|->\n'
  + '  --repo     folder of the repo where the target session works\n'
  + '  --session  sessionId of the target; without it, the only live session of the repo\n'
  + '  -          read the text from stdin\n';

function parse(argv) {
  const out = { words: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--repo' || a === '--session') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) return null;
      out[a.slice(2)] = argv[i += 1];
    } else if (a.startsWith('--')) {
      return null;
    } else {
      out.words.push(a);
    }
  }
  if (out.words.length > 1 && out.words.includes('-')) return null;
  return out.repo && out.words.length ? out : null;
}

const readStdin = () => new Promise((resolve) => {
  let data = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { data += chunk; });
  process.stdin.on('end', () => resolve(data));
});

function finish(res, code) {
  process.stdout.write(`${JSON.stringify(res)}\n`);
  process.exitCode = code;
}

async function main() {
  const args = parse(process.argv.slice(2));
  if (!args) {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }
  const text = args.words.length === 1 && args.words[0] === '-' ? (await readStdin()).replace(/\s+$/, '') : args.words.join(' ');
  const roots = feedRoots();
  const repo = { id: 'repo', path: path.resolve(args.repo) };
  let sessionId = args.session;
  if (!sessionId) {
    const live = readFeed({ roots, repos: [repo] }).sessions.repo.map((s) => s.id);
    if (live.length !== 1) {
      const error = live.length ? { code: 'ambiguous', message: 'the repo has several live sessions; choose one with --session' } : { code: 'no_session', message: 'the repo has no live session in the feed' };
      finish({ ok: false, error, ...(live.length ? { sessions: live } : {}) }, 2);
      return;
    }
    [sessionId] = live;
  }
  const target = findSession({ roots, repo, sessionId });
  if (!target) {
    finish({ ok: false, error: { code: 'no_session', message: 'no live session of that repo with that id in the feed' } }, 2);
    return;
  }
  const res = await sendPrompt(target, text);
  finish(res, res.ok ? 0 : res.attempts ? 1 : 2);
}

main();
