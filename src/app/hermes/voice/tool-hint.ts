// Short Indonesian activity hint for a tool call, so silence while the agent works is not confusing.
// Pure, no imports. Deliberately independent of run-describe.ts (own wording, short enough to speak).

const RULES: [RegExp, string][] = [
  [/browser|cdp|vault|web|navigate|screenshot/i, 'membuka browser'],
  [/search|cari|google|bing/i, 'mencari di internet'],
  [/terminal|shell|bash|powershell|exec|command|process/i, 'menjalankan perintah'],
  [/read|file|cat|glob|grep|ls\b/i, 'membaca file'],
  [/write|edit|patch|apply/i, 'menulis file'],
  [/computer|desktop|screen|mouse|click|keyboard/i, 'mengendalikan layar PC'],
  [/vision|image|camera|photo/i, 'melihat gambar'],
  [/memory|recall/i, 'mengingat sesuatu'],
  [/todo|plan/i, 'menyusun rencana'],
  [/delegate|subagent|agent/i, 'meminta bantuan agen lain'],
  [/code|python|node|script/i, 'menjalankan kode'],
];

export function toolHint(tool: string | undefined): string {
  const t = (tool || '').trim();
  if (!t) return 'bekerja';
  for (const [re, label] of RULES) if (re.test(t)) return label;
  return 'bekerja dengan alat ' + t.replace(/[_-]+/g, ' ').slice(0, 24);
}

/** Spoken filler after a long silence. `n` counts how many were already spoken in this turn. */
export function fillerPhrase(hint: string, n: number): string {
  if (n === 0) return hint && hint !== 'bekerja' ? `Sebentar ya, saya sedang ${hint}.` : 'Sebentar ya, saya kerjakan dulu.';
  if (n === 1) return 'Masih saya kerjakan, sebentar lagi.';
  return 'Hampir selesai.';
}
