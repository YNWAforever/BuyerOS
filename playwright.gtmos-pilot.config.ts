import {defineConfig, devices} from '@playwright/test';

// The pilot project keeps Vercel deployment protection on. Automated runs use a
// protection-bypass secret from the environment; never commit the value.
const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;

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
    extraHTTPHeaders: bypass
      ? {'x-vercel-protection-bypass': bypass, 'x-vercel-set-bypass-cookie': 'true'}
      : {},
  },
});
