'use strict';
// RP279: the log of the permission mode the server keeps: one JSON line per record (a session start, a fall, a reposition), appended. Past LOG_MAX bytes the file
// starts over and the previous one is kept as `.1`. Without a file it keeps nothing; a failing write never reaches the session.
const fs = require('node:fs');

const LOG_MAX = 512 * 1024;

function createModeLog({ file = null } = {}) {
  return {
    add(record) {
      if (!file) return;
      try {
        let size = 0;
        try { size = fs.statSync(file).size; } catch { /* no file yet */ }
        if (size > LOG_MAX) fs.renameSync(file, `${file}.1`);
        fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
      } catch { /* the log never stops the session */ }
    },
  };
}

module.exports = { createModeLog, LOG_MAX };
