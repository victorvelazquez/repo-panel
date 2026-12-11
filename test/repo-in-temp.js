'use strict';
// The install scripts refuse to run from a copy inside the OS temp folder (Test-UnderTemp in scripts/*.ps1), which is where a CRLF
// simulation or a scratch copy of the repository usually lives. Their dry-run tests are skipped there, with the reason, instead of failing.
const os = require('node:os');
const path = require('node:path');

// Same rule as Test-UnderTemp: the folder is the temp folder or inside it; Windows compares without case.
function underTemp(dir, temp = os.tmpdir(), platform = process.platform) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const norm = (d) => p.resolve(d).replace(/[\\/]+$/, '') + p.sep;
  const fold = (s) => (platform === 'win32' ? s.toLowerCase() : s);
  return fold(norm(dir)).startsWith(fold(norm(temp)));
}

// The `skip` for a test that runs an install script for real (dry run): only on Windows and only from a copy outside temp.
function realRepoSkip(root, what) {
  if (process.platform !== 'win32') return `the ${what} scripts are Windows only`;
  if (underTemp(root)) return `this copy of the repository lives in the OS temp folder, where the ${what} scripts refuse to run by design`;
  return false;
}

module.exports = { underTemp, realRepoSkip };
