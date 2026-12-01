// Tiny user-agent summariser: "Chrome 131 · Windows". No dependencies.
export function describeUserAgent(ua: string | null | undefined, unknown = 'Unknown device'): string {
  if (!ua) return unknown;
  let browser = 'Browser';
  let m: RegExpMatchArray | null;
  if ((m = ua.match(/(Edg|EdgA|EdgiOS)\/(\d+)/))) browser = `Edge ${m[2]}`;
  else if ((m = ua.match(/OPR\/(\d+)/))) browser = `Opera ${m[1]}`;
  else if ((m = ua.match(/(?:Firefox|FxiOS)\/(\d+)/))) browser = `Firefox ${m[1]}`;
  else if ((m = ua.match(/(?:Chrome|CriOS)\/(\d+)/))) browser = `Chrome ${m[1]}`;
  else if ((m = ua.match(/Version\/(\d+).*Safari/))) browser = `Safari ${m[1]}`;
  else if (/curl\//i.test(ua)) browser = 'curl';

  let os = '';
  if (/Windows NT 10/.test(ua)) os = 'Windows';
  else if (/Windows/.test(ua)) os = 'Windows';
  else if (/Android/.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/.test(ua)) os = 'iOS';
  else if (/Mac OS X|Macintosh/.test(ua)) os = 'macOS';
  else if (/CrOS/.test(ua)) os = 'ChromeOS';
  else if (/Linux/.test(ua)) os = 'Linux';
  return os ? `${browser} · ${os}` : browser;
}

export function isMobileUserAgent(ua: string | null | undefined): boolean {
  return !!ua && /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
}
