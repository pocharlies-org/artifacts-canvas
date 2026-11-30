/**
 * Full-system suite (canvas as a plugin of the real artifacts core). It starts nothing: run
 * it against the compose stack of deploy/compose/ — see the README, "Full system".
 */
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts$/,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  outputDir: '../client/test-results/system',
  use: {
    headless: true,
    // the canvas UI follows the browser's language (client/src/i18n resolveLang): English on any
    // machine. It applies to the contexts the specs make with browser.newContext() too (lib.ts).
    locale: 'en-US',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
});
