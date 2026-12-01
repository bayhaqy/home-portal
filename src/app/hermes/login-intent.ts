// Login-intent detection + the [[NEED_CREDENTIAL …]] marker (pure helpers, no secrets).
// Shared by the chat page (client) and GET /api/hermes/credentials/check (server).
import { originOf } from './credentials';

/** Common brands -> the origin their login page lives on. */
export const BRAND_ORIGINS: Record<string, string> = {
  canva: 'https://www.canva.com',
  github: 'https://github.com',
  gitlab: 'https://gitlab.com',
  bitbucket: 'https://bitbucket.org',
  google: 'https://accounts.google.com',
  gmail: 'https://accounts.google.com',
  youtube: 'https://accounts.google.com',
  gdrive: 'https://accounts.google.com',
  facebook: 'https://www.facebook.com',
  fb: 'https://www.facebook.com',
  instagram: 'https://www.instagram.com',
  ig: 'https://www.instagram.com',
  threads: 'https://www.threads.net',
  twitter: 'https://x.com',
  linkedin: 'https://www.linkedin.com',
  tiktok: 'https://www.tiktok.com',
  pinterest: 'https://www.pinterest.com',
  reddit: 'https://www.reddit.com',
  discord: 'https://discord.com',
  slack: 'https://slack.com',
  zoom: 'https://zoom.us',
  microsoft: 'https://login.microsoftonline.com',
  office: 'https://login.microsoftonline.com',
  office365: 'https://login.microsoftonline.com',
  outlook: 'https://login.live.com',
  hotmail: 'https://login.live.com',
  azure: 'https://portal.azure.com',
  aws: 'https://signin.aws.amazon.com',
  amazon: 'https://www.amazon.com',
  notion: 'https://www.notion.so',
  figma: 'https://www.figma.com',
  trello: 'https://trello.com',
  jira: 'https://id.atlassian.com',
  atlassian: 'https://id.atlassian.com',
  confluence: 'https://id.atlassian.com',
  dropbox: 'https://www.dropbox.com',
  netflix: 'https://www.netflix.com',
  spotify: 'https://accounts.spotify.com',
  chatgpt: 'https://chatgpt.com',
  openai: 'https://platform.openai.com',
  huggingface: 'https://huggingface.co',
  kaggle: 'https://www.kaggle.com',
  medium: 'https://medium.com',
  paypal: 'https://www.paypal.com',
  stripe: 'https://dashboard.stripe.com',
  cloudflare: 'https://dash.cloudflare.com',
  vercel: 'https://vercel.com',
  netlify: 'https://app.netlify.com',
  supabase: 'https://supabase.com',
  firebase: 'https://console.firebase.google.com',
  shopee: 'https://shopee.co.id',
  tokopedia: 'https://www.tokopedia.com',
  lazada: 'https://www.lazada.co.id',
  bukalapak: 'https://www.bukalapak.com',
  blibli: 'https://www.blibli.com',
  traveloka: 'https://www.traveloka.com',
  tiket: 'https://www.tiket.com',
  gojek: 'https://www.gojek.com',
  grab: 'https://www.grab.com',
  tokocrypto: 'https://www.tokocrypto.com',
  binance: 'https://accounts.binance.com',
  indodax: 'https://indodax.com',
  bitwarden: 'https://vault.bitwarden.com',
  wordpress: 'https://wordpress.com',
  mailchimp: 'https://login.mailchimp.com',
  hubspot: 'https://app.hubspot.com',
  udemy: 'https://www.udemy.com',
  coursera: 'https://www.coursera.org',
  steam: 'https://store.steampowered.com',
};

