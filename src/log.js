'use strict';

// One logger for the whole bot: console (the launcher window) plus a
// local daily log file under data/logs/ for troubleshooting (plan s.8).

const fs = require('fs');
const path = require('path');

function createLogger(logDir) {
  function log(...args) {
    const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    const stamp = new Date().toISOString();
    console.log(line);
    try {
      fs.mkdirSync(logDir, { recursive: true });
      const day = stamp.slice(0, 10);
      fs.appendFileSync(path.join(logDir, `${day}.log`), `${stamp} ${line}\n`);
    } catch {
      // Logging must never take the bot down.
    }
  }
  return log;
}

module.exports = { createLogger };
