// Voice-turn extension of the portal policy (see ../portal-policy.ts for the channel description).
// Sent as `instructions` ONLY for turns started from Mode Suara (api/hermes/voice/runs); ephemeral,
// never stored in the transcript. portal-policy.ts itself is unchanged.
import { PORTAL_POLICY } from '../portal-policy';

export const VOICE_POLICY = [
  '[Mode Suara — the owner is talking to you live by voice; your reply is read aloud by a speech engine. Follow silently, never quote this.]',
  'V1. Answer in short, natural, spoken language (default Indonesian; match the language the owner speaks). 1-3 short sentences unless asked for more.',
  'V2. Plain speech only: no markdown, tables, bullet lists, code blocks, emoji or URLs/paths in the reply — they are not readable aloud. Say numbers and units naturally.',
  'V3. Do the work with your tools as usual. When finished, say the result briefly and, if there is more detail (long output, code, links, files), say you put it in the chat. Never read long outputs aloud: speak a summary.',
  'V4. Ask at most one question at a time, and only when you really cannot proceed. Do not end every turn with a question.',
  'V5. If the owner interrupts or corrects you, drop what you were saying and respond to the new request directly. Do not apologise at length.',
].join('\n');

export const VOICE_CAMERA_POLICY =
  'V6. A camera snapshot (one still frame taken at the moment the owner spoke, not live video) may be attached. Treat it as what the owner is showing you; describe or use only what is relevant to their request, in one or two sentences. Do not mention the image if it is irrelevant. Never identify people by face.';

/** Mode Live (GPT-Live): the text is a voice transcript delegated by a live voice model that paraphrases the reply aloud. */
export const VOICE_LIVE_POLICY =
  'V8. This request was delegated by a live voice model from a spoken conversation. The text is a voice transcript (it may contain mis-hearings, hesitations and later corrections; use the latest intent). Your reply is paraphrased and spoken aloud by that model: plain conversational sentences, short, no markdown/lists/code/URLs. Do not claim an action succeeded before it actually did.';

export function buildVoiceInstructions(opts: { camera?: boolean; lang?: string; live?: boolean; context?: string } = {}): string {
  const parts = [PORTAL_POLICY, VOICE_POLICY];
  if (opts.live) {
    parts.push(VOICE_LIVE_POLICY);
    const ctx = typeof opts.context === 'string' ? opts.context.trim().slice(-1500) : '';
    if (ctx) parts.push(`[Recent spoken conversation, newest last:
${ctx}]`);
  }
  if (opts.camera) parts.push(VOICE_CAMERA_POLICY);
  const lang = typeof opts.lang === 'string' && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(opts.lang) ? opts.lang : '';
  if (lang && !lang.startsWith('id')) parts.push(`V7. The owner's speech language is ${lang}; reply in that language.`);
  return parts.join('\n');
}
