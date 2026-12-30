/** Keeps an eye on Mochi's server: where its errors go, and when to stop restarting it. No Electron here, so it can be tested. */
const { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeSync } = require('node:fs');
const path = require('node:path');

const MAX_LOG_BYTES = 1_000_000;

/** Opens the log for a server that is about to start. Keeps one older file. */
function openServerLog(file) {
  mkdirSync(path.dirname(file), { recursive: true });
  if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_LOG_BYTES) renameSync(file, `${file}.old`);
  const fd = openSync(file, 'a');
  writeSync(fd, `\n--- started ${new Date().toISOString()}\n`);
  return { fd, close: () => closeSync(fd) };
}

/** The line that says what went wrong in the latest run, or an empty string. */
function lastProblem(file) {
  try {
    const run = readFileSync(file, 'utf8').split('--- started ').at(-1);
    return (run.match(/^\s*(?:Uncaught |Refusing to start|\w*Error\b).*$/gm) ?? []).at(-1)?.trim().slice(0, 300) ?? '';
  } catch {
    return '';
  }
}

/** After a crash: how long to wait before starting again, or null after too many crashes close together. */
function createRestartPolicy({ max = 3, windowMs = 5 * 60_000, now = Date.now } = {}) {
  let crashes = [];
  return {
    next() {
      crashes = [...crashes.filter((t) => now() - t < windowMs), now()];
      return crashes.length > max ? null : crashes.length * 1000;
    },
    reset() {
      crashes = [];
    },
  };
}

module.exports = { createRestartPolicy, lastProblem, openServerLog };
