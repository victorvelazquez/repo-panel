'use strict';
// RP276: the install scripts refuse to run from a copy inside the OS temp folder (Test-UnderTemp in scripts/*.ps1), so their dry-run tests
// are skipped there with a reason instead of failing. underTemp must agree with Test-UnderTemp: same folder or inside it, case-insensitive.
const test = require('node:test');
const assert = require('node:assert/strict');
const { underTemp } = require('./repo-in-temp.js');

const TEMP = 'C:\\Users\\me\\AppData\\Local\\Temp';

test('a folder inside the temp folder, or the temp folder itself, is under temp', () => {
  assert.equal(underTemp('C:\\Users\\me\\AppData\\Local\\Temp\\abc\\repo-panel', TEMP, 'win32'), true);
  assert.equal(underTemp(TEMP, `${TEMP}\\`, 'win32'), true);
});

test('Windows compares without case, like the scripts do', () => {
  assert.equal(underTemp('c:\\users\\ME\\appdata\\local\\temp\\x', TEMP, 'win32'), true);
});

test('a folder outside temp, or a sibling that only shares the prefix, is not under temp', () => {
  assert.equal(underTemp('C:\\Users\\me\\Developer\\Tools\\repo-panel', TEMP, 'win32'), false);
  assert.equal(underTemp('C:\\Users\\me\\AppData\\Local\\Temp2\\repo-panel', TEMP, 'win32'), false);
});
