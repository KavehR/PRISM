/**
 * Seismology module: earthquakes ripple through the volumes. Each quake the
 * timeline reveals sends a P-wave shell (radial, PREM or tomographic;
 * pedagogical or strict) through every volume that holds it, placed by that
 * volume's own box and depth levels — a volume effect (shockwave.js) with
 * its Shockwaves row on the timeline (ShockwaveRow.js), whose state
 * project files and spin-offs carry.
 */
import { typeRegistry } from '../../types/TypeRegistry.js';
import { DataSpec } from '../../project/Dataset.js';
import { volumeLayers } from '../../layers/VolumeLayer.js';
import { vectorFeaturesLayerOf } from '../../layers/VectorFeaturesLayer.js';
import {
    SHOCKWAVE_GLSL,
    activeQuakes,
    applySettings,
    disposeShockwave,
    setQuakes,
    shockwaveUniforms,
} from './shockwave.js';
import { rowSettings, setRow, shockwaveRow } from './ShockwaveRow.js';

export const SHOCKWAVE_EFFECT = 'seismic-shockwave';

const settingsByApp = new WeakMap();

/** An app's shockwave settings, as its Shockwaves row shows them */
export function shockwaveSettingsOf(app) {
    if (!settingsByApp.has(app))
        settingsByApp.set(app, { enabled: true, mode: 0, radius: 50, latExag: 15, strict: false });
    return settingsByApp.get(app);
}

/** An earthquake dataset's layer: the active dataset's, when it is one */
function quakeLayerOf(app) {
    const id = app.projectManager?.activeDatasetId;
    const ds = id && app.projectManager.getDataset(id);
    return ds?.dataMetadata?.colorQuantified ? vectorFeaturesLayerOf(app, id) : null;
}

/** Each uniform set of the volumes that have the effect */
function* shockwaveUniformSets(app) {
    for (const layer of volumeLayers(app)) yield* layer.effectUniforms(SHOCKWAVE_EFFECT, false);
}

/**
 * The animator's part: the revealed quakes of the active earthquake dataset
 * ripple through every volume that holds them, each in its own frame; a
 * volume no quake reaches does not take the effect.
 */
function shockwaveFeed(app) {
    let rippling = true; // clear once, then only after ripples were set
    return {
        setProgress(p) {
            const settings = shockwaveSettingsOf(app);
            const quakeLayer = quakeLayerOf(app);
            const catalog = quakeLayer?.renderer?.quakeCatalog;
            if (!catalog || !settings.enabled) {
                if (rippling) for (const u of shockwaveUniformSets(app)) u.quakeCount.value = 0;
                rippling = false;
                return;
            }
            const revealed = quakeLayer.revealAt(p);
            for (const layer of volumeLayers(app)) {
                const { data, count } = activeQuakes(catalog, revealed, layer.textureFrame());
                for (const u of layer.effectUniforms(SHOCKWAVE_EFFECT, count > 0)) {
                    applySettings(u, settings);
                    setQuakes(u, data, count);
                }
            }
            rippling = true;
        },
    };
}

typeRegistry.registerVolumeEffect({
    id: SHOCKWAVE_EFFECT,
    glsl: SHOCKWAVE_GLSL,
    apply: 'seismicShockwave',
    uniforms: shockwaveUniforms,
    dispose: disposeShockwave,
    timeline: {
        row: (app, mount) =>
            shockwaveRow(app, mount, {
                settings: shockwaveSettingsOf(app),
                changed: () => {
                    for (const u of shockwaveUniformSets(app)) applySettings(u, shockwaveSettingsOf(app));
                },
                off: () => {
                    for (const u of shockwaveUniformSets(app)) u.quakeCount.value = 0;
                },
            }),
        shows: (dataset) => dataset.dataSpec === DataSpec.GEO_TECTONIC && !!dataset.dataMetadata?.colorQuantified,
        feed: shockwaveFeed,
        // Saved under the key the timeline used to own
        state: () => ({ key: 'timelineState', serialize: rowSettings, deserialize: setRow }),
        spinoff: { key: 'shockwaves', settings: rowSettings },
    },
});
