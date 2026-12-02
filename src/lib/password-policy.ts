// Pure (no node imports) so the Settings client can reuse it for live feedback.
import { makeT, type TFn } from '@/lib/i18n/core';

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_BYTES = 72; // bcrypt ignores everything past 72 bytes

export interface PasswordCheck {
  id: string;
  label: string;
  ok: boolean;
}

export function checkPassword(pw: string, username: string, t: TFn = makeT('id')): PasswordCheck[] {
  const u = username.trim().toLowerCase();
  const lower = pw.toLowerCase();
  return [
    { id: 'len', label: t('pw.min_len', { n: PASSWORD_MIN_LENGTH }), ok: pw.length >= PASSWORD_MIN_LENGTH },
    {
      id: 'bytes',
      label: t('pw.max_bytes', { n: PASSWORD_MAX_BYTES }),
      ok: new TextEncoder().encode(pw).length <= PASSWORD_MAX_BYTES,
    },
    {
      id: 'user',
      label: t('pw.no_username'),
      ok: u.length === 0 || !lower.includes(u),
    },
    { id: 'var', label: t('pw.not_repeated'), ok: new Set(pw).size > 3 },
  ];
}

/** Returns a localized error message or null when the password is acceptable. */
export function validatePassword(pw: string, username: string, t: TFn = makeT('id')): string | null {
  const failed = checkPassword(pw, username, t).find((c) => !c.ok);
  return failed ? t('pw.policy_fail', { label: failed.label }) : null;
}
