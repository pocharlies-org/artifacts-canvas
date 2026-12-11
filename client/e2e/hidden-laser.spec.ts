import { expect, test, type Page } from '@playwright/test';
import { newRoom, open, ready } from './helpers';

/**
 * The hidden view's laser (docs/design.md G2 "The canvas can step aside", docs/protocol.md §3 "Laser
 * in the hidden view"): ✦ in the quiet bar or K turns it on, K or Esc off; the page shows the red-dot
 * cursor and no text selection, a press and a move draw the laser's trail over it and the trail fades
 * after the release; the page still scrolls and its links work; nothing of it reaches the others;
 * showing the canvas or presenting turns it off.
 */

const frameOf = (p: Page) => p.frameLocator('iframe.artifact-frame');
const laserOn = (p: Page) => p.evaluate(() => (window as any).__canvas.editor.hiddenLaser as boolean);
const scrollY = (p: Page) => frameOf(p).locator('html').evaluate(() => window.scrollY);
const cursorOf = (p: Page, sel: string) => frameOf(p).locator(sel).evaluate((el) => getComputedStyle(el).cursor);
const dot = (p: Page) => p.locator('svg.overlay.laser [data-testid="laser-dot"]');
/** Wait until the page's scroll stands still (a key's smooth scroll has ended). */
async function settled(p: Page) {
  let last = NaN;
  await expect.poll(async () => {
    const y = await scrollY(p);
    const still = y === last;
    last = y;
    return still;
  }, { intervals: [150] }).toBe(true);
}
const LABEL = 'Laser pointer (K): only you see it, for sharing your screen';

async function hidden(browser: Parameters<typeof open>[0], room: string, artifact = 'links.html') {
  const A = await open(browser, 'Ana', room, { artifact, query: { canvas: '0' } });
  await expect.poll(() => A.page.evaluate(() => document.body.classList.contains('canvas-hidden'))).toBe(true);
  // the page's reporter knows it is shown as itself (native mode)
  await expect.poll(() => frameOf(A.page).locator('html').evaluate(() => getComputedStyle(document.documentElement).overflow)).not.toBe('hidden');
  return A;
}

