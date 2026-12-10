import type { Terminal as XTerm, ITheme } from '@xterm/xterm';
import type { FitAddon as XFitAddon } from '@xterm/addon-fit';
import type { MessageKey, TFn } from '@/lib/i18n/core';

export type ShellId = 'powershell' | 'cmd' | 'pwsh' | 'bash' | 'sh';
export type TabStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'exited';

export interface TabMeta {
  key: string;
  id: string | null;
  title: string;
  shell: ShellId;
  elevated: boolean;
}

export interface TabError {
  code: string;
  message: string;
}

export interface TabState extends TabMeta {
  status: TabStatus;
  error: TabError | null;
}

export type TerminalCtor = typeof import('@xterm/xterm').Terminal;
export type FitAddonCtor = typeof import('@xterm/addon-fit').FitAddon;

export type ExtraKey = 'esc' | 'tab' | 'up' | 'down' | 'left' | 'right' | 'home' | 'end' | 'pgup' | 'pgdn';

export interface SessionDeps {
  parent: HTMLElement;
  Terminal: TerminalCtor;
  FitAddon: FitAddonCtor;
  fontSize: number;
  onChange: (key: string, patch: Partial<TabState>) => void;
  /** Applies on-screen Ctrl/Alt latches to typed data. */
  transformInput: (data: string) => string;
  /** Translator for messages shown in the terminal and in the error banner. */
  t: TFn;
}

export const TERM_THEME: ITheme = {
  background: '#0a0a0a',
  foreground: '#e5e5e5',
  cursor: '#ef4444',
  cursorAccent: '#0a0a0a',
  selectionBackground: 'rgba(239, 68, 68, 0.35)',
  black: '#1f1f1f',
  red: '#ef4444',
  green: '#4ade80',
  yellow: '#facc15',
  blue: '#60a5fa',
  magenta: '#f472b6',
  cyan: '#22d3ee',
  white: '#d4d4d4',
  brightBlack: '#525252',
  brightRed: '#f87171',
  brightGreen: '#86efac',
  brightYellow: '#fde047',
  brightBlue: '#93c5fd',
  brightMagenta: '#f9a8d4',
  brightCyan: '#67e8f9',
  brightWhite: '#ffffff',
};

const FONT_FAMILY = '"JetBrains Mono", "Cascadia Code", Consolas, ui-monospace, monospace';
const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000];
const MAX_ATTEMPTS = 16; // ~6 min: covers the server's 5 min resume window
const PING_MS = 25000;
const MAX_SEND = 60 * 1024;

const FATAL_MESSAGES: Record<string, MessageKey> = {
  elevated_denied: 'terminal.err.elevated_denied',
  elevated_unavailable: 'terminal.err.elevated_unavailable',
  limit: 'terminal.err.limit',
  bad_shell: 'terminal.err.bad_shell',
  spawn_failed: 'terminal.err.spawn_failed',
  session_expired: 'terminal.err.session_expired',
  taken_over: 'terminal.err.taken_over',
  bad_request: 'terminal.err.bad_request',
};

interface ServerMsg {
  t: string;
  d?: unknown;
  id?: unknown;
  code?: unknown;
  message?: unknown;
  resumed?: unknown;
  expired?: unknown;
}

