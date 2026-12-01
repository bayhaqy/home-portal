// Chat-side helpers for the Hermes Workspace (pure): hide machine markers and the automatic wake-up
// exchange when the agent had nothing to say.
import type { Item } from './lib';

const WORKSPACE_MARKER = /\[\[\s*(?:GOAL_ADD|GOAL_UPDATE|TASK_ADD|TASK_DONE|IDEA_ADD)\b[^\]]*\]\]/g;
const HEADS = ['[[GOAL_ADD', '[[GOAL_UPDATE', '[[TASK_ADD', '[[TASK_DONE', '[[IDEA_ADD', '[[NOTHING'];
export const WAKE_PREFIX = '⏰ [Workspace]';

/** Remove workspace markers (and while streaming, a half-received one) from display text. */
export function stripWorkspaceMarkers(text: string, streaming = false): string {
  if (!text || !text.includes('[[')) return text;
  let s = text.replace(WORKSPACE_MARKER, '').replace(/\n{3,}/g, '\n\n').trim();
  if (streaming) {
    const i = s.lastIndexOf('[[');
    if (i >= 0 && !s.includes(']]', i)) {
      const tail = s.slice(i).replace(/\s+/g, '');
      if (HEADS.some((h) => h.startsWith(tail) || tail.startsWith(h))) s = s.slice(0, i);
    }
  }
  return s;
}

const isNothing = (t: string) => stripWorkspaceMarkers(t).replace(/[`*_\s]/g, '') === '[[NOTHING]]';

/** Drop "⏰ [Workspace]" wake-ups whose answer is [[NOTHING]] (or is still streaming towards it). */
export function hideSilentWakes(items: Item[]): Item[] {
  if (!items.some((i) => i.kind === 'user' && i.text.startsWith(WAKE_PREFIX))) return items;
  const out: Item[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i] as Item;
    if (it.kind === 'user' && it.text.startsWith(WAKE_PREFIX)) {
      let end = items.length;
      for (let j = i + 1; j < items.length; j++) {
        if ((items[j] as Item).kind === 'user') {
          end = j;
          break;
        }
      }
      const answers = items.slice(i + 1, end).filter((b): b is Extract<Item, { kind: 'assistant' }> => b.kind === 'assistant');
      const last = answers[answers.length - 1];
      const t = last ? last.text.trim() : '';
      const silent = !!last && (isNothing(last.text) || (!!last.streaming && t.length > 0 && '[[NOTHING]]'.startsWith(t)));
      if (silent) {
        i = end - 1;
        continue;
      }
    }
    out.push(it);
  }
  return out;
}
