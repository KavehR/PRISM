/**
 * Opt-in Playwright config for the R20 stress sweep.
 *
 * Stress specs live under `tests/stress/` and are excluded from the default
 * `npm test` run via the main config's `testIgnore`. This config narrows
 * `testDir` to just the stress directory so `npm run test:stress` picks them up.
 *
 * Artifacts (per-scenario JSON dumps) are written to `test-results/stress/`
 * by the specs themselves.
 */
import { defineConfig } from '@playwright/test';

const isCI = !!process.env.CI;

export default defineConfig({
    testDir: './tests/stress',
    fullyParallel: false, // serialize so per-scenario artifacts don't race
    forbidOnly: isCI,
    retries: 0,
    workers: 1,
    // Test runs yield the CPU to other work on this machine (not on CI).
    globalSetup: './tests/global-setup.mjs',
    timeout: 90000,

    reporter: [['list'], ['html', { open: 'never', outputFolder: 'test-report-stress' }]],

    outputDir: './test-results/stress-runner',

    use: {
        baseURL: isCI ? 'http://localhost:8080' : 'http://localhost',
        screenshot: 'only-on-failure',
        trace: 'retain-on-failure',
        viewport: { width: 1280, height: 720 },
        headless: true,
    },

    projects: [
        {
            name: 'chromium',
            use: { browserName: 'chromium' },
        },
    ],

    webServer: isCI
        ? {
              command: 'npx http-server . -p 8080 -c-1',
              port: 8080,
              reuseExistingServer: false,
          }
        : undefined,
});
