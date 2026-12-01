// "Credential needed" detection for the Hermes chat.
//
// Sources (see hermes-agent tools/browser_vault_tool.py):
//  - browser_vault action=list  -> {"success":true,"items":[], "hint":"No saved loginsâ€¦"}
//                                  or items that do not cover the site being visited
//  - action=save_login          -> error_type "prompt_unavailable" (API sessions cannot show
//                                  Hermes' own masked prompt) â€” "â€¦Passwords & Logins for <origin>."
//  - action=fill                -> "No vault item with handle â€¦", "has no bound origin",
//                                  "current page origin (X) does not matchâ€¦", error_type origin_mismatch
//  - assistant text that asks the user for a password / credentials
// Only metadata (site/origin) is ever extracted; nothing here touches secrets.
import { asObj, tryJson, type Item, type ToolItem } from './lib';
import { parseNeedMarkers } from './login-intent';

export interface CredNeed {
  origin: string | null;
  reason: string;
  /** suggested item name (from the NEED_CREDENTIAL marker) */
  name?: string;
  /** came from Hermes' explicit [[NEED_CREDENTIAL …]] marker */
  marker?: boolean;
}

const URL_RE = /https?:\/\/[^\s"'<>()\]]+/i;
const DOMAIN_RE = /\b((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|io|ai|dev|app|id|co|me|xyz|tech|cloud|info|biz|edu|gov|my|sg|uk|us))\b/i;

export function originOf(u: string | null | undefined): string | null {
  if (!u) return null;
  const s = u.trim().replace(/[.,;:!?)\]]+$/, '');
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname.includes('.') && url.hostname !== 'localhost') return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function hostOfOrigin(o: string | null): string {
  if (!o) return '';
  try {
    return new URL(o).host;
  } catch {
    return o;
  }
}

function firstOrigin(text: string): string | null {
  const m = URL_RE.exec(text);
  if (m) {
    const o = originOf(m[0]);
    if (o) return o;
  }
  const d = DOMAIN_RE.exec(text);
  return d ? originOf(d[1]) : null;
}

/** URL the browser was last pointed at in the current turn (from tool args/results), if any. */
export function lastBrowserUrl(items: Item[], uptoIndex: number): string | null {
  for (let i = Math.min(uptoIndex, items.length - 1); i >= 0; i--) {
    const it = items[i];
    if (!it) continue;
    if (it.kind === 'user') break;
    if (it.kind !== 'tool' || !it.name.startsWith('browser') || it.name === 'browser_vault') continue;
    const a = asObj(tryJson(it.args));
    const cand = [a?.url, a?.href, asObj(tryJson(it.result))?.url, asObj(tryJson(it.result))?.current_url];
    for (const c of cand) if (typeof c === 'string' && originOf(c)) return c;
    const m = URL_RE.exec(`${it.args} ${it.result ?? ''}`.slice(0, 20_000));
    if (m && originOf(m[0])) return m[0];
  }
  return null;
}

export function credNeedFromTool(item: ToolItem, ctxUrl: string | null): CredNeed | null {
  if (item.name !== 'browser_vault' || !item.result) return null;
  const args = asObj(tryJson(item.args));
  const action = typeof args?.action === 'string' ? args.action : '';
  const res = asObj(tryJson(item.result));
  const text = item.result.slice(0, 4000);
  const err = typeof res?.error === 'string' ? res.error : '';
  const errType = typeof res?.error_type === 'string' ? res.error_type : '';
  const ctxOrigin = originOf(ctxUrl);

  if (action === 'list' && res && res.success === true && Array.isArray(res.items)) {
    const items = res.items as unknown[];
    if (items.length === 0) return { origin: ctxOrigin, reason: 'Vault Hermes belum berisi login tersimpan.' };
    if (ctxOrigin) {
      const host = hostOfOrigin(ctxOrigin).replace(/^www\./, '');
      const covered = items.some((x) => {
        const o = asObj(x);
        const origins = [o?.origin, ...(Array.isArray(o?.allowed_origins) ? (o.allowed_origins as unknown[]) : [])];
        return origins.some((v) => typeof v === 'string' && hostOfOrigin(originOf(v)).replace(/^www\./, '') === host);
      });
      if (!covered) return { origin: ctxOrigin, reason: `Belum ada login tersimpan untuk ${host}.` };
    }
    return null;
  }
  if (errType === 'prompt_unavailable' || /cannot ask the user for a login/i.test(text)) {
    return { origin: firstOrigin(err || text) ?? ctxOrigin, reason: 'Hermes perlu login untuk situs ini, tetapi tidak bisa menampilkan prompt sendiri lewat API.' };
  }
  if (/No vault item with handle/i.test(text)) {
    return { origin: ctxOrigin, reason: 'Item vault yang dicari Hermes tidak ditemukan.' };
  }
  if (errType === 'origin_mismatch' || /does not match the vault item's bound/i.test(text)) {
    const m = /current page origin \(([^)]+)\)/i.exec(text);
    return { origin: originOf(m?.[1]) ?? ctxOrigin, reason: 'Login tersimpan tidak cocok dengan situs yang sedang dibuka.' };
  }
  if (/has no bound origin/i.test(text)) {
    return { origin: ctxOrigin, reason: 'Item vault belum terikat ke situs mana pun.' };
  }
  return null;
}

// Request verb followed (within a few words) by the secret word, e.g. "tolong kirim password", "saya butuh kredensial".
const ASK_NEAR =
  /\b(?:masukkan|berikan|kasih|kirim(?:kan)?|bagikan|sebutkan|minta|tolong|mohon|silakan|provide|share|send|enter|give|supply|need|needs|butuh|membutuhkan|perlu|memerlukan)\b(?:\W+[\w'’-]+){0,4}?\W+(?:password|passcode|kata ?sandi|sandi|kredensial|credentials?|login details|detail login|data login)\b/i;
// Sentences reporting that login already worked are never a request.
const DONE_WORD = /\b(?:berhasil|sudah (?:masuk|login|terisi|tersimpan)|diisi otomatis|otomatis dari vault|logged in|signed in|successfully|success)\b/i;
const SECRET_WORD = /\b(password|passcode|kata ?sandi|sandi|kredensial|credentials?|login details|detail login|data login|username dan password|email dan password)\b/i;

/** Assistant text that asks the user to hand over credentials for a site. */
export function credNeedFromText(text: string): CredNeed | null {
  if (!text || text.length > 20_000) return null;
  // Explicit marker requested by the portal policy (api/hermes/portal-policy.ts).
  const mk = parseNeedMarkers(text)[0];
  if (mk) return { origin: mk.origin, name: mk.name || undefined, reason: 'Hermes membutuhkan login yang belum ada di vault.', marker: true };
  // Look sentence by sentence so "password" and the request verb are close together.
  const sentences = text.split(/[.?!ã€‚\n]+\s*/).slice(0, 80);
  for (const s of sentences) {
    if (!SECRET_WORD.test(s) || !ASK_NEAR.test(s) || DONE_WORD.test(s)) continue;
    // Ignore statements that a credential is already handled / should never be typed.
    if (/\b(jangan|never|tidak perlu|don't|do not|sudah tersimpan|already saved)\b/i.test(s)) continue;
    return { origin: firstOrigin(s) ?? firstOrigin(text), reason: 'Hermes meminta kredensial.' };
  }
  return null;
}
