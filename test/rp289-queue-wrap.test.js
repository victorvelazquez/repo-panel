'use strict';
// RP289: a long queued message wraps inside the box, up to 3 lines, with Show more; an opened one shows all of it with Show less.
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/resumen.js');

const q = { steering: ['fix the parser'], followUp: ['then summarize'] };

test('rp289-a: each item has a toggle with its key, hidden and closed until the text overflows', () => {
  const html = R.queueRowHtml(q);
  assert.match(html, /<li class="q-item">[\s\S]*?fix the parser[\s\S]*?<button type="button" class="q-more" data-act="chat-qmore" data-key="s0" hidden>Show more<\/button><\/li>/);
  assert.match(html, /<li class="q-item">[\s\S]*?then summarize[\s\S]*?data-key="f0" hidden>Show more<\/button><\/li>/);
});

test('rp289-b: an opened item shows all its text with a visible Show less; the others stay closed', () => {
  const html = R.queueRowHtml(q, new Set(['f0']));
  assert.match(html, /<li class="q-item open">[\s\S]*?then summarize[\s\S]*?data-key="f0">Show less<\/button><\/li>/);
  assert.match(html, /<li class="q-item">[\s\S]*?fix the parser[\s\S]*?data-key="s0" hidden>Show more/);
});
