import { LANGS, LANG_NAMES, LANG_STORAGE_KEY, browserStorage, getLang, isLang, langOf, onLangChange, readSavedLang, saveLang, setLang, type Lang } from '../i18n';
import { h, msg } from './dom';

/**
 * The language selector: a pill with the language's code ("🌐 EN") over a native <select> that
 * covers it, so a tap opens the phone's own picker and a keyboard or a screen reader gets a
 * labelled select. Each language is listed by its own name (English, Español, Русский). A choice
 * switches the page at once (no reload), is saved for the next visits and reaches the user's other
 * tabs (syncLangAcrossTabs). Order of precedence: i18n resolveLang.
 *
 * There are two, both always in the DOM and never shown together: the top bar's (canvas shown;
 * data-testid `lang` / `lang-select`) and the quiet bar's (canvas hidden, ui/visibility.ts; `bar`:
 * data-testid `lang-bar` / `lang-select-bar`), so a first visit, which opens hidden, can switch too.
 * The editor's shortcuts leave a focused <select> alone (editor.ts isTyping).
 */
export function langSelect(opts: { bar?: boolean } = {}): HTMLElement {
  const suffix = opts.bar ? '-bar' : '';
  const code = h('span', { class: 'lang-code', 'aria-hidden': 'true' });
  const select = h('select', { class: 'lang-native', 'data-testid': `lang-select${suffix}`, 'aria-label': msg('app.lang'), title: msg('app.lang') });
  for (const l of LANGS) select.append(h('option', { value: l, lang: l }, LANG_NAMES[l]));
  const sync = () => {
    const l = getLang();
    if (select.value !== l) select.value = l;
    code.textContent = l.toUpperCase();
  };
  select.addEventListener('change', () => {
    if (isLang(select.value)) chooseLang(select.value);
  });
  onLangChange(sync);
  sync();
  return h('span', { class: 'pill lang-pill', 'data-testid': `lang${suffix}` }, h('span', { class: 'lang-globe', 'aria-hidden': 'true' }, '🌐'), code, select);
}

/** The user picked `l`: switch, and keep it for the next visits (and the other tabs). */
export function chooseLang(l: Lang, storage: Storage | null = browserStorage()) {
  saveLang(storage, l);
  followLang(l);
}

/**
 * Switch this page to `l`. A valid `?lang=` in the URL would win over the saved choice on a reload
 * (and goes on in the links the canvas opens: artifact/links.ts), so it is changed to say `l` too.
 * An invalid one (`?lang=fr`, which resolveLang ignores) is removed instead: written as `l`, it would
 * pin this tab to a language the user never put in its URL. A URL without one gets none.
 */
export function followLang(l: Lang) {
  setLang(l);
  try {
    const url = new URL(location.href);
    const next = urlForLang(url.search, l);
    if (next !== null) {
      url.search = next;
      history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    }
  } catch {
    /* a document that may not rewrite its URL keeps it; the language still changed */
  }
}

/**
 * The query string a page switched to `l` gets, or null to leave the URL as it is: a valid
 * `?lang=` that says another language is set to `l`; an invalid one is deleted; none stays none.
 */
export function urlForLang(search: string, l: Lang): string | null {
  const q = new URLSearchParams(search);
  if (!q.has('lang')) return null;
  const v = q.get('lang');
  if (langOf(v)) {
    if (v === l) return null;
    q.set('lang', l);
  } else q.delete('lang');
  const s = q.toString();
  return s ? `?${s}` : '';
}

/**
 * The language a choice saved in another tab (a `storage` event) switches this page to, or null:
 * another key, not a language, already this page's, or a page whose URL names its own language
 * with a valid `?lang=` (it wins over the saved choice, resolveLang, so the other tab's choice
 * neither switches it nor rewrites its URL).
 */
export function langFromOtherTab(key: string | null, newValue: string | null, current: Lang, search: string): Lang | null {
  if (key !== LANG_STORAGE_KEY || !isLang(newValue) || newValue === current) return null;
  if (langOf(new URLSearchParams(search).get('lang'))) return null;
  return newValue;
}

/**
 * The language a page restored from the back/forward cache (`pageshow` with `persisted`) switches
 * to, or null: the saved choice, read again, since a frozen page misses the `storage` events of the
 * other tabs. Not on a fresh load (main.ts resolved it), not without a saved choice (the page keeps
 * the browser's or the deployment's language), and not when the URL has a valid `?lang=`.
 */
export function langOnRestore(persisted: boolean, saved: Lang | null, current: Lang, search: string): Lang | null {
  if (!persisted || !saved || saved === current) return null;
  if (langOf(new URLSearchParams(search).get('lang'))) return null;
  return saved;
}

/**
 * A choice made in another tab of this browser applies here too (the storage event fires in the
 * other tabs only), unless this page has its own `?lang=`; and so does one made while this page sat
 * in the back/forward cache, when it is shown again.
 */
export function syncLangAcrossTabs(storage: Storage | null = browserStorage()) {
  window.addEventListener('storage', (e) => {
    const l = langFromOtherTab(e.key, e.newValue, getLang(), location.search);
    if (l) followLang(l);
  });
  window.addEventListener('pageshow', (e) => {
    const l = langOnRestore(e.persisted, readSavedLang(storage), getLang(), location.search);
    if (l) followLang(l);
  });
}
