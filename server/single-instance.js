'use strict';
/*
 * Single-instance lock: a PID file created with the exclusive flag ('wx').
 * A leftover file from a dead process is treated as stale and replaced.
 */
const fs = require('fs');
const path = require('path');

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM'; // exists but not ours
  }
}

/**
 * Returns {ok:true, release} or {ok:false, pid}. Never throws for "already running".
 * opts.isAlive is injectable for tests.
 */
function acquire(file, opts = {}) {
  const isAlive = opts.isAlive || pidAlive;
  const myPid = opts.pid || process.pid;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = fs.openSync(file, 'wx');
      try { fs.writeSync(fd, String(myPid)); } finally { fs.closeSync(fd); }
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        try {
          if (Number(fs.readFileSync(file, 'utf8').trim()) === myPid) fs.unlinkSync(file);
        } catch (_) { /* already gone */ }
      };
      return { ok: true, release };
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
    }
    let other = NaN;
    try { other = Number(fs.readFileSync(file, 'utf8').trim()); } catch (_) { /* vanished: retry */ }
    if (Number.isInteger(other) && other !== myPid && isAlive(other)) return { ok: false, pid: other };
    try { fs.unlinkSync(file); } catch (_) { /* raced */ }
  }
  return { ok: false, pid: NaN };
}

module.exports = { acquire, pidAlive };
