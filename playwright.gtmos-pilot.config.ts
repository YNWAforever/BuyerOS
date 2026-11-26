import {defineConfig, devices} from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'gtmos-pilot-hosted.spec.ts',
  timeout: 180_000,
  workers: 1,
  reporter: [['list']],
  use: {
    ...devices['Pixel 7'],
    baseURL: process.env.BUYEROS_PILOT_URL,
    trace: 'retain-on-failure',
  },
});
