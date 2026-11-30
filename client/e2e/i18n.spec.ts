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

test('a tab opened with ?lang= keeps its language when another tab picks one, and its URL is not rewritten', async ({ browser }) => {
  const A = await open(browser, 'Ana', newRoom('i18n-tabs-explicit'));
  const explicit = await A.page.context().newPage();
  const url = new URL(A.page.url());
  url.searchParams.set('lang', 'es');
  await explicit.goto(url.toString());
  await ready(explicit);
  await expectChrome(explicit, 'es');
  const before = explicit.url();
  await A.page.getByTestId('lang-select').selectOption('ru');
  await expectChrome(A.page, 'ru');
  // the storage event has reached the other tab (it carries the new choice) and changed nothing there
  await expect.poll(() => saved(explicit)).toBe('ru');
  await explicit.waitForTimeout(300);
  await expectChrome(explicit, 'es');
  expect(explicit.url()).toBe(before);
  // its own selector still works, and rewrites its own ?lang=
  await explicit.getByTestId('lang-select').selectOption('en');
  await expectChrome(explicit, 'en');
  expect(new URL(explicit.url()).searchParams.get('lang')).toBe('en');
  await A.close();
});

test('a tab with an invalid ?lang= follows another tab\'s choice, and the parameter goes from its URL (not rewritten)', async ({ browser }) => {
  const A = await open(browser, 'Ana', newRoom('i18n-tabs-invalid'));
  const invalid = await A.page.context().newPage();
  const url = new URL(A.page.url());
  url.searchParams.set('lang', 'fr');
  await invalid.goto(url.toString());
  await ready(invalid);
  // resolveLang skips "fr": the browser's English
  await expectChrome(invalid, 'en');
  await A.page.getByTestId('lang-select').selectOption('ru');
  await expectChrome(invalid, 'ru');
  const after = new URL(invalid.url());
  expect(after.searchParams.has('lang')).toBe(false);
  // the rest of the URL is kept
  expect(after.searchParams.get('room')).toBe(url.searchParams.get('room'));
  expect(after.searchParams.get('canvas')).toBe('1');
  // so it is not pinned: the next choice of another tab reaches it too
  await A.page.getByTestId('lang-select').selectOption('es');
  await expectChrome(invalid, 'es');
  expect(new URL(invalid.url()).searchParams.has('lang')).toBe(false);
  await A.close();
});

test('an annotations menu left open follows a language chosen in another tab', async ({ browser }) => {
  const A = await open(browser, 'Ana', newRoom('i18n-menu'));
  const other = await A.page.context().newPage();
  await other.goto(A.page.url());
  await ready(other);
  await other.getByTestId('annotations-toggle').click();
  await expect(other.getByTestId('annotations-show')).toHaveText('Show annotations');
  await A.page.getByTestId('lang-select').selectOption('ru');
  await expectChrome(other, 'ru');
  // still open, in Russian
  await expect(other.getByTestId('annotations-show')).toBeVisible();
  await expect(other.getByTestId('annotations-show')).toHaveText('Показать пометки');
  await expect(other.getByTestId('annotations-hide')).toHaveText('Скрыть пометки');
  await A.close();
});

/**
 * The two top bars at mid widths (a small laptop, a tablet in landscape) and on a wide laptop, with
 * someone else in the room: the left one (the title, the annotations toggle, the language) never
 * covers the right one ("Hide canvas" first), in any language, and both stay on screen (styles.css,
 * the compact rule). From 1367 px up the follow button shows its whole label, up to a cap: the other
 * person's long first name ends in "…" in Russian, the whole text in its aria-label, and the title
 * keeps its room (without the cap it was 56 px wide at 1367 px in Russian).
 */
