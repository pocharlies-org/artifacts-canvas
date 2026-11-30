import { en, type Catalog, type MessageKey } from './en';
import { es } from './es';
import { ru } from './ru';

/** The UI languages, in the order the selector lists them. English is the default. */
export const LANGS = ['en', 'es', 'ru'] as const;
export type Lang = (typeof LANGS)[number];
export type { MessageKey };

export const DEFAULT_LANG: Lang = 'en';

/** Each language by its own name: the selector shows these, never translated. */
export const LANG_NAMES: Record<Lang, string> = { en: 'English', es: 'Español', ru: 'Русский' };

/** The user's choice of the selector, in localStorage (ui/lang.ts). */
export const LANG_STORAGE_KEY = 'canvas.lang';

const CATALOGS: Record<Lang, Catalog> = { en, es, ru };

let current: Lang = DEFAULT_LANG;
const listeners = new Set<(l: Lang) => void>();

export function isLang(v: unknown): v is Lang {
  return typeof v === 'string' && (LANGS as readonly string[]).includes(v);
}

/** "es-ES", "RU", "en_GB" -> the supported language of that tag, or null. */
export function langOf(tag: string | null | undefined): Lang | null {
  if (typeof tag !== 'string') return null;
  const base = tag.trim().toLowerCase().split(/[-_]/)[0];
  return isLang(base) ? base : null;
}

/**
 * The UI language, first that applies:
 *   1. `explicit`: `?lang=en|es|ru` in the URL;
 *   2. `saved`: the user's choice of the selector (localStorage `canvas.lang`);
 *   3. the first of `navLangs` (navigator.languages, in the user's order) that is supported;
 *   4. English.
 * Unsupported or malformed values are skipped, never an error.
 */
export function resolveLang(saved: string | null | undefined, navLangs: readonly string[] | null | undefined, explicit?: string | null): Lang {
  const fromUrl = langOf(explicit);
  if (fromUrl) return fromUrl;
  const chosen = langOf(saved);
  if (chosen) return chosen;
  for (const tag of navLangs ?? []) {
    const l = langOf(tag);
    if (l) return l;
  }
  return DEFAULT_LANG;
}

/** Switch the UI language: the <html lang>, then every listener (the chrome writes its texts again). */
export function setLang(l: Lang) {
  const next = isLang(l) ? l : DEFAULT_LANG;
  const changed = next !== current;
  current = next;
  if (typeof document !== 'undefined') document.documentElement.lang = current;
  if (changed) for (const fn of [...listeners]) fn(current);
}

export function getLang(): Lang {
  return current;
}

/** Call `fn` after every change of language; returns the unsubscribe. */
export function onLangChange(fn: (l: Lang) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The text of `key` in the current language, else English, else the key itself. */
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  let s: string = CATALOGS[current][key] ?? en[key] ?? key;
  if (params) for (const [k, v] of Object.entries(params)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

/** `n` in the current language's number format ("1.50" / "1,50"), with exactly `digits` decimals. */
export function formatNumber(n: number, digits = 0): string {
  return new Intl.NumberFormat(current, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
}

/** `bytes` in MB (MiB) in the current language: "1.00 MB" / "1,00 MB" / "1,00 МБ" (the unit from the catalog, unit.mb). */
export function formatMB(bytes: number, digits = 0): string {
  return t('unit.mb', { n: formatNumber(bytes / 1024 / 1024, digits) });
}

/** Has key? (for optional keys such as a.geo.<kind>) */
export function has(key: string): key is MessageKey {
  return key in en;
}

// ------------------------------------------------------------------ the browser's side, never throwing

/**
 * localStorage, or null where it is not there. In a sandbox without `allow-same-origin` (the
 * artifact gate's) even reading `window.localStorage` throws.
 */
export function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** navigator.languages (or navigator.language), or none. */
export function browserLanguages(): readonly string[] {
  try {
    if (typeof navigator === 'undefined') return [];
    if (navigator.languages?.length) return navigator.languages;
    return navigator.language ? [navigator.language] : [];
  } catch {
    return [];
  }
}

/** The saved choice of the selector, or null (none, not supported, or no storage). */
export function readSavedLang(storage: Storage | null): Lang | null {
  try {
    const v = storage?.getItem(LANG_STORAGE_KEY);
    return isLang(v) ? v : null;
  } catch {
    return null;
  }
}

/** Keep the choice for the next visits; without storage it lasts this page only. */
export function saveLang(storage: Storage | null, l: Lang) {
  try {
    storage?.setItem(LANG_STORAGE_KEY, l);
  } catch {
    /* no storage (sandbox, private mode, full): this page keeps the language until it closes */
  }
}

export const catalogs = CATALOGS;
