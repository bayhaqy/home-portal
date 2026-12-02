// Translated counterparts of the pure Indonesian helpers in tool-hint.ts / live-protocol.ts / machine.ts.
// Those originals stay dependency-free (they are unit-tested through Node's native TypeScript stripping);
// the UI uses these wrappers so hints, spoken fillers and errors follow the visitor's language.
import { ht } from '../i18n-helper';
import type { VoiceState } from './machine';

const RULES: [RegExp, Parameters<typeof ht>[0]][] = [
  [/browser|cdp|vault|web|navigate|screenshot/i, 'hermes.vo.h.browser'],
  [/search|cari|google|bing/i, 'hermes.vo.h.search'],
  [/terminal|shell|bash|powershell|exec|command|process/i, 'hermes.vo.h.cmd'],
  [/read|file|cat|glob|grep|ls\b/i, 'hermes.vo.h.read'],
  [/write|edit|patch|apply/i, 'hermes.vo.h.write'],
  [/computer|desktop|screen|mouse|click|keyboard/i, 'hermes.vo.h.screen'],
  [/vision|image|camera|photo/i, 'hermes.vo.h.vision'],
  [/memory|recall/i, 'hermes.vo.h.memory'],
  [/todo|plan/i, 'hermes.vo.h.plan'],
  [/delegate|subagent|agent/i, 'hermes.vo.h.delegate'],
  [/code|python|node|script/i, 'hermes.vo.h.code'],
];

/** Short activity hint for a tool call, in the visitor's language. */
export function toolHintT(tool: string | undefined): string {
  const t = (tool || '').trim();
  if (!t) return ht('hermes.vo.h.working');
  for (const [re, key] of RULES) if (re.test(t)) return ht(key);
  return ht('hermes.vo.h.tool', { tool: t.replace(/[_-]+/g, ' ').slice(0, 24) });
}

/** Spoken filler after a long silence; `n` counts how many were already spoken in this turn. */
export function fillerT(hint: string, n: number): string {
  if (n === 0) return hint && hint !== ht('hermes.vo.h.working') ? ht('hermes.vo.f0', { hint }) : ht('hermes.vo.f0b');
  if (n === 1) return ht('hermes.vo.f1');
  return ht('hermes.vo.f2');
}

export function liveErrorT(status: number, serverMessage?: string): string {
  const m = (serverMessage || '').toLowerCase();
  if (status === 401 || status === 403) return ht('hermes.vo.e.auth');
  if (status === 429) return ht('hermes.vo.e.rate');
  if (status === 503 || m.includes('api key') || m.includes('openai')) return ht('hermes.vo.e.nokey');
  if (status === 502 || status === 504) return ht('hermes.vo.e.down');
  if (status === 400) return ht('hermes.vo.e.bad');
  return ht('hermes.vo.e.fail');
}

export function liveNotActiveHelp(): string {
  return ht('hermes.vo.live_help');
}

export function phaseT(s: VoiceState): string {
  if (s.phase === 'error') return ht('hermes.vo.p.error');
  if (s.phase === 'idle') return ht('hermes.vo.p.idle');
  if (s.muted) return ht('hermes.vo.p.muted');
  if (s.phase === 'speaking') return ht('hermes.vo.p.speaking');
  if (s.phase === 'thinking') return ht('hermes.vo.p.thinking');
  return s.hearing ? ht('hermes.vo.p.hearing') : ht('hermes.vo.p.listening');
}
