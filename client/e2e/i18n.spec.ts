import { expect, test, type Page } from '@playwright/test';
import { newRoom, open, ready } from './helpers';

/**
 * The UI language (client/src/i18n resolveLang): `?lang=` > the saved choice of the selector
 * (localStorage `canvas.lang`) > the browser's languages > English. The selector switches the page
 * live, saves the choice and reaches the other tabs.
 */

const lang = (p: Page) => p.evaluate(() => document.documentElement.lang);
const saved = (p: Page) => p.evaluate(() => localStorage.getItem('canvas.lang'));

/** A few texts of the chrome, in one language. */
async function expectChrome(p: Page, l: 'en' | 'es' | 'ru') {
  const want = {
    en: { live: 'Live', present: '▶ Present', undo: 'Undo (⌘Z)', select: 'Language', title: /· canvas$/ },
    es: { live: 'En directo', present: '▶ Presentar', undo: 'Deshacer (⌘Z)', select: 'Idioma', title: /· canvas$/ },
    ru: { live: 'Онлайн', present: '▶ Показ', undo: 'Отменить (⌘Z)', select: 'Язык', title: /· холст$/ },
  }[l];
  await expect.poll(() => lang(p)).toBe(l);
  await expect(p.getByTestId('lang-select')).toHaveValue(l);
  await expect(p.getByTestId('lang-select')).toHaveAttribute('aria-label', want.select);
  await expect(p.getByTestId('live')).toHaveText(want.live);
  await expect(p.getByTestId('present')).toHaveText(want.present);
  await expect(p.getByTestId('undo')).toHaveAttribute('aria-label', want.undo);
  await expect(p).toHaveTitle(want.title);
}

test('English by default: no saved choice, an English browser', async ({ browser }) => {
  const A = await open(browser, 'Ana', newRoom('i18n-default'));
  await expectChrome(A.page, 'en');
  expect(await saved(A.page)).toBeNull();
  // the selector lists each language by its own name
  await expect(A.page.getByTestId('lang-select').locator('option')).toHaveText(['English', 'Español', 'Русский']);
  await A.close();
});

for (const [locale, l] of [['es-ES', 'es'], ['ru-RU', 'ru'], ['fr-FR', 'en']] as const) {
  test(`a browser in ${locale} opens in ${l}`, async ({ browser }) => {
    const A = await open(browser, 'Ana', newRoom(`i18n-${locale}`), { locale });
    expect(await A.page.evaluate(() => navigator.languages[0])).toBe(locale);
    await expectChrome(A.page, l);
    expect(await saved(A.page)).toBeNull();
    await A.close();
  });
}

test('the selector switches to Russian at once (no reload), saves it, and the choice survives a reload', async ({ browser }) => {
  const A = await open(browser, 'Ana', newRoom('i18n-switch'));
  const p = A.page;
  await expectChrome(p, 'en');
  // something drawn, so the history and the people panel have text to switch too
  await p.evaluate(() => (window as any).__canvas.editor.doc.create({ type: 'geo', geo: 'rectangle', x: 100, y: 100, w: 80, h: 60 }));
  await expect(p.getByTestId('history-entry').first()).toContainText('added a rectangle');
  await p.evaluate(() => ((window as any).__sameDocument = true));
  await p.getByTestId('lang-select').selectOption('ru');
  await expectChrome(p, 'ru');
  expect(await p.evaluate(() => (window as any).__sameDocument)).toBe(true);
  await expect(p.getByTestId('history-entry').first()).toContainText('добавил(а) прямоугольник');
  await expect(p.getByTestId('people-panel').locator('h4').first()).toHaveText('Сейчас здесь');
  await expect(p.getByTestId('tool-draw')).toHaveAttribute('data-tip', 'Карандаш (D)');
  await expect(p.getByTestId('annotations-toggle')).toHaveAttribute('aria-label', 'Пометки: видны');
  expect(await saved(p)).toBe('ru');
  // the share link carries no language (artifact/links.ts keeps only a ?lang= already in the URL)
  expect(await p.evaluate(() => (window as any).__canvas.editor.cfg.shareUrl)).not.toContain('lang');
  await p.reload();
  await ready(p);
  await expectChrome(p, 'ru');
  // and back to English
  await p.getByTestId('lang-select').selectOption('en');
  await expectChrome(p, 'en');
  await expect(p.getByTestId('history-entry').first()).toContainText('added a rectangle');
  expect(await saved(p)).toBe('en');
  await A.close();
});

test('?lang=ru wins over a saved English choice; a saved choice wins over the browser', async ({ browser }) => {
  const room = newRoom('i18n-order');
  const savedEn = "try { localStorage.setItem('canvas.lang', 'en') } catch {}";
  const A = await open(browser, 'Ana', room, { locale: 'es-ES', initScript: savedEn, lang: 'ru' });
  await expectChrome(A.page, 'ru');
  expect(await saved(A.page)).toBe('en');
  await A.close();
  const B = await open(browser, 'Bea', room, { locale: 'es-ES', initScript: savedEn });
  await expectChrome(B.page, 'en');
  await B.close();
});

test('a choice in the selector with ?lang= in the URL rewrites it, so a reload keeps the new language', async ({ browser }) => {
  const A = await open(browser, 'Ana', newRoom('i18n-url'), { lang: 'es' });
  const p = A.page;
  await expectChrome(p, 'es');
  await p.getByTestId('lang-select').selectOption('ru');
  await expectChrome(p, 'ru');
  expect(new URL(p.url()).searchParams.get('lang')).toBe('ru');
  await p.reload();
  await ready(p);
  await expectChrome(p, 'ru');
  await A.close();
});

test('the other tabs of the browser follow a choice', async ({ browser }) => {
  const A = await open(browser, 'Ana', newRoom('i18n-tabs'));
  const other = await A.page.context().newPage();
  await other.goto(A.page.url());
  await ready(other);
  await expectChrome(other, 'en');
  await A.page.getByTestId('lang-select').selectOption('es');
  await expectChrome(A.page, 'es');
  await expectChrome(other, 'es');
  await A.close();
});

test('on a phone the selector is on screen and works', async ({ browser }) => {
  const A = await open(browser, 'Ana', newRoom('i18n-phone'), { viewport: { width: 360, height: 780 }, mobile: true });
  const p = A.page;
  const sel = p.getByTestId('lang-select');
  await expect(sel).toBeVisible();
  const box = (await sel.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  expect(box.height).toBeGreaterThanOrEqual(18);
  // the select itself is what a tap lands on
  expect(await p.evaluate(([x, y]) => document.elementFromPoint(x, y)?.getAttribute('data-testid'), [box.x + box.width / 2, box.y + box.height / 2])).toBe('lang-select');
  await sel.selectOption('ru');
  await expectChrome(p, 'ru');
  // the title still has room next to the controls
  expect((await p.getByTestId('title').boundingBox())!.width).toBeGreaterThan(60);
  await A.close();
});

test('without storage (a sandbox where localStorage throws) the page opens and the selector still switches', async ({ browser }) => {
  const noStorage = "Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('denied', 'SecurityError'); } });";
  const errors: string[] = [];
  const A = await open(browser, 'Ana', newRoom('i18n-nostorage'), { locale: 'ru-RU', initScript: noStorage });
  A.page.on('pageerror', (e) => errors.push(e.message));
  expect(await A.page.evaluate(() => { try { return typeof localStorage; } catch { return 'throws'; } })).toBe('throws');
  await expectChrome(A.page, 'ru');
  await A.page.getByTestId('lang-select').selectOption('es');
  await expectChrome(A.page, 'es');
  expect(errors).toEqual([]);
  await A.close();
});
