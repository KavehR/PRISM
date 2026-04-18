import { defineConfig } from '@playwright/test';

const isCI = !!process.env.CI;

export default defineConfig({
    testDir: './tests',
    // tests/stress is opt-in via `npm run test:stress` — keep it out of the
    // default suite so the stress sweep doesn't slow down `npm test`.
    testIgnore: ['**/stress/**'],
    fullyParallel: true,
    forbidOnly: isCI,
    retries: isCI ? 1 : 0,
    // Local default: 6 workers. 64 GB RAM / 24 logical cores on this box
    // absorb 6 × chrome-headless-shell (≈100–500 MB each) with ~10 GB
    // peak headroom. The PostToolUse watchdog still reaps orphans after
    // every Bash tool call — parallel *commands* remain banned.
    workers: isCI ? 2 : 6,
    timeout: 60000,

    reporter: [
        ['list'],
        ['html', { open: 'never', outputFolder: 'test-report' }]
    ],

    outputDir: './test-results',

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

    // In CI, auto-start http-server to serve the app
    webServer: isCI ? {
        command: 'npx http-server . -p 8080 -c-1',
        port: 8080,
        reuseExistingServer: false,
    } : undefined,
});
