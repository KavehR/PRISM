/**
 * Module validation script for Phase 1 components
 * Run with: node tests/validate-modules.mjs
 */

import { createRequire } from 'module';
import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(__dirname, '..');

console.log('=== PRISM Phase 1 Module Validation ===\n');

const modules = [
    { path: 'src/utils/Logger.js', exports: ['createLogger', 'setLogLevel', 'LogLevel'] },
    { path: 'src/utils/EventBus.js', exports: ['eventBus', 'EventBus'] },
    { path: 'src/rendering/renderers/BaseRenderer.js', exports: ['BaseRenderer', 'RendererState', 'RendererEvents'] },
    { path: 'src/rendering/renderers/VolumeRenderer.js', exports: ['VolumeRenderer', 'RenderMode', 'ProjectionMode'] },
    { path: 'src/rendering/renderers/CoastlineRenderer.js', exports: ['CoastlineRenderer', 'ProjectionMode'] },
    { path: 'src/rendering/controllers/TimeSeriesController.js', exports: ['TimeSeriesController', 'PlaybackState', 'LoopMode'] },
    { path: 'src/ui/tools/LassoTool.js', exports: ['LassoTool', 'LassoState', 'LassoEvents'] },
];

const shaders = [
    'src/rendering/shaders/volume/planar.vert.glsl',
    'src/rendering/shaders/volume/planar.frag.glsl',
    'src/rendering/shaders/volume/spherical.vert.glsl',
    'src/rendering/shaders/volume/spherical.frag.glsl',
    'src/rendering/shaders/sdf/clipping.glsl',
    'src/rendering/shaders/coastline/coastline.vert.glsl',
    'src/rendering/shaders/coastline/coastline.frag.glsl',
];

let passed = 0;
let failed = 0;

// Check module files exist and have expected structure
console.log('Checking JavaScript Modules:\n');

for (const mod of modules) {
    const fullPath = join(projectRoot, mod.path);

    if (!existsSync(fullPath)) {
        console.log(`  ❌ ${mod.path} - FILE NOT FOUND`);
        failed++;
        continue;
    }

    try {
        const content = readFileSync(fullPath, 'utf-8');

        // Check for THREE import
        const hasThreeImport = content.includes("import * as THREE from 'three'") ||
                               content.includes('import * as THREE from "three"');

        // Check for expected exports
        const missingExports = mod.exports.filter(exp => {
            return !content.includes(`export class ${exp}`) &&
                   !content.includes(`export const ${exp}`) &&
                   !content.includes(`export function ${exp}`) &&
                   !content.includes(`export { ${exp}`) &&
                   !content.includes(`export {${exp}`);
        });

        if (missingExports.length > 0) {
            console.log(`  ⚠️  ${mod.path} - Missing exports: ${missingExports.join(', ')}`);
        }

        // Check for common issues
        const issues = [];

        // Check if file uses THREE but doesn't import it
        const usesThree = content.includes('THREE.') || content.includes('new THREE');
        if (usesThree && !hasThreeImport) {
            issues.push('Uses THREE but missing import');
        }

        if (issues.length > 0) {
            console.log(`  ❌ ${mod.path} - ${issues.join(', ')}`);
            failed++;
        } else {
            console.log(`  ✅ ${mod.path}`);
            passed++;
        }

    } catch (error) {
        console.log(`  ❌ ${mod.path} - Error: ${error.message}`);
        failed++;
    }
}

// Check shader files exist
console.log('\nChecking GLSL Shaders:\n');

for (const shader of shaders) {
    const fullPath = join(projectRoot, shader);

    if (!existsSync(fullPath)) {
        console.log(`  ❌ ${shader} - FILE NOT FOUND`);
        failed++;
        continue;
    }

    try {
        const content = readFileSync(fullPath, 'utf-8');

        if (content.length < 50) {
            console.log(`  ⚠️  ${shader} - File seems too small (${content.length} chars)`);
        } else {
            console.log(`  ✅ ${shader} (${content.length} chars)`);
            passed++;
        }

    } catch (error) {
        console.log(`  ❌ ${shader} - Error: ${error.message}`);
        failed++;
    }
}

// Check test file exists
console.log('\nChecking Test Files:\n');

const testFile = join(projectRoot, 'tests/test-integration.html');
if (existsSync(testFile)) {
    const content = readFileSync(testFile, 'utf-8');
    console.log(`  ✅ tests/test-integration.html (${content.length} chars)`);
    passed++;
} else {
    console.log(`  ❌ tests/test-integration.html - FILE NOT FOUND`);
    failed++;
}

// Summary
console.log('\n=== Summary ===');
console.log(`  Passed: ${passed}`);
console.log(`  Failed: ${failed}`);
console.log(`  Total:  ${passed + failed}`);

if (failed > 0) {
    console.log('\n⚠️  Some checks failed. Please review the issues above.');
    process.exit(1);
} else {
    console.log('\n✅ All checks passed! Ready for browser testing.');
    console.log('\nTo test in browser, open:');
    console.log('  http://localhost/prism/tests/test-integration.html');
    process.exit(0);
}
