/**
 * A fake OGC server for tests (Node side): page.route answers WMS GetMap
 * with a solid PNG, WFS GetFeature with GeoJSON points + a line, WCS
 * GetCoverage with a float32 TIFF and SOS GetObservation with WaterML 2.0,
 * plus sample datasets of each type in two disjoint areas (a, b).
 */
import zlib from 'node:zlib';

export const OGC = 'https://ogc.test';
export const AREA = { a: { lon: [2, 12], lat: [40, 46] }, b: { lon: [20, 30], lat: [40, 46] } };
export const BOX = [0, 32, 36, 50]; // view holding both areas

function pngChunk(type, data) {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([head, body, crc]);
}

/** Opaque single-colour RGBA PNG. */
function solidPng(size, [r, g, b]) {
    const row = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < size; x++) row.set([r, g, b, 255], 1 + x * 4);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0);
    ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', zlib.deflateSync(Buffer.concat(Array(size).fill(row)))),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

/** Uncompressed single-band float32 TIFF, not georeferenced. */
function float32Tiff(w, h, valueAt) {
    const SHORT = 3;
    const LONG = 4;
    const tags = [
        [256, SHORT, w],
        [257, SHORT, h],
        [258, SHORT, 32],
        [259, SHORT, 1],
        [262, SHORT, 1],
        [273, LONG, 0], // strip offset, set below
        [277, SHORT, 1],
        [278, SHORT, h],
        [279, LONG, w * h * 4],
        [284, SHORT, 1],
        [339, SHORT, 3], // IEEE float
    ];
    const dataOffset = 8 + 2 + tags.length * 12 + 4;
    tags[5][2] = dataOffset;
    const buf = Buffer.alloc(dataOffset + w * h * 4);
    buf.write('II', 0, 'ascii');
    buf.writeUInt16LE(42, 2);
    buf.writeUInt32LE(8, 4);
    buf.writeUInt16LE(tags.length, 8);
    tags.forEach(([tag, type, value], i) => {
        const o = 10 + i * 12;
        buf.writeUInt16LE(tag, o);
        buf.writeUInt16LE(type, o + 2);
        buf.writeUInt32LE(1, o + 4);
        if (type === SHORT) buf.writeUInt16LE(value, o + 8);
        else buf.writeUInt32LE(value, o + 8);
    });
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) buf.writeFloatLE(valueAt(x, y), dataOffset + (y * w + x) * 4);
    }
    return buf;
}

const STATIONS = {
    a: [
        { id: 'a1', name: 'A1', lon: 4, lat: 42 },
        { id: 'a2', name: 'A2', lon: 8, lat: 44 },
        { id: 'a3', name: 'A3', lon: 10, lat: 41 },
    ],
    b: [
        { id: 'b1', name: 'B1', lon: 22, lat: 42 },
        { id: 'b2', name: 'B2', lon: 26, lat: 44 },
        { id: 'b3', name: 'B3', lon: 28, lat: 41 },
    ],
};

function waterMl(stationId) {
    const point = (day, v) =>
        `<wml2:point><wml2:MeasurementTVP><wml2:time>2025-01-0${day}T00:00:00Z</wml2:time>` +
        `<wml2:value>${v}</wml2:value></wml2:MeasurementTVP></wml2:point>`;
    return (
        '<?xml version="1.0"?><sos:GetObservationResponse xmlns:sos="http://www.opengis.net/sos/2.0" ' +
        'xmlns:om="http://www.opengis.net/om/2.0" xmlns:wml2="http://www.opengis.net/waterml/2.0" ' +
        'xmlns:xlink="http://www.w3.org/1999/xlink"><sos:observationData><om:OM_Observation>' +
        `<om:featureOfInterest xlink:href="${stationId}"/><om:result><wml2:MeasurementTimeseries>` +
        `${point(1, 1.5)}${point(2, 3)}${point(3, 2.25)}` +
        '</wml2:MeasurementTimeseries></om:result></om:OM_Observation></sos:observationData>' +
        '</sos:GetObservationResponse>'
    );
}

