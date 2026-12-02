import type { MessageKey } from '@/lib/i18n/core';
// KeyboardEvent.code -> Windows virtual-key code, plus the special-keys sheet.

export const VK = {
  BACK: 0x08,
  TAB: 0x09,
  ENTER: 0x0d,
  SHIFT: 0xa0,
  CTRL: 0xa2,
  ALT: 0xa4,
  ESC: 0x1b,
  SPACE: 0x20,
  PGUP: 0x21,
  PGDN: 0x22,
  END: 0x23,
  HOME: 0x24,
  LEFT: 0x25,
  UP: 0x26,
  RIGHT: 0x27,
  DOWN: 0x28,
  PRTSC: 0x2c,
  INS: 0x2d,
  DEL: 0x2e,
  WIN: 0x5b,
  APPS: 0x5d,
  F1: 0x70,
} as const;

const CODE_TO_VK: Record<string, number> = {
  Backspace: 0x08,
  Tab: 0x09,
  Enter: 0x0d,
  NumpadEnter: 0x0d,
  ShiftLeft: 0xa0,
  ShiftRight: 0xa1,
  ControlLeft: 0xa2,
  ControlRight: 0xa3,
  AltLeft: 0xa4,
  AltRight: 0xa5,
  MetaLeft: 0x5b,
  MetaRight: 0x5c,
  OSLeft: 0x5b,
  OSRight: 0x5c,
  ContextMenu: 0x5d,
  Pause: 0x13,
  CapsLock: 0x14,
  Escape: 0x1b,
  Space: 0x20,
  PageUp: 0x21,
  PageDown: 0x22,
  End: 0x23,
  Home: 0x24,
  ArrowLeft: 0x25,
  ArrowUp: 0x26,
  ArrowRight: 0x27,
  ArrowDown: 0x28,
  PrintScreen: 0x2c,
  Insert: 0x2d,
  Delete: 0x2e,
  NumpadMultiply: 0x6a,
  NumpadAdd: 0x6b,
  NumpadSubtract: 0x6d,
  NumpadDecimal: 0x6e,
  NumpadDivide: 0x6f,
  NumLock: 0x90,
  ScrollLock: 0x91,
  Semicolon: 0xba,
  Equal: 0xbb,
  Comma: 0xbc,
  Minus: 0xbd,
  Period: 0xbe,
  Slash: 0xbf,
  Backquote: 0xc0,
  BracketLeft: 0xdb,
  Backslash: 0xdc,
  BracketRight: 0xdd,
  Quote: 0xde,
  IntlBackslash: 0xe2,
  AudioVolumeMute: 0xad,
  AudioVolumeDown: 0xae,
  AudioVolumeUp: 0xaf,
  MediaTrackNext: 0xb0,
  MediaTrackPrevious: 0xb1,
  MediaStop: 0xb2,
  MediaPlayPause: 0xb3,
};

/** Map a KeyboardEvent.code to a Windows VK, or null if unknown. */
export function codeToVk(code: string): number | null {
  if (!code) return null;
  const direct = CODE_TO_VK[code];
  if (direct !== undefined) return direct;
  let m = /^Key([A-Z])$/.exec(code);
  if (m) return m[1].charCodeAt(0);
  m = /^Digit([0-9])$/.exec(code);
  if (m) return 0x30 + Number(m[1]);
  m = /^Numpad([0-9])$/.exec(code);
  if (m) return 0x60 + Number(m[1]);
  m = /^F([0-9]{1,2})$/.exec(code);
  if (m) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 24) return 0x6f + n;
  }
  return null;
}

/** VK for a single typed letter/digit (used when modifier latches are on). */
export function charToVk(ch: string): number | null {
  if (ch.length !== 1) return null;
  const c = ch.toUpperCase();
  if (c >= 'A' && c <= 'Z') return c.charCodeAt(0);
  if (c >= '0' && c <= '9') return c.charCodeAt(0);
  if (c === ' ') return VK.SPACE;
  return null;
}

export type Modifier = 'ctrl' | 'alt' | 'shift' | 'win';
export const MOD_VK: Record<Modifier, number> = {
  ctrl: VK.CTRL,
  alt: VK.ALT,
  shift: VK.SHIFT,
  win: VK.WIN,
};

/** Plain text, or a message key to translate at render time. */
export type Txt = string | { key: MessageKey };
const L = (key: MessageKey): Txt => ({ key });

export interface SpecialKey {
  label: string;
  /** Screen-reader label. */
  aria: Txt;
  keys: number[];
  /** Ask for confirmation first (e.g. Alt+F4). */
  confirm?: Txt;
}

export interface SpecialGroup {
  title: Txt;
  items: SpecialKey[];
}

const k = (label: string, aria: Txt, keys: number[], confirm?: Txt): SpecialKey => ({ label, aria, keys, confirm });

export const SPECIAL_GROUPS: SpecialGroup[] = [
  {
    title: L('remote.k.general'),
    items: [
      k('Esc', 'Escape', [VK.ESC]),
      k('Tab', 'Tab', [VK.TAB]),
      k('Enter', 'Enter', [VK.ENTER]),
      k('⌫', 'Backspace', [VK.BACK]),
      k('Del', 'Delete', [VK.DEL]),
      k('Win', L('remote.k.win'), [VK.WIN]),
      k('Home', 'Home', [VK.HOME]),
      k('End', 'End', [VK.END]),
      k('PgUp', 'Page Up', [VK.PGUP]),
      k('PgDn', 'Page Down', [VK.PGDN]),
      k('Ins', 'Insert', [VK.INS]),
      k('PrtSc', 'Print Screen', [VK.PRTSC]),
    ],
  },
  {
    title: L('remote.k.arrows'),
    items: [
      k('←', L('remote.k.left'), [VK.LEFT]),
      k('↑', L('remote.k.up'), [VK.UP]),
      k('↓', L('remote.k.down'), [VK.DOWN]),
      k('→', L('remote.k.right'), [VK.RIGHT]),
    ],
  },
  {
    title: L('remote.k.shortcuts'),
    items: [
      k('Alt+Tab', L('remote.k.alttab'), [VK.ALT, VK.TAB]),
      k('Ctrl+C', L('remote.k.copy'), [VK.CTRL, 0x43]),
      k('Ctrl+V', L('remote.k.paste'), [VK.CTRL, 0x56]),
      k('Ctrl+X', L('remote.k.cut'), [VK.CTRL, 0x58]),
      k('Ctrl+Z', L('remote.k.undo'), [VK.CTRL, 0x5a]),
      k('Ctrl+A', L('remote.k.selall'), [VK.CTRL, 0x41]),
      k('Ctrl+S', L('remote.k.save'), [VK.CTRL, 0x53]),
      k('Win+D', L('remote.k.desktop'), [VK.WIN, 0x44]),
      k('Win+E', L('remote.k.explorer'), [VK.WIN, 0x45]),
      k('Win+R', L('remote.k.run'), [VK.WIN, 0x52]),
      k('Task Mgr', 'Task Manager, Ctrl Shift Escape', [VK.CTRL, VK.SHIFT, VK.ESC]),
      k('Alt+F4', L('remote.k.altf4'), [VK.ALT, VK.F1 + 3], L('remote.k.altf4_confirm')),
    ],
  },
  {
    title: L('remote.k.function'),
    items: Array.from({ length: 12 }, (_, i) => k(`F${i + 1}`, `F${i + 1}`, [VK.F1 + i])),
  },
];
