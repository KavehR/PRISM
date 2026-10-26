/**
 * NCBI stood in for MetaCube's Geo markers (plugins/metacube/mc-ncbi-sites.js):
 * a test page never reaches NCBI's E-utilities. Without records no species
 * has a sample record with coordinates (no marker row); `records` gives a
 * species (its NCBI taxon id) its own, as esummary documents (biosample()).
 * @param {import('@playwright/test').Page} page
 * @param {Object<string, Object[]>} [records] - taxon id → documents
 * @returns {Promise<string[]>} The requests answered (their paths and queries), filled as they come
 */
export async function standInNcbi(page, records = {}) {
    const asked = [];
    await page.route('https://eutils.ncbi.nlm.nih.gov/**', (route) => {
        const url = new URL(route.request().url());
        asked.push(`${url.pathname.split('/').pop()}${url.search}`);
        const json = (body) => route.fulfill({ json: body, headers: { 'Access-Control-Allow-Origin': '*' } });
        if (url.pathname.endsWith('/esearch.fcgi')) {
            const id = (url.searchParams.get('term') || '').match(/txid(\d+)/)?.[1];
            const docs = records[id] || [];
            return json({ esearchresult: { count: String(docs.length), webenv: `standin-${id}`, querykey: '1' } });
        }
        if (url.pathname.endsWith('/esummary.fcgi')) {
            const id = (url.searchParams.get('WebEnv') || '').replace('standin-', '');
            const start = Number(url.searchParams.get('retstart')) || 0;
            const docs = (records[id] || []).slice(start, start + (Number(url.searchParams.get('retmax')) || 500));
            return json({
                result: Object.fromEntries([['uids', docs.map((d) => d.uid)], ...docs.map((d) => [d.uid, d])]),
            });
        }
        return route.fulfill({ status: 404, body: '' });
    });
    return asked;
}

/**
 * An esummary BioSample document: its uid and attributes, by harmonized name.
 * @param {number} uid
 * @param {Object<string, string>} attributes - e.g. {lat_lon: '43.12 N 6.52 E', depth: '5m'}
 * @param {string} [organism]
 */
export function biosample(uid, attributes, organism = 'Prochlorococcus marinus') {
    const xml = Object.entries(attributes)
        .map(([name, value]) => `<Attribute attribute_name="${name}" harmonized_name="${name}">${value}</Attribute>`)
        .join('');
    return {
        uid: String(uid),
        accession: `SAMN${uid}`,
        organism,
        sampledata: `<BioSample><Attributes>${xml}</Attributes></BioSample>`,
    };
}
