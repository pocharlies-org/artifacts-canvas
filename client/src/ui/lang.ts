import { LANGS, LANG_NAMES, LANG_STORAGE_KEY, browserStorage, getLang, isLang, onLangChange, saveLang, setLang, type Lang } from '../i18n';
import { h, msg } from './dom';

/**
 * The language selector of the top bar: a pill with the language's code ("🌐 EN") over a native
 * <select> that covers it, so a tap opens the phone's own picker and a keyboard or a screen reader
 * gets a labelled select. Each language is listed by its own name (English, Español, Русский). A
 * choice switches the page at once (no reload), is saved for the next visits and reaches the
 * user's other tabs (syncLangAcrossTabs). Order of precedence: i18n resolveLang.
 */
export function langSelect(): HTMLElement {
  const code = h('span', { class: 'lang-code', 'aria-hidden': 'true' });
  const select = h('select', { class: 'lang-native', 'data-testid': 'lang-select', 'aria-label': msg('app.lang'), title: msg('app.lang') });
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
  return h('span', { class: 'pill lang-pill', 'data-testid': 'lang' }, h('span', { class: 'lang-globe', 'aria-hidden': 'true' }, '🌐'), code, select);
}

/** The user picked `l`: switch, and keep it for the next visits (and the other tabs). */
export function chooseLang(l: Lang, storage: Storage | null = browserStorage()) {
  saveLang(storage, l);
  followLang(l);
}

/**
 * Switch this page to `l`. A `?lang=` in the URL would win over the saved choice on a reload (and
 * goes on in the links the canvas opens: artifact/links.ts), so it is changed to say `l` too; a URL
 * without one gets none.
 */
export function followLang(l: Lang) {
  setLang(l);
  try {
    const url = new URL(location.href);
    if (url.searchParams.has('lang') && url.searchParams.get('lang') !== l) {
      url.searchParams.set('lang', l);
      history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    }
  } catch {
    /* a document that may not rewrite its URL keeps it; the language still changed */
  }
}

/** A choice made in another tab of this browser applies here too (the storage event fires in the other tabs only). */
export function syncLangAcrossTabs() {
  window.addEventListener('storage', (e) => {
    if (e.key === LANG_STORAGE_KEY && isLang(e.newValue) && e.newValue !== getLang()) followLang(e.newValue);
  });
}
