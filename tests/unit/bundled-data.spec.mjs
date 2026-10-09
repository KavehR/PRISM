/**
 * The data shipped with PRISM is known by its source (src/app/BundledData.js):
 * a dataset is the bundled one when it is read from that file or layer.
 */
import { test, expect } from '@playwright/test';
import { BUNDLED, bundledDataset, isBundled } from '../../src/app/BundledData.js';

test('a bundled dataset is known by where it is read from', () => {
    const uu = { dataSource: { type: 'file', path: 'data/sat_world.bin', format: 'binary' } };
    const userBin = { dataSource: { type: 'file', path: 'sat_world.bin', format: 'binary' } };
    const gebco = { dataSource: { type: 'tiled', metadataPath: 'data/GEBCO_2024_metadata.json' } };
    const marble = { dataSource: { type: 'wms' }, wmsMetadata: { layerName: 'BlueMarble_ShadedRelief_Bathymetry' } };

    expect(isBundled(uu, 'uup07')).toBe(true);
    expect(isBundled(userBin, 'uup07')).toBe(false);
    expect(isBundled(gebco, 'gebco')).toBe(true);
    expect(isBundled(gebco, 'vgg')).toBe(false);
    expect(isBundled(marble, 'blueMarble')).toBe(true);
    expect(isBundled({}, 'blueMarble')).toBe(false);
    expect(isBundled(null, 'gebco')).toBe(false);
    expect(() => isBundled(uu, 'volume')).toThrow('No bundled data "volume"');

    const projectManager = { getAllDatasets: () => [userBin, uu, gebco] };
    expect(bundledDataset(projectManager, 'uup07')).toBe(uu);
    expect(bundledDataset(projectManager, 'yelkouan')).toBeNull();
    expect(Object.isFrozen(BUNDLED.gebco.dataSource)).toBe(true);
});
