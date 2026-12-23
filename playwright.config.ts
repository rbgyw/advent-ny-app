import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: process.env.AUDIT_BASE_URL || 'http://127.0.0.1:4173',
    viewport: {
      width: Number(process.env.AUDIT_VIEWPORT_WIDTH || 393),
      height: Number(process.env.AUDIT_VIEWPORT_HEIGHT || 852),
    },
  },
  projects: [
    {
      name: 'chromium',
      use: {
        browserName: 'chromium',
        // Use the full version-pinned Chromium installed by Playwright, not
        // a host distribution build which may omit H.264/AAC support.
        channel: 'chromium',
        launchOptions: {
          executablePath: process.env.CHROMIUM_PATH || undefined,
          args: ['--no-sandbox'],
        },
      },
    },
    { name: 'firefox', testMatch: ['**/auth-otp-recovery.spec.ts', '**/auth-password-setup.spec.ts', '**/auth-password-fallback.spec.ts'], use: { browserName: 'firefox' } },
    { name: 'webkit', testMatch: ['**/auth-otp-recovery.spec.ts', '**/auth-password-setup.spec.ts', '**/auth-password-fallback.spec.ts'], use: { browserName: 'webkit' } },
  ],
});