const FOLLOW_LONG = { en: 'Follow Maximiliano-Alejandro', es: 'Seguir a Maximiliano-Alejandro', ru: 'Следовать за участником Maximiliano-Alejandro' };
for (const width of [1440, 1367, 1024, 900]) {
  test(`at ${width} px the annotations toggle and "Hide canvas" do not overlap, in en, es and ru`, async ({ browser }) => {
    const room = newRoom(`i18n-top-${width}`);
    const B = await open(browser, 'Maximiliano-Alejandro Pérez', room);
    for (const l of ['en', 'es', 'ru'] as const) {
      const A = await open(browser, 'Ana Torres', room, { viewport: { width, height: 800 }, lang: l });
      const p = A.page;
      await expectChrome(p, l);
      await expect(p.getByTestId('avatars').locator('.av')).toHaveCount(2);
      const boxes: Record<string, { x: number; y: number; width: number; height: number }> = {};
      for (const id of ['title', 'live', 'annotations-toggle', 'lang', 'canvas-hide', 'follow', 'present', 'share', 'export']) {
        const b = (await p.getByTestId(id).boundingBox())!;
        expect(b, `${l} ${id}`).not.toBeNull();
        // inside the viewport
        expect(b.x, `${l} ${id}`).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width, `${l} ${id}`).toBeLessThanOrEqual(width);
        expect(b.y, `${l} ${id}`).toBeGreaterThanOrEqual(0);
        boxes[id] = b;
      }
      const apart = (a: string, b: string) => boxes[a].x + boxes[a].width <= boxes[b].x || boxes[b].x + boxes[b].width <= boxes[a].x
        || boxes[a].y + boxes[a].height <= boxes[b].y || boxes[b].y + boxes[b].height <= boxes[a].y;
      for (const left of ['title', 'live', 'annotations-toggle', 'lang']) {
        for (const right of ['canvas-hide', 'follow', 'present', 'share', 'export']) expect(apart(left, right), `${l}: ${left} over ${right}`).toBe(true);
      }
      // the whole left bar ends before the right one starts
      const tl = (await p.locator('.panel.topleft').boundingBox())!;
      const tr = (await p.locator('.panel.topright').boundingBox())!;
      expect(tl.x + tl.width, l).toBeLessThanOrEqual(tr.x);
      // and a click on the middle of "Hide canvas" lands on it, not on the bar above
      const h = boxes['canvas-hide'];
      expect(await p.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-testid="canvas-hide"]'), [h.x + h.width / 2, h.y + h.height / 2])).toBe(true);
      // the title keeps some room
      expect(boxes.title.width, l).toBeGreaterThan(60);
      if (width > 1366) {
        // the follow label, whole up to its cap (18em at 12.5 px): longer, it ends in "…"
        const follow = p.getByTestId('follow');
        const label = follow.locator('.lbl-full');
        await expect(label).toBeVisible();
        await expect(label).toHaveText(FOLLOW_LONG[l]);
        await expect(follow).toHaveAttribute('aria-label', FOLLOW_LONG[l]);
        await expect(follow).toHaveAttribute('title', FOLLOW_LONG[l]);
        const { client, scroll, overflow } = await label.evaluate((el) => ({ client: el.clientWidth, scroll: el.scrollWidth, overflow: getComputedStyle(el).textOverflow }));
        expect(overflow, l).toBe('ellipsis');
        expect(client, l).toBeLessThanOrEqual(225);
        // Russian is the one past the cap; English and Spanish fit whole
        expect(scroll > client, l).toBe(l === 'ru');
        // the button is as tall as the others of the bar
        expect(boxes.follow.height, l).toBeCloseTo(boxes.share.height, 0);
      }
      await p.screenshot({ path: `screenshots/i18n-top-${width}-${l}.png`, clip: { x: 0, y: 0, width, height: 64 } });
      await A.close();
    }
    await B.close();
  });
}

test('keys on the focused selector pick a language; the canvas shortcuts leave them alone', async ({ browser }) => {
  const A = await open(browser, 'Ana', newRoom('i18n-keys'));
  const p = A.page;
  const state = () => p.evaluate(() => {
    const ed = (window as any).__canvas.editor;
    return { tool: ed.tool, ty: ed.camera.ty, hand: ed.stage.classList.contains('space') };
  });
  const before = await state();
  expect(before.tool).toBe('select');
  const sel = p.getByTestId('lang-select');
  await sel.focus();
  await expect(sel).toBeFocused();
  // 'e' is the eraser's shortcut; on the select it is the type-ahead: "English" selected, it goes on to "Español"
  await p.keyboard.press('e');
  await expect.poll(() => lang(p)).toBe('es');
  await expectChrome(p, 'es');
  expect(await saved(p)).toBe('es');
  expect(await state()).toEqual(before);
  // ↓ pans the page on the canvas; on the select it picks the next language (Linux, Windows) or opens
  // the list (macOS: then Escape closes it, the language unchanged)
  await p.keyboard.press('ArrowDown');
  if (process.platform !== 'darwin') {
    await expect.poll(() => lang(p)).toBe('ru');
    await expectChrome(p, 'ru');
  }
  await p.keyboard.press('Escape');
  // Space is the hand on the canvas; on the select it opens the list
  await sel.focus();
  await p.keyboard.press('Space');
  await p.keyboard.press('Escape');
  expect(await state()).toEqual(before);
  // with the focus back on the page, the shortcuts work again
  await p.mouse.click(700, 450);
  await p.keyboard.press('e');
  await expect.poll(async () => (await state()).tool).toBe('eraser');
  await A.close();
});