test('✦ and K turn it on and off, with the focus on the wrapper or in the page; Esc turns it off', async ({ browser }) => {
  const A = await hidden(browser, newRoom('hl-toggle'));
  const p = A.page;
  const btn = p.getByTestId('canvas-laser');
  await expect(btn).toBeVisible();
  await expect(btn).toHaveText('✦');
  await expect(btn).toHaveAttribute('aria-label', LABEL);
  await expect(btn).toHaveAttribute('title', LABEL);
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  expect(await laserOn(p)).toBe(false);
  // the button
  await btn.click();
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  expect(await laserOn(p)).toBe(true);
  expect(await p.evaluate(() => document.body.classList.contains('hidden-laser'))).toBe(true);
  await btn.click();
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  expect(await p.evaluate(() => document.body.classList.contains('hidden-laser'))).toBe(false);
  // K and Esc with the focus on the wrapper
  await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await p.keyboard.press('k');
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await p.keyboard.press('k');
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await p.keyboard.press('k');
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await p.keyboard.press('Escape');
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  // K and Esc with the focus in the page (the reporter passes them on)
  await frameOf(p).locator('h1').click();
  expect(await p.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME');
  await p.keyboard.press('k');
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await p.keyboard.press('Escape');
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await p.keyboard.press('k');
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await p.keyboard.press('k');
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  // a modified K is the page's (or the browser's), not the laser's
  await p.keyboard.press('Alt+k');
  await p.waitForTimeout(200);
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await A.close();
});

test('on: the page shows the red-dot cursor (links too); off: its own cursors again', async ({ browser }) => {
  const A = await hidden(browser, newRoom('hl-cursor'));
  const p = A.page;
  expect(await cursorOf(p, 'h1')).not.toContain('data:image/svg+xml');
  expect(await cursorOf(p, '#internal')).not.toContain('data:image/svg+xml');
  await p.getByTestId('canvas-laser').click();
  await expect.poll(() => cursorOf(p, 'h1')).toContain('data:image/svg+xml');
  expect(await cursorOf(p, '#internal')).toContain('data:image/svg+xml');
  expect(await cursorOf(p, 'h1')).toContain('crosshair');
  await p.getByTestId('canvas-laser').click();
  await expect.poll(() => cursorOf(p, 'h1')).not.toContain('data:image/svg+xml');
  expect(await cursorOf(p, '#internal')).toBe('pointer');
  await A.close();
});

test('a press and a move draw the trail over the page (no name tag); it fades after the release', async ({ browser }) => {
  const A = await hidden(browser, newRoom('hl-trail'));
  const p = A.page;
  await p.getByTestId('canvas-laser').click();
  // a move without a press draws nothing
  await p.mouse.move(600, 520);
  await p.mouse.move(700, 540, { steps: 4 });
  await p.waitForTimeout(150);
  await expect(dot(p)).toHaveCount(0);
  await p.mouse.down();
  await p.mouse.move(760, 560, { steps: 5 });
  await p.mouse.move(820, 580, { steps: 5 });
  await expect(dot(p)).toHaveCount(1);
  await expect(p.locator('svg.overlay.laser')).toBeVisible();
  // a segment is two lines (the glow and the line); moves come at most once per animation frame
  await expect.poll(() => p.locator('svg.overlay.laser line').count()).toBeGreaterThanOrEqual(2);
  await expect(p.locator('svg.overlay.laser text')).toHaveCount(0);
  // at the pointer (once its last move is drawn): the frame fills the view at (0, 0), so its px are the wrapper's
  const off = () => dot(p).evaluate((c) => Math.max(Math.abs(Number(c.getAttribute('cx')) - 820), Math.abs(Number(c.getAttribute('cy')) - 580)));
  await expect.poll(off).toBeLessThanOrEqual(2);
  // held still, the dot stays
  await p.waitForTimeout(1300);
  await expect(dot(p)).toHaveCount(1);
  await p.mouse.up();
  await expect(dot(p)).toHaveCount(1);
  await p.waitForTimeout(1500);
  await expect(dot(p)).toHaveCount(0);
  expect(await p.locator('svg.overlay.laser line').count()).toBe(0);
  // the trail stays under the quiet bar
  const z = await p.evaluate(() => [Number(getComputedStyle(document.querySelector('svg.overlay.laser')!).zIndex), Number(getComputedStyle(document.querySelector('[data-testid="canvas-quiet"]')!).zIndex)]);
  expect(z[0]).toBeLessThan(z[1]);
  await A.close();
});

test('a release the page swallows ends the press at the next move with no button held', async ({ browser }) => {
  // laser-swallow.html stops every pointerup on its window in the capture phase, from its load:
  // before the laser is turned on, so before the reporter's own listener
  const A = await hidden(browser, newRoom('hl-swallow'), 'laser-swallow.html');
  const p = A.page;
  const swallowed = () => frameOf(p).locator('#swallowed').textContent();
  await p.getByTestId('canvas-laser').click();
  await p.mouse.move(600, 500);
  await p.mouse.down();
  await p.mouse.move(700, 520, { steps: 5 });
  await expect(dot(p)).toHaveCount(1);
  await p.mouse.up();
  await expect.poll(swallowed).toBe('1');
  // no button held: no point of the trail where the mouse goes, and the trail fades as after a release
  await p.mouse.move(700, 300, { steps: 5 });
  const highest = () => p.evaluate(() => Math.min(Infinity, ...((window as any).__canvas.editor.laser as number[][]).map((q) => q[1])));
  expect(await highest()).toBeGreaterThan(450);
  await p.waitForTimeout(1500);
  await expect(dot(p)).toHaveCount(0, { timeout: 1000 });
  expect(await p.evaluate(() => (window as any).__canvas.editor.laser.length)).toBe(0);
  // and it stays so while the mouse moves on with no button
  await p.mouse.move(500, 250, { steps: 5 });
  await p.waitForTimeout(300);
  await expect(dot(p)).toHaveCount(0);
  expect(await laserOn(p)).toBe(true);
  // the next press draws again
  await p.mouse.down();
  await p.mouse.move(560, 300, { steps: 5 });
  await expect(dot(p)).toHaveCount(1);
  await p.mouse.up();
  await A.close();
});

test('on: the wheel and Page Down scroll the page, its links and buttons work', async ({ browser }) => {
  const A = await hidden(browser, newRoom('hl-scroll'));
  const p = A.page;
  const frame = frameOf(p);
  await p.getByTestId('canvas-laser').click();
  await p.mouse.move(700, 600);
  await p.mouse.wheel(0, 400);
  await expect.poll(() => scrollY(p)).toBeGreaterThan(300);
  expect(await p.evaluate(() => (window as any).__canvas.editor.camera)).toEqual({ tx: 0, ty: 0, z: 1 });
  // Page Down, with the focus in the page
  await p.mouse.click(700, 600);
  const before = await scrollY(p);
  await p.keyboard.press('PageDown');
  await expect.poll(() => scrollY(p)).toBeGreaterThan(before + 300);
  expect(await laserOn(p)).toBe(true);
  // back to the top with Home, once Page Down's smooth scroll has ended (one big wheel scrolls only
  // part of the way in WebKit and Firefox)
  await settled(p);
  await p.keyboard.press('Home');
  await expect.poll(() => scrollY(p)).toBe(0);
  // links and a button, as without the laser
  await frame.locator('#btn').click();
  await expect(frame.locator('#out')).toHaveText('button clicked');
  await frame.locator('#anchor').click();
  await expect.poll(() => scrollY(p)).toBeGreaterThan(1000);
  await frame.locator('#back').click();
  await expect.poll(() => scrollY(p)).toBeLessThan(100);
  expect(await laserOn(p)).toBe(true);
  await frame.locator('#internal').click();
  await p.waitForURL(/\/_canvas\/links-b\.html\?.*canvas=0/);
  await ready(p);
  expect(await p.evaluate(() => (window as any).__canvas.editor.hidden)).toBe(true);
  await A.close();
});

test('on: a drag over the text selects nothing (off, the same drag selects it)', async ({ browser }) => {
  const A = await hidden(browser, newRoom('hl-select'));
  const p = A.page;
  const frame = frameOf(p);
  const selection = () => frame.locator('html').evaluate(() => String(getSelection()));
  const h = (await frame.locator('h1').boundingBox())!;
  const drag = async () => {
    await frame.locator('html').evaluate(() => getSelection()?.removeAllRanges());
    await p.mouse.move(h.x + 1, h.y + h.height / 2);
    await p.mouse.down();
    await p.mouse.move(h.x + h.width + 40, h.y + h.height / 2, { steps: 8 });
    await p.mouse.up();
  };
  await drag();
  expect(await selection()).toContain('Links');
  await p.getByTestId('canvas-laser').click();
  await expect.poll(() => cursorOf(p, 'h1')).toContain('data:image/svg+xml');
  await drag();
  expect(await selection()).toBe('');
  await A.close();
});

test('nothing of it reaches the others: no laser and no cursor from the hidden tab', async ({ browser }) => {
  const room = newRoom('hl-quiet');
  const H = await hidden(browser, room);
  const B = await open(browser, 'Marta', room, { artifact: 'links.html' });
  const fromAna = () => B.page.evaluate(() => {
    const aw = (window as any).__canvas.conn.awareness;
    return [...aw.getStates().entries()].filter(([id, st]: [number, any]) => id !== aw.clientID && st.user?.name === 'Ana').map(([, st]: [number, any]) => ({ cursor: st.cursor ?? null, viewport: st.viewport ?? null, laser: st.laser ?? null }));
  });
  await expect.poll(fromAna).toEqual([{ cursor: null, viewport: null, laser: null }]);
  await H.page.getByTestId('canvas-laser').click();
  await H.page.mouse.move(500, 500);
  await H.page.mouse.down();
  await H.page.mouse.move(700, 560, { steps: 10 });
  await expect(dot(H.page)).toHaveCount(1);
  for (let i = 0; i < 4; i++) {
    await H.page.waitForTimeout(250);
    expect(await fromAna()).toEqual([{ cursor: null, viewport: null, laser: null }]);
    await expect(B.page.locator('[data-testid="laser-dot"]')).toHaveCount(0);
    await expect(B.page.getByTestId('remote-cursor')).toHaveCount(0);
  }
  await H.page.mouse.up();
  await H.page.waitForTimeout(1300);
  expect(await fromAna()).toEqual([{ cursor: null, viewport: null, laser: null }]);
  await B.close();
  await H.close();
});

test('showing the canvas turns it off; ?present=1 presents with the laser tool and the hidden laser off', async ({ browser }) => {
  const room = newRoom('hl-show');
  const A = await hidden(browser, room);
  const p = A.page;
  await p.keyboard.press('k');
  await expect(p.getByTestId('canvas-laser')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => cursorOf(p, 'h1')).toContain('data:image/svg+xml');
  await p.getByTestId('canvas-show').click();
  await expect.poll(() => p.evaluate(() => (window as any).__canvas.editor.hidden)).toBe(false);
  expect(await laserOn(p)).toBe(false);
  expect(await p.evaluate(() => document.body.classList.contains('hidden-laser'))).toBe(false);
  await expect.poll(() => cursorOf(p, 'h1')).not.toContain('data:image/svg+xml');
  // hidden again: still off
  await p.getByTestId('canvas-hide').click();
  await expect(p.getByTestId('canvas-laser')).toHaveAttribute('aria-pressed', 'false');
  expect(await laserOn(p)).toBe(false);
  await A.close();

  const P = await open(browser, 'Ana', newRoom('hl-present'), { artifact: 'links.html', query: { present: '1' } });
  await expect.poll(() => P.page.evaluate(() => (window as any).__canvas.editor.presenting)).toBe(true);
  const st = await P.page.evaluate(() => {
    const e = (window as any).__canvas.editor;
    return { hidden: e.hidden, tool: e.tool, hiddenLaser: e.hiddenLaser };
  });
  expect(st).toEqual({ hidden: false, tool: 'laser', hiddenLaser: false });
  await expect(P.page.getByTestId('canvas-laser')).toBeHidden();
  await P.close();
});

test('a phone (no hover) has no ✦: the quiet bar is as before', async ({ browser }) => {
  const A = await open(browser, 'Ana', newRoom('hl-phone'), { artifact: 'links.html', query: { canvas: '0' }, viewport: { width: 390, height: 844 }, mobile: true });
  await expect(A.page.getByTestId('canvas-show')).toBeVisible();
  expect(await A.page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);
  await expect(A.page.getByTestId('canvas-laser')).toBeHidden();
  await A.close();
});