function wsBase(): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}/ws/terminal`;
}

export class TermSession {
  readonly key: string;
  readonly el: HTMLDivElement;
  readonly term: XTerm;
  private fit: XFitAddon;
  private meta: TabMeta;
  private deps: SessionDeps;
  private ws: WebSocket | null = null;
  private status: TabStatus = 'connecting';
  private attempts = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private stopRetry = false;
  private disposed = false;
  private lastCols = 0;
  private lastRows = 0;

  constructor(meta: TabMeta, deps: SessionDeps) {
    this.key = meta.key;
    this.meta = { ...meta };
    this.deps = deps;
    this.el = document.createElement('div');
    this.el.className = 'absolute inset-0';
    // Inactive tabs stay laid out (visibility, not display) so xterm can measure and fit them.
    this.el.style.visibility = 'hidden';
    this.el.style.pointerEvents = 'none';
    deps.parent.appendChild(this.el); // xterm must open on an attached element
    this.term = new deps.Terminal({
      cursorBlink: true,
      fontSize: deps.fontSize,
      fontFamily: FONT_FAMILY,
      theme: TERM_THEME,
      scrollback: 5000,
      allowProposedApi: false,
      windowsPty: { backend: 'conpty' },
    });
    this.fit = new deps.FitAddon();
    this.term.loadAddon(this.fit);
    this.term.open(this.el);
    this.term.onData((d) => this.sendInput(this.deps.transformInput(d)));
  }

  get id(): string | null {
    return this.meta.id;
  }

  private set(patch: Partial<TabState>): void {
    if (patch.status) this.status = patch.status;
    if (patch.id !== undefined) this.meta.id = patch.id;
    this.deps.onChange(this.key, patch);
  }

  private raw(obj: object): void {
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  }

  sendInput(data: string): void {
    if (!data || this.status !== 'connected') return;
    for (let i = 0; i < data.length; i += MAX_SEND) {
      this.raw({ t: 'i', d: data.slice(i, i + MAX_SEND) });
    }
  }

  sendKey(key: ExtraKey, ctrl: boolean, alt: boolean): void {
    const mod = 1 + (alt ? 2 : 0) + (ctrl ? 4 : 0);
    const app = this.term.modes.applicationCursorKeysMode;
    const cursor = (c: string): string =>
      mod > 1 ? `\x1b[1;${mod}${c}` : app ? `\x1bO${c}` : `\x1b[${c}`;
    const tilde = (n: number): string => (mod > 1 ? `\x1b[${n};${mod}~` : `\x1b[${n}~`);
    const map: Record<ExtraKey, string> = {
      esc: '\x1b',
      tab: alt ? '\x1b\t' : '\t',
      up: cursor('A'),
      down: cursor('B'),
      right: cursor('C'),
      left: cursor('D'),
      home: cursor('H'),
      end: cursor('F'),
      pgup: tilde(5),
      pgdn: tilde(6),
    };
    this.sendInput(map[key]);
  }

  connect(fresh = false): void {
    if (this.disposed) return;
    this.clearTimers();
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      old.onclose = null;
      old.onmessage = null;
      try {
        old.close();
      } catch {
        /* ignore */
      }
    }
    if (fresh) this.meta.id = null;
    const dims = this.fit.proposeDimensions();
    const params = new URLSearchParams({
      shell: this.meta.shell,
      elevated: this.meta.elevated ? '1' : '0',
    });
    if (dims && dims.cols > 1 && dims.rows > 1) {
      params.set('cols', String(dims.cols));
      params.set('rows', String(dims.rows));
    }
    if (this.meta.id) params.set('resume', this.meta.id);
    this.set({ status: this.attempts > 0 ? 'reconnecting' : 'connecting', error: null });

    let ws: WebSocket;
    try {
      ws = new WebSocket(`${wsBase()}?${params.toString()}`);
    } catch {
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onmessage = (ev: MessageEvent) => {
      if (typeof ev.data !== 'string') return;
      let msg: ServerMsg;
      try {
        msg = JSON.parse(ev.data) as ServerMsg;
      } catch {
        return;
      }
      this.onMessage(msg);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearTimers();
      if (this.disposed || this.stopRetry || this.status === 'exited') return;
      this.scheduleRetry();
    };
  }

  private onMessage(msg: ServerMsg): void {
    switch (msg.t) {
      case 'ready': {
        const id = typeof msg.id === 'string' ? msg.id : null;
        this.attempts = 0;
        this.stopRetry = false;
        if (msg.expired === true) {
          this.term.write(`\r\n\x1b[33m${this.deps.t('terminal.prev_expired')}\x1b[0m\r\n`);
        }
        this.set({ id, status: 'connected', error: null });
        this.lastCols = 0;
        this.lastRows = 0;
        this.fitNow();
        this.pingTimer = setInterval(() => this.raw({ t: 'ping' }), PING_MS);
        break;
      }
      case 'replay':
        if (typeof msg.d === 'string') {
          this.term.reset();
          this.term.write(msg.d);
        }
        break;
      case 'o':
        if (typeof msg.d === 'string') this.term.write(msg.d);
        break;
      case 'exit': {
        const code = typeof msg.code === 'number' ? msg.code : '?';
        this.term.write(`\r\n\x1b[90m${this.deps.t('terminal.proc_exit', { code })}\x1b[0m\r\n`);
        this.stopRetry = true;
        this.set({ id: null, status: 'exited' });
        break;
      }
      case 'error': {
        const code = typeof msg.code === 'string' ? msg.code : 'error';
        const message =
          FATAL_MESSAGES[code]
            ? this.deps.t(FATAL_MESSAGES[code])
            : typeof msg.message === 'string'
              ? msg.message
              : this.deps.t('terminal.err.generic');
        this.stopRetry = true;
        if (code === 'session_expired' || code === 'elevated_denied') this.meta.id = null;
        this.set({ status: 'disconnected', error: { code, message }, id: this.meta.id });
        break;
      }
      default:
        break;
    }
  }

  private scheduleRetry(): void {
    if (this.attempts >= MAX_ATTEMPTS) {
      this.set({ status: 'disconnected' });
      return;
    }
    const delay = BACKOFF_MS[Math.min(this.attempts, BACKOFF_MS.length - 1)];
    this.attempts += 1;
    this.set({ status: 'reconnecting' });
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  /** Network came back / tab visible again: retry right away if waiting. */
  kick(): void {
    if (this.status === 'reconnecting' && this.retryTimer && !this.stopRetry) {
      this.attempts = Math.min(this.attempts, 1);
      this.connect();
    }
  }

  /** Manual "Sambung ulang" / "Mulai ulang". */
  reconnect(): void {
    this.stopRetry = false;
    this.attempts = 0;
    const fresh = this.status === 'exited';
    if (fresh) this.term.reset();
    this.connect(fresh);
  }

  fitNow(): void {
    if (this.disposed || !this.el.isConnected) return;
    if (this.el.clientWidth < 20 || this.el.clientHeight < 20) return;
    try {
      this.fit.fit();
    } catch {
      return;
    }
    const { cols, rows } = this.term;
    if (cols !== this.lastCols || rows !== this.lastRows) {
      this.lastCols = cols;
      this.lastRows = rows;
      this.raw({ t: 'r', c: cols, r: rows });
    }
  }

  show(visible: boolean): void {
    this.el.style.visibility = visible ? 'visible' : 'hidden';
    this.el.style.pointerEvents = visible ? 'auto' : 'none';
    if (visible) {
      requestAnimationFrame(() => {
        this.fitNow();
        this.term.scrollToBottom();
      });
    }
  }

  setFontSize(size: number): void {
    this.term.options.fontSize = size;
    this.fitNow();
  }

  setTitle(title: string): void {
    this.meta.title = title;
  }

  /** Explicit close: kill the remote shell, then dispose. */
  close(): void {
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN && this.status === 'connected') {
      this.raw({ t: 'close' });
    } else if (this.meta.id) {
      // Not attached right now: ask the server to kill the detached shell.
      const params = new URLSearchParams({ close: '1', resume: this.meta.id });
      try {
        const k = new WebSocket(`${wsBase()}?${params.toString()}`);
        setTimeout(() => {
          try {
            k.close();
          } catch {
            /* ignore */
          }
        }, 5000);
      } catch {
        /* ignore */
      }
    }
    this.dispose();
  }

  /** Detach without killing the remote shell (page unmount / reload). */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearTimers();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    try {
      this.term.dispose();
    } catch {
      /* ignore */
    }
    this.el.remove();
  }

  private clearTimers(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }
}

/** Probe server capabilities (shell list, elevated availability). */
export interface Caps {
  shells: { id: ShellId; label: string }[];
  elevated: { allowed: boolean; available: boolean; reason: string | null };
  maxTabs: number;
}

export function probeCaps(timeoutMs = 4000): Promise<Caps | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: Caps | null): void => {
      if (done) return;
      done = true;
      resolve(v);
    };
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${wsBase()}?probe=1`);
    } catch {
      finish(null);
      return;
    }
    const timer = setTimeout(() => {
      finish(null);
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }, timeoutMs);
    ws.onmessage = (ev: MessageEvent) => {
      clearTimeout(timer);
      try {
        const m = JSON.parse(String(ev.data)) as Partial<Caps> & { t?: string };
        if (m.t === 'caps' && Array.isArray(m.shells) && m.elevated) {
          finish({
            shells: m.shells.filter(
              (s): s is { id: ShellId; label: string } =>
                !!s && (s.id === 'powershell' || s.id === 'cmd' || s.id === 'pwsh'),
            ),
            elevated: {
              allowed: m.elevated.allowed === true,
              available: m.elevated.available === true,
              reason: typeof m.elevated.reason === 'string' ? m.elevated.reason : null,
            },
            maxTabs: typeof m.maxTabs === 'number' ? m.maxTabs : 0,
          });
          return;
        }
      } catch {
        /* ignore */
      }
      finish(null);
    };
    ws.onclose = () => {
      clearTimeout(timer);
      finish(null);
    };
  });
}
