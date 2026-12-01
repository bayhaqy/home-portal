import { execFile } from 'node:child_process';
import path from 'node:path';

export interface RdpSessionEvent {
  time: string;
  eventId: number;
  user: string;
  ip: string;
  kind: string;
}

// Fixed read-only query: recent RDP logons (1149) and session changes
// (21 logon, 22 shell start, 23 logoff, 24 disconnect, 25 reconnect).
const PS = `
$ErrorActionPreference = 'Stop';
$events = @();
$events += Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-TerminalServices-RemoteConnectionManager/Operational'; ID=1149} -MaxEvents 20 -ErrorAction SilentlyContinue | ForEach-Object {
  [pscustomobject]@{ time=$_.TimeCreated.ToString('o'); eventId=$_.Id; user=[string]$_.Properties[0].Value; ip=[string]$_.Properties[2].Value; kind='logon' }
};
$events += Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-TerminalServices-LocalSessionManager/Operational'; ID=21,22,23,24,25} -MaxEvents 30 -ErrorAction SilentlyContinue | ForEach-Object {
  $k = @{21='logon';22='shell start';23='logoff';24='disconnect';25='reconnect'}[$_.Id];
  [pscustomobject]@{ time=$_.TimeCreated.ToString('o'); eventId=$_.Id; user=[string]$_.Properties[0].Value; ip=''; kind=$k }
};
$events | Sort-Object time -Descending | Select-Object -First 40 | ConvertTo-Json -Compress
`;

/**
 * Recent RDP sessions from the Windows Event Log (read-only).
 * Returns available:false when the logs cannot be read (e.g. permissions).
 */
export function getRdpSessions(): Promise<{ available: boolean; events: RdpSessionEvent[] }> {
  return new Promise((resolve) => {
    execFile(
      path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), // absolute: no PATH/cwd lookup
      ['-NoProfile', '-NonInteractive', '-Command', PS],
      { timeout: 15000, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout.trim()) return resolve({ available: false, events: [] });
        try {
          const parsed: unknown = JSON.parse(stdout);
          const arr = Array.isArray(parsed) ? parsed : [parsed];
          const events = arr
            .filter(
              (e): e is Record<string, unknown> =>
                !!e && typeof e === 'object' && typeof e.time === 'string',
            )
            .map((e) => ({
              time: String(e.time),
              eventId: typeof e.eventId === 'number' ? e.eventId : 0,
              user: String(e.user ?? ''),
              ip: String(e.ip ?? ''),
              kind: String(e.kind ?? ''),
            }));
          resolve({ available: true, events });
        } catch {
          resolve({ available: false, events: [] });
        }
      },
    );
  });
}
