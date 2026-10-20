/**
 * WcsDescribeParser: a WCS 2.x DescribeCoverage read for an import — whether
 * the coverage is in latitude/longitude, its own axis names and its cell
 * size, from the grid's offset vectors whatever the grid's axis order
 * (GeoServer names them i j, Rasdaman Lat Lon).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const describe = ({ srs, labels, gridLabels, offsets }) => `<?xml version="1.0" encoding="UTF-8"?>
<wcs:CoverageDescriptions xmlns:wcs="http://www.opengis.net/wcs/2.0" xmlns:gml="http://www.opengis.net/gml/3.2">
  <wcs:CoverageDescription gml:id="c">
    <gml:boundedBy>
      <gml:Envelope srsName="${srs}" axisLabels="${labels}" srsDimension="${labels.split(' ').length}">
        <gml:lowerCorner>11.0 -70.5</gml:lowerCorner>
        <gml:upperCorner>90.0 43.0</gml:upperCorner>
      </gml:Envelope>
    </gml:boundedBy>
    <gml:domainSet>
      <gml:RectifiedGrid dimension="2" gml:id="g">
        <gml:limits><gml:GridEnvelope><gml:low>0 0</gml:low><gml:high>108959 75839</gml:high></gml:GridEnvelope></gml:limits>
        <gml:axisLabels>${gridLabels}</gml:axisLabels>
        ${offsets.map((o) => `<gml:offsetVector srsName="${srs}">${o}</gml:offsetVector>`).join('\n        ')}
      </gml:RectifiedGrid>
    </gml:domainSet>
  </wcs:CoverageDescription>
</wcs:CoverageDescriptions>`;

test('a DescribeCoverage gives the coverage’s axes, cell size and whether it is in latitude/longitude', async ({
    page,
}) => {
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    const xml = {
        geoserver: describe({
            srs: 'http://www.opengis.net/def/crs/EPSG/0/4326',
            labels: 'Lat Long',
            gridLabels: 'i j',
            offsets: ['0.0 0.0010416666666666667', '-0.0010416666666666667 0.0'],
        }),
        rasdaman: describe({
            srs: 'https://www.opengis.net/def/crs/EPSG/0/4326',
            labels: 'Lat Lon',
            gridLabels: 'Lat Lon',
            offsets: ['-0.0008333333333333301 0', '0 0.0008333333333333301'],
        }),
        projected: describe({
            srs: 'http://www.opengis.net/def/crs/EPSG/0/3035',
            labels: 'E N',
            gridLabels: 'i j',
            offsets: ['100 0', '0 -100'],
        }),
        withTime: describe({
            srs: 'https://www.opengis.net/def/crs-compound?1=AnsiDate&amp;2=EPSG/0/4326',
            labels: 'ansi Lat Lon',
            gridLabels: 'ansi Lat Lon',
            offsets: ['1 0 0', '0 -0.1 0', '0 0 0.1'],
        }),
    };
    const r = await page.evaluate(async (xml) => {
        const { parseCoverageGrid } = await import('../../src/data/parsers/wcs/WcsDescribeParser.js');
        return {
            ...Object.fromEntries(Object.entries(xml).map(([k, text]) => [k, parseCoverageGrid(text)])),
            notADescription: parseCoverageGrid('<ows:ExceptionReport xmlns:ows="http://www.opengis.net/ows/2.0"/>'),
        };
    }, xml);
    expect(r.geoserver).toEqual({
        latLon: true,
        axes: { lat: 'Lat', lon: 'Long' },
        spacing: { lat: 0.0010416666666666667, lon: 0.0010416666666666667 },
    });
    expect(r.rasdaman).toEqual({
        latLon: true,
        axes: { lat: 'Lat', lon: 'Lon' },
        spacing: { lat: 0.0008333333333333301, lon: 0.0008333333333333301 },
    });
    expect(r.projected).toEqual({ latLon: false });
    expect(r.withTime).toEqual({ latLon: false });
    expect(r.notADescription).toBeNull();
});
