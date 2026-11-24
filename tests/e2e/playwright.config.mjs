import { defineConfig } from '@playwright/test';

const target = process.env.E2E_TARGET || 'local';
const baseURL =
  process.env.E2E_BASE_URL ||
  (target === 'local' ? 'http://127.0.0.1:3200' : 'https://cine-pomp.vercel.app');

export default defineConfig({
  testDir: '.',
  timeout: 120_000,
  expect: {
    timeout: 15_000
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: '../../test-results/playwright-artifacts',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off'
  },
  projects: [
    {
      name: 'chrome',
      testIgnore: /autoplay-blocked\.spec\.mjs|cross-browser\.spec\.mjs/,
      use: {
        browserName: 'chromium',
        channel: 'chrome',
        viewport: { width: 1280, height: 720 },
        launchOptions: {
          args: ['--autoplay-policy=no-user-gesture-required']
        }
      }
    },
    {
      name: 'chrome-autoplay-blocked',
      testMatch: /autoplay-blocked\.spec\.mjs/,
      use: {
        browserName: 'chromium',
        channel: 'chrome',
        viewport: { width: 1280, height: 720 }
      }
    },
    {
      name: 'cross-browser-firefox',
      testMatch: /cross-browser\.spec\.mjs/,
      use: {
        browserName: 'firefox',
        viewport: { width: 1280, height: 720 }
      }
    },
    {
      name: 'cross-browser-webkit',
      testMatch: /cross-browser\.spec\.mjs/,
      use: {
        browserName: 'webkit',
        viewport: { width: 390, height: 844 }
      }
    }
  ]
});
