import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';

const isCI = !!process.env.CI;
// Off CI on Windows, headless Chromium draws WebGL on the graphics card
// (ANGLE / Direct3D 11) instead of SwiftShader on the CPU: 4 heavy files
// ran 2.2× faster (Oct 2026). CI and other systems keep SwiftShader.
const GPU =
    !isCI && process.platform === 'win32' ? ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] : [];

// The heavy lane: the slowest files, about 58% of the suite's test time
// (4 full runs, Oct 2026). `npm run test:fast` runs every other file,
// `npm run test:heavy` these, `npm test` both. CLAUDE.md says when each runs.
const HEAVY = [
    // The flight page: src/spinoffs/bathymetric-flight and the DEM tiles,
    // WMS overlay, viewport and scene code it shares
    'camera/bathymetric-flight',
    'camera/bathymetric-flight-any-dem',
    'camera/bathymetric-flight-fixed-support',
    'camera/bathymetric-flight-nasa',
    'camera/bathymetric-flight-perf',
    'camera/bathymetric-flight-potential',
    'camera/bathymetric-flight-resolution',
    'camera/bathymetric-flight-signed-speed',
    'camera/bathymetric-flight-surface',
    'camera/bathymetric-flight-wire-cache',
    // The spin-off page and every layer type it draws
    'panels/thin-page',
    // Boots, examples, bundled data, project files
    'smoke/end-states',
    'panels/bundled-sources',
    'panels/data-home',
    'panels/currents-save-restore',
    'panels/terrain-pick',
    'panels/terrain-role',
    // Layers in the app: their host, hover, Tropical Signals, GEOTRACES
    'panels/layer-lifecycle',
    'panels/layer-hover',
    'panels/volume-hover',
    'panels/ts-layers',
    'panels/geotraces-layers',
    // Camera moves, exaggeration
    'camera/camera-transitions',
    'controls/exaggeration-sync',
].map((name) => `tests/${name}.spec.mjs`);
// A renamed or removed file must not drop out of the heavy lane unnoticed.
for (const file of HEAVY) {
    if (!existsSync(new URL(file, import.meta.url))) throw new Error(`Heavy-lane test file not found: ${file}`);
}

export default defineConfig({
    testDir: './tests',
    // tests/stress is opt-in via `npm run test:stress` — keep it out of the
    // default suite so the stress sweep doesn't slow down `npm test`.
    testIgnore: ['**/stress/**'],
    fullyParallel: true,
    forbidOnly: isCI,
    retries: isCI ? 1 : 0,
    // Local default: 3 workers, as every run of Oct 2026: with WebGL on
    // SwiftShader (the CPU), at 6 boots and heavy tests timed out under load
    // (on the GPU, not measured again). Parallel *commands* remain banned.
    workers: isCI ? 2 : 3,
    // Test runs yield the CPU to other work on this machine (not on CI).
    globalSetup: './tests/global-setup.mjs',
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
        launchOptions: { args: GPU },
    },

    projects: [
        {
            name: 'fast',
            testIgnore: ['**/stress/**', ...HEAVY],
            use: { browserName: 'chromium' },
        },
        {
            name: 'heavy',
            testMatch: HEAVY,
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
