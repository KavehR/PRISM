/**
 * H19 regression: both planar DEM shaders (GPU atlas GLSL3 + CPU fallback)
 * still compile and link after the legacy curtain clipping (clipThreshold /
 * clipSide uniforms, discard lines, updateClipping) was removed.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('planar DEM shaders link without the legacy curtain uniforms', async ({ prismPage: page }) => {
    // The DEM layers come once autoload has settled
    await page.waitForFunction(() => APP.terrainDem()?._atlasMaterial && APP.terrainDem().planeMesh, null, {
        timeout: 60000,
    });
    const r = await page.evaluate(() => {
        const dem = APP.terrainDem();
        const gl = APP.renderer.getContext();
        const base = dem.planeMesh.isMesh ? dem.planeMesh : dem.planeMesh.children.find((c) => c.isMesh);
        return {
            updateClipping: typeof dem.updateClipping,
            materials: [dem._atlasMaterial, dem._cpuMaterial].map((mat) => {
                const probe = base.clone();
                probe.material = mat;
                APP.renderer.compile(probe, APP.camera, APP.scene);
                const prog = APP.renderer.properties.get(mat).currentProgram;
                return {
                    glsl3: mat.glslVersion === '300 es',
                    linked: !!prog && gl.getProgramParameter(prog.program, gl.LINK_STATUS),
                    legacy: ['clipThreshold', 'clipSide'].filter(
                        (n) => n in mat.uniforms || mat.fragmentShader.includes(n)
                    ),
                };
            }),
        };
    });
    expect(r.updateClipping).toBe('undefined');
    expect(r.materials.map((m) => m.glsl3)).toEqual([true, false]);
    for (const m of r.materials) {
        expect(m.linked).toBe(true);
        expect(m.legacy).toEqual([]);
    }
});