function featureCollection(area) {
    const [w, e] = area.lon;
    const [s, n] = area.lat;
    const features = [];
    for (let i = 1; i <= 3; i++) {
        for (let j = 1; j <= 3; j++) {
            const coordinates = [w + ((e - w) * i) / 4, s + ((n - s) * j) / 4];
            features.push({ type: 'Feature', geometry: { type: 'Point', coordinates }, properties: {} });
        }
    }
    features.push({
        type: 'Feature',
        geometry: {
            type: 'LineString',
            coordinates: [
                [w + 1, s + 1],
                [e - 1, n - 1],
            ],
        },
        properties: {},
    });
    return { type: 'FeatureCollection', features };
}

const PNG = solidPng(16, [40, 160, 255]);
const TIFF = float32Tiff(16, 12, (x, y) => 10 + x * 5 + y * 3);

/** Answer every request to the fake server. */
export async function routeOgc(page) {
    await page.route(`${OGC}/**`, (route) => {
        const url = new URL(route.request().url());
        const q = (k) => url.searchParams.get(k);
        const ok = (body, type) =>
            route.fulfill({ body, headers: { 'Content-Type': type, 'Access-Control-Allow-Origin': '*' } });
        switch (url.pathname) {
            case '/wms':
                return ok(PNG, 'image/png');
            case '/wfs':
                return ok(JSON.stringify(featureCollection(AREA[q('TYPENAMES')])), 'application/json');
            case '/wcs':
                return ok(TIFF, 'image/tiff');
            case '/sos':
                return ok(waterMl(q('featureOfInterest')), 'application/xml');
        }
        return route.fulfill({ status: 404, body: '' });
    });
}

const bounds = (k) => ({ ...AREA[k], depth: [0, 0] });
const shown = (opacity) => ({ visible: true, projection: 'planar', opacity });

/** Dataset options per OGC type: a and b, in AREA.a and AREA.b. */
export const OGC_DATASETS = {
    wms: Object.fromEntries(
        ['a', 'b'].map((k) => [
            k,
            {
                name: `WMS ${k}`,
                dataSpec: 'wms',
                dataMetadata: { bounds: bounds(k) },
                wmsMetadata: {
                    serverUrl: `${OGC}/wms`,
                    layerName: k,
                    version: '1.3.0',
                    formats: ['image/png'],
                    tileMode: true,
                    // a: a layer with a time dimension
                    dimensions: k === 'a' ? { time: { values: ['2025-01-01'], default: '2025-01-01' } } : {},
                },
                visualization: shown(1),
            },
        ])
    ),
    wfs: Object.fromEntries(
        ['a', 'b'].map((k) => [
            k,
            {
                name: `WFS ${k}`,
                dataSpec: 'wfs',
                dataMetadata: { bounds: bounds(k) },
                wfsMetadata: {
                    serverUrl: `${OGC}/wfs`,
                    typeName: k,
                    version: '2.0.0',
                    outputFormats: ['application/json'],
                },
                visualization: shown(1),
            },
        ])
    ),
    wcs: Object.fromEntries(
        ['a', 'b'].map((k) => {
            const [west, east] = AREA[k].lon;
            const [south, north] = AREA[k].lat;
            return [
                k,
                {
                    name: `WCS ${k}`,
                    dataSpec: 'wcs',
                    dataMetadata: { bounds: bounds(k) },
                    wcsMetadata: {
                        serverUrl: `${OGC}/wcs`,
                        coverageId: k,
                        version: '2.0.1',
                        bbox: { west, east, south, north },
                    },
                    visualization: shown(0.95),
                },
            ];
        })
    ),
    sos: Object.fromEntries(
        ['a', 'b'].map((k) => {
            const lons = STATIONS[k].map((s) => s.lon);
            const lats = STATIONS[k].map((s) => s.lat);
            return [
                k,
                {
                    name: `SOS ${k}`,
                    dataSpec: 'sos',
                    dataMetadata: {
                        bounds: {
                            lon: [Math.min(...lons), Math.max(...lons)],
                            lat: [Math.min(...lats), Math.max(...lats)],
                        },
                    },
                    sosMetadata: {
                        serverUrl: `${OGC}/sos`,
                        offeringId: 'offering',
                        observedProperty: 'temperature',
                        responseFormats: ['http://www.opengis.net/waterml/2.0'],
                        stations: STATIONS[k].map((s) => ({ ...s, timeseries: [], uom: '' })),
                    },
                    visualization: shown(0.92),
                },
            ];
        })
    ),
};
