/**
 * Marine Heat Waves module: the Data Analysis panel's Marine Heat Waves
 * section (MarineHeatwaveSection.js) for marine temperature sources — TS
 * stations, MEDSEA thetao — shown while one is selected. OFF until its
 * science is validated: no page imports it (detection NOT_ESTABLISHED).
 */
import { typeRegistry } from '../../types/TypeRegistry.js';
import { MarineHeatwaveSection, mhwEligibility } from './MarineHeatwaveSection.js';

export const MHW_SECTION = 'marine-heatwaves';

typeRegistry.registerAnalysisSection({
    id: MHW_SECTION,
    build: (panel, body) => new MarineHeatwaveSection(panel, body),
    applies: (panel) => mhwEligibility(panel.APP).applicable,
    refresh: (section) => section.resize(),
    playhead: (section, progress) => section.setPlayhead(progress),
    dispose: (section) => section.dispose(),
});
