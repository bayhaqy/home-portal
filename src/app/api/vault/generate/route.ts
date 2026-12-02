import { NextRequest, NextResponse } from 'next/server';
import { generatePassword, parseGenOptions } from '@/lib/bitwarden';
import { NO_STORE, bwErrorResponse, readJson, vaultAudit, vaultGuard } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/vault/generate {passphrase,length,upper,lower,number,special,words,separator,capitalize,includeNumber} */
export async function POST(req: NextRequest) {
  const g = vaultGuard(req, { mutating: true });
  if (g.res) return g.res;
  const o = parseGenOptions(await readJson(req));
  try {
    const value = await generatePassword(o);
    // Never log the generated value.
    vaultAudit(req, g.user, 'vault.generate', o.passphrase ? `passphrase words=${o.words}` : `password length=${o.length}`);
    return NextResponse.json({ value }, { headers: NO_STORE });
  } catch (e) {
    return bwErrorResponse(e, req);
  }
}
