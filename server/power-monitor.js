'use strict';
// Power sampler: every HOME_POWER_INTERVAL_S (default 60) it records the system draw of this PC.
// No elevation, no drivers, no shell: execFile with fixed arguments only.
//   (a) battery discharge/charge rate + AC state via PowerShell CIM (root\wmi BatteryStatus) = real watts on battery
//   (b) NVIDIA GPU power via nvidia-smi when present
//   (c) CPU utilisation from os.cpus() deltas
//   (d) otherwise idle + (max-idle)*cpu from the user's profile (an ESTIMATE, labelled as such)
// Samples on battery also feed a running calibration SUGGESTION (never written to the profile by itself).
// Standalone dry run (no DB writes):  node server/power-monitor.js --once

const os = require('node:os');
const { execFile: nodeExecFile } = require('node:child_process');
const core = require('./power-core');

const DEVICE_ID = 'local';
const PS_ARGS = [
  '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
  "$ErrorActionPreference='SilentlyContinue';" +
  '$n=@(Get-CimInstance -ClassName Win32_Battery).Count;' +
  '$s=Get-CimInstance -Namespace root\\wmi -ClassName BatteryStatus|Select-Object -First 1 PowerOnline,Discharging,Charging,DischargeRate,ChargeRate;' +
  '[pscustomobject]@{n=$n;s=$s}|ConvertTo-Json -Compress -Depth 3',
];
const NVIDIA_ARGS = ['--query-gpu=power.draw', '--format=csv,noheader,nounits'];
const NVIDIA_RETRY_MS = 30 * 60 * 1000; // after "not found" do not spawn it again for a while

function runFile(execFile, file, args, timeout) {
  return new Promise((resolve) => {
    try {
      execFile(file, args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' }, (err, stdout) => {
        resolve(err ? { ok: false, err, out: '' } : { ok: true, out: String(stdout || '') });
      });
    } catch (err) {
      resolve({ ok: false, err, out: '' });
    }
  });
}

/**
 * deps (all injectable for tests): db, execFile, cpus, now, intervalMs, log.
 * Returns { collect, sampleOnce, start, stop }.
 */
function createMonitor(deps = {}) {
  const execFile = deps.execFile || nodeExecFile;
  const cpus = deps.cpus || (() => os.cpus());
  const now = deps.now || (() => Date.now());
  const log = deps.log || ((m) => console.log(m));
  const db = deps.db || null;
  const intervalMs = deps.intervalMs || 60000;
  const platform = deps.platform || process.platform;

  let prevCpu = null;
  let nvidiaBlockedUntil = 0;
  let timer = null;
  let busy = false;
  let prevSample = null;
  let prevLoaded = false;

  /** One reading of all sources. Never throws. */
  async function collect() {
    const sources = { battery: false, nvidia: false, cpu: false };
    let battery = { present: false, acOnline: null, dischargeW: null, chargeW: null };
    if (platform === 'win32') {
      const r = await runFile(execFile, 'powershell.exe', PS_ARGS, 15000);
      if (r.ok) battery = core.parseBattery(r.out);
    }
    sources.battery = battery.present;
    let gpuW = null;
    if (now() >= nvidiaBlockedUntil) {
      const r = await runFile(execFile, 'nvidia-smi', NVIDIA_ARGS, 4000);
      if (r.ok) gpuW = core.parseNvidia(r.out);
      else if (r.err && r.err.code === 'ENOENT') nvidiaBlockedUntil = now() + NVIDIA_RETRY_MS;
      else nvidiaBlockedUntil = now() + 5 * 60 * 1000;
    }
    sources.nvidia = gpuW !== null;
    const cur = cpus();
    const cpuUtil = core.cpuUtilFromSnapshots(prevCpu, cur);
    prevCpu = cur;
    sources.cpu = cpuUtil !== null;
    return { battery, gpuW, cpuUtil, sources };
  }

  function baseline() {
    prevCpu = cpus();
  }

  /** Collect, resolve watts, persist (when a DB is attached). Returns the sample or null. */
  async function sampleOnce() {
    if (busy) return null;
    busy = true;
    try {
      const c = await collect();
      if (c.cpuUtil === null && !(c.battery.present && c.battery.dischargeW != null)) return null; // nothing to go on yet
      const ts = now();
      if (!db) return { ts, ...c };
      core.ensureSchema(db);
      const profile = core.ensureDevice(db, DEVICE_ID, { name: os.hostname() || 'PC' }, ts);
      const r = core.resolveWatts({ profile, battery: c.battery, gpuW: c.gpuW, cpuUtil: c.cpuUtil ?? 0 });
      const sample = { ts, watts: r.watts, source: r.source, measured: r.measured, onBattery: r.onBattery, cpuUtil: c.cpuUtil, gpuW: c.gpuW };
      if (!prevLoaded) { prevSample = core.lastSample(db, DEVICE_ID); prevLoaded = true; }
      core.applySample(db, DEVICE_ID, sample, prevSample);
      prevSample = { ts, watts: r.watts, measured: r.measured };
      if (r.measured && c.cpuUtil !== null) {
        const y = Math.max(0, r.watts - (c.gpuW || 0));
        core.setSetting(db, 'calibration', core.calUpdate(core.getSetting(db, 'calibration', null), c.cpuUtil, y));
      }
      core.setSetting(db, 'status', { ts, sources: c.sources, source: r.source, interval_s: Math.round(intervalMs / 1000) });
      if (ts % 3600000 < intervalMs) core.prune(db, ts);
      return sample;
    } catch (err) {
      log(`[power] sample failed: ${err && err.message}`);
      return null;
    } finally {
      busy = false;
    }
  }

  function start() {
    if (timer) return;
    baseline();
    timer = setInterval(() => { void sampleOnce(); }, intervalMs);
    timer.unref();
    const first = setTimeout(() => { void sampleOnce(); }, 5000); // measure CPU over the first few seconds
    first.unref();
  }
  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { collect, sampleOnce, baseline, start, stop };
}

let instance = null;

/** Called from server.js. HOME_POWER_ENABLED=0 disables; HOME_POWER_INTERVAL_S sets the period (10..600 s). */
function boot() {
  if (instance) return instance;
  if (process.env.HOME_POWER_ENABLED === '0') return null;
  const common = require('./common');
  const s = Number(process.env.HOME_POWER_INTERVAL_S);
  const intervalMs = Number.isFinite(s) && s > 0 ? Math.min(600, Math.max(10, s)) * 1000 : 60000;
  instance = createMonitor({ db: common.openDb(), intervalMs });
  instance.start();
  return instance;
}

module.exports = { createMonitor, boot, PS_ARGS, NVIDIA_ARGS, DEVICE_ID };

if (require.main === module && process.argv.includes('--once')) {
  (async () => {
    const m = createMonitor({});
    m.baseline();
    await new Promise((r) => setTimeout(r, 2000));
    const c = await m.collect();
    const out = {
      battery_present: c.battery.present,
      ac_online: c.battery.acOnline,
      discharge_rate_available: c.battery.dischargeW !== null,
      charge_rate_available: c.battery.chargeW !== null,
      nvidia_available: c.sources.nvidia,
      cpu_available: c.sources.cpu,
      cpu_util: c.cpuUtil === null ? null : Math.round(c.cpuUtil * 100) / 100,
    };
    console.log(JSON.stringify(out));
  })();
}
