import os from 'node:os';
import { statfs } from 'node:fs/promises';

export interface SystemStats {
  hostname: string;
  platform: string;
  uptimeSec: number;
  cpuPercent: number | null;
  cpuCount: number;
  memUsedBytes: number;
  memTotalBytes: number;
  diskPath: string;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  nodeVersion: string;
  sampledAt: number;
}

interface CpuSnap {
  idle: number;
  total: number;
}

const TTL_MS = 10_000;
let cache: { at: number; value: SystemStats } | null = null;
let prevSnap: CpuSnap | null = null;

function snapshot(): CpuSnap {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

async function cpuPercent(): Promise<number | null> {
  const before = prevSnap ?? snapshot();
  if (!prevSnap) await new Promise((r) => setTimeout(r, 250));
  const now = snapshot();
  prevSnap = now;
  const dTotal = now.total - before.total;
  const dIdle = now.idle - before.idle;
  if (dTotal <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 100)));
}

/** Cheap PC stats for the home dashboard, cached ~10 s. Never throws. */
export async function getSystemStats(): Promise<SystemStats> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;

  const diskPath = process.platform === 'win32' ? 'C:\\' : '/';
  let diskFreeBytes: number | null = null;
  let diskTotalBytes: number | null = null;
  try {
    const s = await statfs(diskPath);
    diskFreeBytes = Number(s.bavail) * Number(s.bsize);
    diskTotalBytes = Number(s.blocks) * Number(s.bsize);
  } catch {
    /* leave null */
  }

  let cpu: number | null = null;
  try {
    cpu = await cpuPercent();
  } catch {
    /* leave null */
  }

  const total = os.totalmem();
  const value: SystemStats = {
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    uptimeSec: Math.round(os.uptime()),
    cpuPercent: cpu,
    cpuCount: os.cpus().length,
    memUsedBytes: total - os.freemem(),
    memTotalBytes: total,
    diskPath: diskPath.replace(/\\$/, ''),
    diskFreeBytes,
    diskTotalBytes,
    nodeVersion: process.version,
    sampledAt: Date.now(),
  };
  cache = { at: Date.now(), value };
  return value;
}

export function formatBytes(n: number): string {
  const gb = n / 1024 ** 3;
  if (gb >= 100) return `${Math.round(gb)} GB`;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${Math.round(n / 1024 ** 2)} MB`;
}

export function formatUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d} hari ${h} jam`;
  if (h > 0) return `${h} jam ${m} menit`;
  return `${m} menit`;
}