const URL_RE = /https?:\/\/[^\s"'<>()\]]+/i;
const DOMAIN_RE =
  /\b((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|io|ai|dev|app|id|co|me|xyz|tech|cloud|info|biz|edu|gov|my|sg|uk|us|so|gg|tv|cc|ly|site|online|store|page|link))\b/i;
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/g;

/** login / sign in / masuk (ke|akun|…) / akses akun … */
const INTENT_RE =
  /\b(?:log[\s-]?in\w*|sign[\s-]?in|signin|sign[\s-]?on|masuk(?=\s+(?:ke|kedalam|akun|di|lewat|pakai|dengan|sebagai)\b)|akses\s+akun|buka\s+akun|autentikasi|authenticate)\b/i;

const HINT_RE =
  /\b(?:log[\s-]?in\w*|sign[\s-]?in|signin|masuk|akses|buka)\s+(?:(?:ke|ke dalam|kedalam|to|into|di|on|at|pada)\s+)?(?:(?:akun|account|situs|website|web|aplikasi|app|portal|dashboard)\s+)?(?:(?:saya|aku|ku|my|the)\s+)?([a-z0-9][a-z0-9-]{1,30})\b/i;

const STOP = new Set(
  'saya aku ku my the dulu lagi sekarang dong ya yuk akun account situs website web aplikasi app portal dashboard dengan pakai untuk dan lalu terus kemudian ke di to into on at dalam sebagai sini situ itu ini halaman page form email password kata sandi otomatis biasa please tolong coba'.split(
    ' ',
  ),
);

/** eTLD+1-ish: last two labels, or three for co.id / ac.id / com.sg style suffixes. */
export function registrableDomain(host: string): string {
  const h = host.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  const parts = h.split('.');
  if (parts.length <= 2) return h;
  const last2 = parts.slice(-2).join('.');
  if (/^(co|com|net|org|ac|go|or|web|my|sch|gov|edu|biz|mil)\.[a-z]{2}$/.test(last2)) return parts.slice(-3).join('.');
  return last2;
}

export function hostOf(origin: string | null | undefined): string {
  if (!origin) return '';
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** Same site for credential purposes (same registrable domain). */
export function sameSite(a: string, b: string): boolean {
  if (!a || !b) return false;
  return registrableDomain(a) === registrableDomain(b);
}

/** A site hint (word) matches a host / item name. */
export function hintMatches(hint: string, host: string, label = ''): boolean {
  const w = hint.toLowerCase();
  if (!w) return false;
  const reg = registrableDomain(host);
  const first = reg.split('.')[0] ?? '';
  return first === w || host.toLowerCase().includes(w) || label.toLowerCase().includes(w);
}

export interface LoginIntent {
  /** https origin when known (URL, domain or a known brand) */
  origin: string | null;
  /** host (when origin is known) or the raw site word */
  hint: string;
  /** stable key for "don't ask again" */
  key: string;
}

export function brandOrigin(word: string): string | null {
  const w = word.toLowerCase().replace(/[^a-z0-9]/g, '');
  return BRAND_ORIGINS[w] ?? null;
}

export function intentFromSite(site: string): LoginIntent | null {
  const s = site.trim();
  if (!s) return null;
  const o = s.includes('.') ? originOf(s) : null;
  if (o) return { origin: o, hint: hostOf(o), key: registrableDomain(hostOf(o)) };
  const b = brandOrigin(s);
  if (b) return { origin: b, hint: hostOf(b), key: registrableDomain(hostOf(b)) };
  const w = s.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40);
  return w.length >= 2 ? { origin: null, hint: w, key: w } : null;
}

/** "tolong login ke canva", "sign in to github.com", "masuk akun shopee saya" -> site. */
export function detectLoginIntent(text: string): LoginIntent | null {
  if (!text || text.length > 4000) return null;
  const t = text.replace(EMAIL_RE, ' ');
  const m = INTENT_RE.exec(t);
  if (!m) return null;
  // 1) explicit URL / domain anywhere in the message
  const u = URL_RE.exec(t);
  const uo = u ? originOf(u[0]) : null;
  if (uo) return intentFromSite(uo);
  const d = DOMAIN_RE.exec(t);
  const dorigin = d ? originOf(d[1]) : null;
  if (dorigin) return intentFromSite(dorigin);
  // 2) a known brand — prefer the first one after the intent keyword
  const words = (s: string) => s.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const after = words(t.slice(m.index));
  const before = words(t.slice(0, m.index));
  for (const w of [...after, ...before.reverse()]) {
    if (BRAND_ORIGINS[w]) return intentFromSite(w);
  }
  if (/hugging\s*face/i.test(t)) return intentFromSite('huggingface');
  // 3) the word right after "login ke …" as a site hint
  const h = HINT_RE.exec(t);
  const word = h?.[1]?.toLowerCase();
  if (word && !STOP.has(word) && !/^\d+$/.test(word)) return intentFromSite(word);
  return null;
}

// ---------------------------------------------------------------- marker

export interface NeedMarker {
  origin: string | null;
  name: string;
  raw: string;
}

const MARKER_RE = /\[\[\s*NEED_CREDENTIAL\b([^\]]*)\]\]/g;
const MARKER_HEAD = '[[NEED_CREDENTIAL';

export function parseNeedMarkers(text: string): NeedMarker[] {
  const out: NeedMarker[] = [];
  if (!text || !text.includes('NEED_CREDENTIAL')) return out;
  for (const m of text.matchAll(MARKER_RE)) {
    const attrs = m[1] ?? '';
    const o = /origin\s*=\s*["']?([^\s"'\]]+)/i.exec(attrs)?.[1] ?? '';
    const nameM = /name\s*=\s*(?:"([^"]*)"|'([^']*)'|(.+?))\s*(?=\b[a-z_]+\s*=|$)/i.exec(attrs);
    const name = (nameM?.[1] ?? nameM?.[2] ?? nameM?.[3] ?? '').trim().slice(0, 80);
    const origin = originOf(o.replace(/<|>/g, ''));
    out.push({ origin, name, raw: m[0] });
  }
  return out;
}

/** Remove markers from display text; while streaming also hide a partially received marker. */
export function stripNeedMarkers(text: string, streaming = false): string {
  if (!text) return text;
  let s = text.includes('NEED_CREDENTIAL') ? text.replace(MARKER_RE, '').replace(/\n{3,}/g, '\n\n').trim() : text;
  if (streaming) {
    const i = s.lastIndexOf('[[');
    if (i >= 0 && !s.includes(']]', i)) {
      const tail = s.slice(i).replace(/\s+/g, '');
      if (MARKER_HEAD.startsWith(tail.slice(0, MARKER_HEAD.length)) || tail.startsWith(MARKER_HEAD)) s = s.slice(0, i);
    }
  }
  return s;
}
