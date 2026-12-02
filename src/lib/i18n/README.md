# UI i18n

Two languages: Indonesian (`id`, default via `HOME_DEFAULT_LOCALE` in `.env.local`) and English (`en`).
The visitor's choice is the `portal.lang` cookie, set by `LanguageSwitcher` (ID | EN, shell header and login page).

## Using messages
- Server components: `const t = await getT();` (`@/lib/i18n/server`), or `getLocale()`.
- Client components: `const t = useT();` (`@/lib/i18n/client`); `useLocale()` / `useIntlTag()` for formatting.
- API routes: `const t = reqT(req);` (`@/lib/i18n/core`), reads the cookie, falls back to the default locale.
- `t('ns.key', { n: 3 })` replaces `{n}` placeholders.

## Adding keys
1. Add `'ns.key': 'English text',` to `en.ts` (keys are typed from it).
2. Add the same key with the Indonesian text to `id.ts` (same `{placeholders}`).
3. Use `t('ns.key')`. One `'key': 'value',` per line, single quotes (the check script parses them with a regex).
4. Run `node scripts/check-i18n.js` (also `npm run check:i18n`): fails on missing/duplicate/empty keys,
   placeholder mismatches and `t('...')` calls with unknown keys.

Not translated on purpose: audit `detail` text written to the database, log lines, code identifiers.
Guide pages: edit `docs/id/GUIDE.id.md` (id) and `docs/en/GUIDE.md` (en), then `node scripts/gen-docs.js`.
