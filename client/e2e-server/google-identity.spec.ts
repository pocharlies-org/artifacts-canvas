/**
 * A Google session through the REAL canvas server (stack.ts): the fake gate answers
 * `POST /_gate/plugin/authz` in the real gate's shape (`{allowed, reason,
 * user: {id, name, anonymous}, artifact}`), here with the provider-qualified identity
 * `google:<email>` and the Google display name. The canvas takes `user.id` and `user.name`
 * only from that answer, stamps the ledger with them, and shows the display name in the UI.
 */
import { expect, test, type Page } from '@playwright/test';
import {
  allowUser,
  expectClose,
  openAs,
  rawConnect,
  sendForgedRootWrite,
  startStack,
  waitFor,
  type Stack,
} from './stack';

const GOOGLE_ID = 'google:ada.lovelace@example.com';
const GOOGLE_NAME = 'Ada Lovelace';

type W = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let stack: Stack;
test.beforeAll(async () => {
  stack = await startStack();
});
test.afterAll(async () => {
  await stack?.stop();
});

const shapes = (page: Page): Promise<{ id: string }[]> =>
  page.evaluate(() => (window as unknown as W).__canvas.editor.doc.all());

async function dragBox(page: Page, x0: number, y0: number, x1: number, y1: number): Promise<void> {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 3 });
  await page.mouse.move(x1, y1, { steps: 3 });
  await page.mouse.up();
}

async function showPeoplePanel(page: Page): Promise<void> {
  const vp = page.viewportSize()!;
  await page.mouse.move(3, vp.height / 2);
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="people-panel"]');
    return !!el && getComputedStyle(el).visibility === 'visible' && getComputedStyle(el).opacity === '1';
  });
  const b = (await page.getByTestId('people-panel').boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + 12, { steps: 3 });
}

test('a Google session keeps its canonical server-stamped identity and display name in the ledger and UI', async ({ browser }) => {
  const key = 'reports/google-identity.html';
  // Identical to the gate's plugin authz answer for a Google session listed in the artifact's users.
  allowUser(stack.core, key, 'ada', GOOGLE_ID, GOOGLE_NAME, { reason: 'users' });

  const a = await openAs(stack, browser, 'ada', key);
  expect(await a.page.evaluate(() => (window as unknown as W).__canvas.editor.me)).toMatchObject({
    id: GOOGLE_ID,
    name: GOOGLE_NAME,
    anonymous: false,
  });

  await a.page.keyboard.press('r');
  await dragBox(a.page, 450, 400, 650, 480);
  await waitFor(async () => (await shapes(a.page)).length === 1, 5_000, 'the rectangle to be applied');
  const [shape] = await shapes(a.page);

  const ledger = await a.page.evaluate(([shapeId, userId]) => {
    const doc = (window as unknown as W).__canvas.editor.doc;
    return { attr: doc.attribution.get(shapeId) ?? null, user: doc.users.get(userId) ?? null };
  }, [shape.id, GOOGLE_ID]);
  expect(ledger.attr).toMatchObject({ createdBy: GOOGLE_ID, updatedBy: GOOGLE_ID });
  expect(ledger.user).toMatchObject({ name: GOOGLE_NAME, anonymous: false });

  // The people panel and history show the Google display name, not the canonical id.
  await showPeoplePanel(a.page);
  const row = a.page.getByTestId('author-row');
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute('data-author-id', GOOGLE_ID);
  await expect(row).toContainText(GOOGLE_NAME);
  await expect(row.getByTestId('author-count')).toHaveText('1');
  await expect(a.page.getByTestId('history-entry').first()).toContainText('Ada added a rectangle');

  // The hover card shows the display name for the shape's server-stamped author.
  await a.page.keyboard.press('v');
  await a.page.mouse.move(450, 400);
  await a.page.mouse.move(550, 440);
  const card = a.page.getByTestId('hovercard');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Rectangle · drawn by Ada L.');
  await expect(card).toHaveAttribute('data-author', GOOGLE_NAME);

  // A client cannot overwrite the ledger: forged attribution and user writes close 4403
  // and the server-stamped entries stay.
  const attacker = await rawConnect(stack, key, 'ada');
  sendForgedRootWrite(attacker, 'attribution', shape.id, {
    createdBy: 'u-evil',
    createdAt: 1,
    updatedBy: 'u-evil',
    updatedAt: 1,
  });
  await expectClose(attacker, 4403);
  const attacker2 = await rawConnect(stack, key, 'ada');
  sendForgedRootWrite(attacker2, 'users', GOOGLE_ID, { name: 'Evil', anonymous: false });
  await expectClose(attacker2, 4403);
  await new Promise((r) => setTimeout(r, 300));

  const after = await a.page.evaluate(([shapeId, userId]) => {
    const doc = (window as unknown as W).__canvas.editor.doc;
    return { attr: doc.attribution.get(shapeId) ?? null, user: doc.users.get(userId) ?? null };
  }, [shape.id, GOOGLE_ID]);
  expect(after.attr).toMatchObject({ createdBy: GOOGLE_ID, updatedBy: GOOGLE_ID });
  expect(after.user).toMatchObject({ name: GOOGLE_NAME });

  await a.close();
});
