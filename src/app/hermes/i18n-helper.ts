// Translator for non-component helpers in the Hermes area (plain .ts modules, callbacks, classes).
// HermesClient calls setHelperLocale() on every render, so this always follows the visitor's language.
import { translate, type Locale, type MessageKey, type Vars } from '@/lib/i18n/core';

let current: Locale = 'id';

export function setHelperLocale(l: Locale): void {
  current = l;
}

export function ht(key: MessageKey, vars?: Vars): string {
  return translate(current, key, vars);
}
