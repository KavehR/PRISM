/**
 * WmtsCapabilitiesParser: a WMTS GetCapabilities read for an overlay of one
 * variable — its layer, GetTile's KVP address and the tile set on the WMS
 * overlay's own grid (EPSG:4326, matrix n = 2^(n+1) × 2^n tiles of 256 px),
 * as Copernicus Marine answers it.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const matrices = (n, size = 256, corner = '90.0 -180.0') =>
    Array.from(
        { length: n },
        (_, i) => `<TileMatrix><ows:Identifier>${i}</ows:Identifier><TopLeftCorner>${corner}</TopLeftCorner>
            <TileWidth>${size}</TileWidth><TileHeight>${size}</TileHeight>
            <MatrixWidth>${2 ** (i + 1)}</MatrixWidth><MatrixHeight>${2 ** i}</MatrixHeight></TileMatrix>`
    ).join('');

const layer = (variable, title, sets) => `<Layer queryable="1">
      <ows:Identifier>PRODUCT/DATASET/${variable}</ows:Identifier><ows:Title>${title}</ows:Title>
      <ows:WGS84BoundingBox><ows:LowerCorner>-17.29 30.19</ows:LowerCorner><ows:UpperCorner>36.29 45.98</ows:UpperCorner></ows:WGS84BoundingBox>
      <Style isDefault="true"><ows:Identifier>cmap:thermal</ows:Identifier></Style>
      <Format>image/png</Format>
      ${sets.map((s) => `<TileMatrixSetLink><TileMatrixSet>${s}</TileMatrixSet></TileMatrixSetLink>`).join('')}
    </Layer>`;

const caps = ({ getTile = 'KVP' } = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<Capabilities xmlns="http://www.opengis.net/wmts/1.0" xmlns:ows="http://www.opengis.net/ows/1.1" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.0.0">
  <ows:OperationsMetadata>
    <ows:Operation name="GetCapabilities"><ows:DCP><ows:HTTP><ows:Get xlink:href="https://wmts.example.test/teroWmts/PRODUCT/DATASET"/></ows:HTTP></ows:DCP></ows:Operation>
    <ows:Operation name="GetTile"><ows:DCP><ows:HTTP><ows:Get xlink:href="https://wmts.example.test/teroWmts"><ows:Constraint name="GetEncoding"><ows:AllowedValues><ows:Value>${getTile}</ows:Value></ows:AllowedValues></ows:Constraint></ows:Get></ows:HTTP></ows:DCP></ows:Operation>
  </ows:OperationsMetadata>
  <Contents>
    ${layer('bottomT', 'Sea floor potential temperature (bottomT)', ['EPSG:3857'])}
    ${layer('thetao', 'Sea temperature (thetao)', ['EPSG:3857', 'EPSG:4326@2x', 'EPSG:4326'])}
    <TileMatrixSet><ows:Identifier>EPSG:3857</ows:Identifier><ows:SupportedCRS>urn:ogc:def:crs:EPSG::3857</ows:SupportedCRS>${matrices(2, 256, '-20037508.34 20037508.34')}</TileMatrixSet>
    <TileMatrixSet><ows:Identifier>EPSG:4326@2x</ows:Identifier><ows:SupportedCRS>urn:ogc:def:crs:EPSG::4326</ows:SupportedCRS>${matrices(3, 512)}</TileMatrixSet>
    <TileMatrixSet><ows:Identifier>EPSG:4326</ows:Identifier><ows:SupportedCRS>urn:ogc:def:crs:EPSG::4326</ows:SupportedCRS>${matrices(3)}</TileMatrixSet>
  </Contents>
</Capabilities>`;

test('a WMTS capabilities gives the variable’s layer, its GetTile address and its tile set on the overlay grid', async ({
    page,
}) => {
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    const r = await page.evaluate(
        async ({ kvp, rest }) => {
            const { parseWmtsLayer } = await import('../../src/data/parsers/wmts/WmtsCapabilitiesParser.js');
            return {
                thetao: parseWmtsLayer(kvp, 'thetao'),
                // Its only tile set is Web Mercator
                bottomT: parseWmtsLayer(kvp, 'bottomT'),
                unknown: parseWmtsLayer(kvp, 'salinity'),
                noKvp: parseWmtsLayer(rest, 'thetao'),
                exception: parseWmtsLayer(
                    '<ows:ExceptionReport xmlns:ows="http://www.opengis.net/ows/1.1"/>',
                    'thetao'
                ),
            };
        },
        { kvp: caps(), rest: caps({ getTile: 'RESTful' }) }
    );
    expect(r.thetao).toEqual({
        endpoint: 'https://wmts.example.test/teroWmts',
        layer: 'PRODUCT/DATASET/thetao',
        title: 'Sea temperature (thetao)',
        format: 'image/png',
        matrixSet: 'EPSG:4326',
        matrices: ['0', '1', '2'],
        bbox: { west: -17.29, south: 30.19, east: 36.29, north: 45.98 },
    });
    expect(r.bottomT).toBeNull();
    expect(r.unknown).toBeNull();
    expect(r.noKvp).toBeNull();
    expect(r.exception).toBeNull();
});
