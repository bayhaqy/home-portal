import os from 'node:os';
import net from 'node:net';
import { execFile } from 'node:child_process';
import path from 'node:path';

export interface RdpStatus {
  /** null = could not be read. */
  rdpEnabled: boolean | null;
  /** Network Level Authentication. null = could not be read. */
  nlaEnabled: boolean | null;
  portListening: boolean;
  lanIp: string | null;
}

/** This PC's primary LAN IPv4 address (for Android RDP over WARP / local Wi-Fi). */
export function getLanIp(): string | null {
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return null;
}

function regQueryDword(regPath: string, valueName: string): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(
      path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'), // absolute: no PATH/cwd lookup
      ['query', regPath, '/v', valueName],
      { timeout: 5000 },
      (err, stdout) => {
        if (err) return resolve(null);
        const m = stdout.match(/0x[0-9a-fA-F]+/);
        if (!m) return resolve(null);
        const n = parseInt(m[0], 16);
        resolve(Number.isFinite(n) ? n : null);
      },
    );
  });
}

function portOpen(host: string, port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, host);
    const done = (v: boolean) => {
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve(v);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/** Read-only live RDP status of this PC. Never throws. */
export async function getRdpStatus(): Promise<RdpStatus> {
  const [deny, nla, open] = await Promise.all([
    regQueryDword(
      'HKLM\\System\\CurrentControlSet\\Control\\Terminal Server',
      'fDenyTSConnections',
    ),
    regQueryDword(
      'HKLM\\System\\CurrentControlSet\\Control\\Terminal Server\\WinStations\\RDP-Tcp',
      'UserAuthentication',
    ),
    portOpen('127.0.0.1', 3389),
  ]);
  return {
    rdpEnabled: deny === null ? null : deny === 0,
    nlaEnabled: nla === null ? null : nla === 1,
    portListening: open,
    lanIp: getLanIp(),
  };
}
