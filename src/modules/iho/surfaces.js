/**
 * IHO surfaces as 2-D fields: names, groups, icons, ramps and relief of the
 * IHO products. The core 2-D field type draws them.
 */
import { BATHY_STOPS } from './ramps.js';

/**
 * Dataset options of an S-102 bathymetric surface (depths, positive down).
 * @param {{name?: string, description?: string, dataSource: Object, localData?: Object, visible?: boolean}} opts
 */
export function s102Dataset({ name, description, dataSource, localData, visible = false }) {
    return {
        name: name || 'S-102 Bathymetry',
        dataSpec: '2d-field',
        dataSource,
        dataMetadata: {
            group: 'IHO S-102',
            description: description || '',
            unit: 'm',
            icon: { char: '⚓', color: '#4fc3f7' },
        },
        fieldMetadata: { relief: 'depth', gradientStops: BATHY_STOPS.map((s) => ({ ...s })) },
        visualization: { visible, opacity: 1 },
        ...(localData && { localData }),
    };
}