test('a first visit opens the canvas hidden, and the quiet bar has the selector: it switches the bar to Russian', async ({ browser }) => {
  const room = newRoom('i18n-first-visit');
  // someone else here, so the bar also says who is viewing (its longest content)
  const B = await open(browser, 'Bea', room);
  const A = await open(browser, 'Ana', room, { firstVisit: true, viewport: { width: 360, height: 780 }, mobile: true });
  const p = A.page;
  await expect(p.getByTestId('canvas-people')).toBeVisible();
  expect(new URL(p.url()).searchParams.has('canvas')).toBe(false);
  expect(await saved(p)).toBeNull();
  await expect.poll(() => p.evaluate(() => document.body.classList.contains('canvas-hidden'))).toBe(true);
  // the top bar's selector is hidden with the canvas; the bar's is on screen, whole, and takes the tap
  await expect(p.getByTestId('lang-select')).toBeHidden();
  const sel = p.getByTestId('lang-select-bar');
  await expect(sel).toBeVisible();
  await expect(sel).toHaveValue('en');
  await expect(sel).toHaveAttribute('aria-label', 'Language');
  const box = (await sel.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  expect(box.y + box.height).toBeLessThanOrEqual(780);
  expect(box.height).toBeGreaterThanOrEqual(18);
  expect(await p.evaluate(([x, y]) => document.elementFromPoint(x, y)?.getAttribute('data-testid'), [box.x + box.width / 2, box.y + box.height / 2])).toBe('lang-select-bar');
  // the whole bar fits the phone (it takes two rows rather than push the pill off the screen)
  const fits = async () => {
    for (const id of ['canvas-quiet', 'canvas-show', 'canvas-people', 'canvas-original', 'lang-bar']) {
      const r = (await p.getByTestId(id).boundingBox())!;
      expect(r.x, id).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width, id).toBeLessThanOrEqual(360);
    }
  };
  await fits();
  await expect(p.getByTestId('canvas-show')).toHaveText('✏️ Canvas');
  await expect(p.getByTestId('canvas-original')).toHaveText('View original');
  await sel.selectOption('ru');
  await expect.poll(() => lang(p)).toBe('ru');
  await expect(p.getByTestId('canvas-show')).toHaveText('✏️ Холст');
  await expect(p.getByTestId('canvas-show')).toHaveAttribute('aria-label', 'Показать холст');
  await expect(p.getByTestId('canvas-original')).toHaveText('Открыть оригинал');
  await expect(sel).toHaveAttribute('aria-label', 'Язык');
  await expect(p.getByTestId('lang-bar')).toContainText('RU');
  expect(await saved(p)).toBe('ru');
  await expect(p.getByTestId('canvas-people')).toContainText('смотрят: 1');
  // still within the phone in Russian
  await fits();
  await p.screenshot({ path: 'screenshots/i18n-quiet-bar-360-ru.png' });
  // shown: the top bar's selector says the same
  await p.getByTestId('canvas-show').click();
  await expect(p.getByTestId('lang-select')).toBeVisible();
  await expect(p.getByTestId('lang-select')).toHaveValue('ru');
  await expect(p.getByTestId('lang-select-bar')).toBeHidden();
  await A.close();
  await B.close();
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
  // listening from before the page opens: an error thrown while it loads counts too
  const A = await open(browser, 'Ana', newRoom('i18n-nostorage'), { locale: 'ru-RU', initScript: noStorage, onPage: (p) => p.on('pageerror', (e) => errors.push(e.message)) });
  expect(await A.page.evaluate(() => { try { return typeof localStorage; } catch { return 'throws'; } })).toBe('throws');
  await expectChrome(A.page, 'ru');
  await A.page.getByTestId('lang-select').selectOption('es');
  await expectChrome(A.page, 'es');
  expect(errors).toEqual([]);
  await A.close();
});
