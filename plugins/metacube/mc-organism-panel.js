/**
 * MetaCube > Create > Organism: a PRISM window (dockable, a close button)
 * adding organisms to MetaCube's open project, one after another while it
 * stays open. "Load existing": one search box (suggestions from KEGG, NCBI,
 * OBIS and GBIF as you type, each marked with its sources) above NCBI's tree
 * of life, filled level by level ("Show siblings": a found organism's
 * relatives shown on the way down, else its line only); an organism picked
 * (a species or below), its KEGG genomes are offered: one brings its whole
 * metabolism, none its name and points only (mc-organism-sources.js).
 * "Blank organism": a name, its metabolisms to come. Its species' points come
 * on PRISM's map by themselves (mc-geo-markers.js).
 */
import { MC } from './MGS.2.state.js';
import {
    ROOTS,
    genomesOfSpecies,
    keggGenomes,
    keggTaxon,
    ncbiByName,
    ncbiChildren,
    ncbiOrganism,
    ncbiTaxa,
    nearestRelatives,
    recordCounts,
    resolveOrganism,
    suggest,
} from './mc-organism-sources.js';
import { makeDockable } from './mc-render-panel.js';

const SOURCE_LABELS = { kegg: 'KEGG', ncbi: 'NCBI', obis: 'OBIS', gbif: 'GBIF' };
// Ranks an organism is added at: species and below (NCBI's, OBIS's and GBIF's names), a KEGG genome
const ORGANISM_RANKS = new Set([
    'species',
    'subspecies',
    'strain',
    'varietas',
    'variety',
    'forma',
    'form',
    'forma specialis',
    'serotype',
    'serogroup',
    'biotype',
    'isolate',
    'genotype',
    'pathogroup',
    'morph',
    'genome',
]);
const ACCENT = '#80cbc4';
const INDENT = 12; // px per level of the tree
const RELATIVES_SHOWN = 30; // a species' nearest KEGG relatives listed at most

let panel = null;

/**
 * The window shown (made once).
 * @param {Object} app - PRISM's app, or MetaCube's page's (its dock manager)
 * @param {{add: Function}} options - add({name, organism, rows}) puts the organism in the project
 */
export function openOrganismPanel(app, { add }) {
    panel ??= new OrganismPanel(app, add);
    panel.show();
    return panel;
}

/** The window closed and gone (MetaCube unloaded) */
export function closeOrganismPanel() {
    panel?.dispose();
    panel = null;
}

class OrganismPanel {
    constructor(app, add) {
        this.app = app;
        this.add = add;
        this.visible = false;
        this.pick = null; // {name, rank, ncbi?, kegg?, obis?, gbif?, addable, genomes?}
        this._search = null; // AbortController of the suggestions under way
        this._walk = null; // of the tree's walk to a found organism

        this.panelId = 'mc-organism-panel';
        this.dockWidth = 380;
        this.dockHeight = 600;
        this.minWidth = 320;
        this.minHeight = 320;
        this._build();
        this.panelElement = this.panel;
        // Known to the dock, as MetaCube's other windows: dropped on an edge, it docks there
        makeDockable(this, app?.dockManager);
    }

    show() {
        this.panel.style.display = 'flex';
        this.visible = true;
        (this._mode === 'blank' ? this._nameInput : this._searchInput).focus();
    }

    hide() {
        this.panel.style.display = 'none';
        this.visible = false;
        this._closeSuggestions();
    }

    toggle() {
        if (this.visible) this.hide();
        else this.show();
    }

    dispose() {
        this._search?.abort();
        this._walk?.abort();
        // Out of the dock first: docked, its place given back
        this.hide();
        this.panel.remove();
    }

    // ── The window ────────────────────────────────────────────────────────────

    _build() {
        const panel = el('div', {
            id: this.panelId,
            className: 'prism-panel mc-organism-panel',
            style: `position: fixed; top: 90px; right: 30px; width: 360px; height: 600px;
                background: rgba(12, 12, 24, 0.95); border: 1px solid #2a2a44; border-radius: 6px;
                display: none; flex-direction: column; z-index: 1001; overflow: hidden;
                box-shadow: 0 6px 24px rgba(0, 0, 0, 0.5); font-family: 'Play', sans-serif; font-size: 13px; color: #ccc;`,
        });
        const header = el('div', {
            style: `display: flex; align-items: center; padding: 10px 14px; cursor: move;
                background: rgba(20, 20, 40, 0.9); border-bottom: 1px solid #2a2a44;`,
        });
        header.append(
            el('span', { textContent: 'Organism', style: `color: ${ACCENT}; font-size: 15px; font-weight: 600;` })
        );
        const close = el('span', {
            className: 'outliner-close-btn',
            textContent: '×',
            title: 'Close',
            style: 'color: #888; font-size: 18px; cursor: pointer; padding: 0 4px;',
        });
        close.addEventListener('click', () => this.hide());
        header.append(close);
        this.headerElement = header;

        // Its display left to the dock's minimize; the layout inside
        const body = el('div', { style: 'flex: 1; min-height: 0; overflow: hidden;' });
        const inner = el('div', {
            style: `display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; height: 100%;
                box-sizing: border-box;`,
        });
        inner.append(this._modeRow(), this._loadSection(), this._blankSection());
        body.append(inner);
        panel.append(header, body);
        document.body.appendChild(panel);
        this.panel = panel;
        this._setMode('load');
    }

    _modeRow() {
        const row = el('div', { style: 'display: flex; gap: 16px;' });
        this._modeInputs = {};
        for (const [mode, text] of [
            ['load', 'Load existing'],
            ['blank', 'Blank organism'],
        ]) {
            const label = el('label', { style: 'display: flex; align-items: center; gap: 6px; cursor: pointer;' });
            const input = el('input', { type: 'radio', name: 'mc-organism-mode', value: mode });
            input.addEventListener('change', () => this._setMode(mode));
            this._modeInputs[mode] = input;
            label.append(input, document.createTextNode(text));
            row.append(label);
        }
        return row;
    }

    _setMode(mode) {
        this._mode = mode;
        this._modeInputs[mode].checked = true;
        this._loadEl.style.display = mode === 'load' ? 'flex' : 'none';
        this._blankEl.style.display = mode === 'blank' ? 'flex' : 'none';
        this._closeSuggestions();
    }

    _loadSection() {
        const section = el('div', {
            style: 'display: flex; flex-direction: column; gap: 8px; flex: 1; min-height: 0;',
        });
        const searchBox = el('div', { style: 'position: relative;' });
        this._searchInput = el('input', {
            type: 'search',
            placeholder: 'Search: a name, or a KEGG code (pmm)…',
            ariaLabel: 'Search an organism',
            style: inputStyle,
        });
        this._suggestions = el('div', {
            className: 'mc-organism-suggestions',
            style: `position: absolute; top: 100%; left: 0; right: 0; z-index: 2; display: none; max-height: 260px;
                overflow-y: auto; background: #14142a; border: 1px solid #33335a; border-radius: 0 0 4px 4px;`,
        });
        let timer = null;
        this._searchInput.addEventListener('input', () => {
            clearTimeout(timer);
            timer = setTimeout(() => this._suggest(this._searchInput.value), 300);
        });
        this._searchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') this._closeSuggestions();
            if (e.key === 'Enter') this._suggestions.querySelector('.mc-organism-suggestion')?.click();
        });
        searchBox.append(this._searchInput, this._suggestions);

        const siblings = el('label', { style: 'display: flex; align-items: center; gap: 6px; color: #999;' });
        this._siblings = el('input', { type: 'checkbox', checked: true });
        siblings.append(this._siblings, document.createTextNode('Show siblings'));

        this._tree = el('div', {
            className: 'mc-organism-tree',
            style: `flex: 1; min-height: 120px; overflow: auto; border: 1px solid #2a2a44; border-radius: 4px;
                padding: 4px 0; background: rgba(0, 0, 0, 0.25);`,
        });
        for (const root of ROOTS) this._tree.append(this._treeNode(root, 0));

        this._pickEl = el('div', {
            className: 'mc-organism-pick',
            style: 'display: flex; flex-direction: column; gap: 6px; border-top: 1px solid #2a2a44; padding-top: 8px;',
        });
        this._addButton = el('button', {
            className: 'mc-organism-add',
            textContent: 'Add organism',
            style: `${buttonStyle} white-space: nowrap; overflow: hidden; text-overflow: ellipsis;`,
        });
        this._addButton.addEventListener('click', () => this._addPicked());
        this._status = el('div', {
            className: 'mc-organism-status',
            style: 'min-height: 16px; color: #999; font-size: 12px;',
        });
        this._showPick(null);

        section.append(searchBox, siblings, this._tree, this._pickEl, this._addButton, this._status);
        this._loadEl = section;
        return section;
    }

    _blankSection() {
        const section = el('div', { style: 'display: flex; flex-direction: column; gap: 8px;' });
        section.append(
            el('div', {
                textContent: 'A new organism of your own: its name now, its metabolisms later.',
                style: 'color: #999; font-size: 12px;',
            })
        );
        this._nameInput = el('input', {
            type: 'text',
            placeholder: 'Name',
            ariaLabel: 'Organism name',
            style: inputStyle,
        });
        const button = el('button', {
            className: 'mc-organism-add-blank',
            textContent: 'Add organism',
            style: buttonStyle,
        });
        const status = el('div', { style: 'min-height: 16px; color: #999; font-size: 12px;' });
        const addBlank = () => {
            const name = this._nameInput.value.trim();
            if (!name) return say(status, 'Give it a name first.', true);
            if (inProject({ name })) return say(status, `${name} is already in the project.`, true);
            this.add({ name });
            this._nameInput.value = '';
            say(status, `Added ${name}.`);
        };
        button.addEventListener('click', addBlank);
        this._nameInput.addEventListener('keydown', (e) => e.key === 'Enter' && addBlank());
        section.append(this._nameInput, button, status);
        this._blankEl = section;
        return section;
    }

    // ── Search ────────────────────────────────────────────────────────────────

    async _suggest(term) {
        this._search?.abort();
        if (term.trim().length < 2) return this._closeSuggestions();
        const search = (this._search = new AbortController());
        this._suggestions.replaceChildren(el('div', { textContent: 'Searching…', style: suggestionStyle }));
        this._suggestions.style.display = 'block';
        const hits = await suggest(term, { signal: search.signal });
        if (search.signal.aborted) return;
        if (!hits.length) {
            this._suggestions.replaceChildren(
                el('div', { textContent: 'No organism by that name.', style: suggestionStyle })
            );
            return;
        }
        this._suggestions.replaceChildren(...hits.map((hit) => this._suggestion(hit)));
    }

    _suggestion(hit) {
        const item = el('div', { className: 'mc-organism-suggestion', style: `${suggestionStyle} cursor: pointer;` });
        item.append(el('span', { textContent: hit.name, style: 'color: #ddd;' }));
        if (hit.rank) item.append(el('span', { textContent: ` ${hit.rank}`, style: 'color: #777;' }));
        const badges = el('span', { style: 'float: right;' });
        for (const source of ['kegg', 'ncbi', 'obis', 'gbif']) if (hit[source]) badges.append(badge(source));
        item.append(badges);
        item.addEventListener('mouseenter', () => (item.style.background = '#22224a'));
        item.addEventListener('mouseleave', () => (item.style.background = ''));
        item.addEventListener('click', () => {
            this._closeSuggestions();
            this._searchInput.value = hit.name;
            this._pickHit(hit);
        });
        return item;
    }

    _closeSuggestions() {
        this._search?.abort();
        if (this._suggestions) this._suggestions.style.display = 'none';
    }

    /** A suggestion picked: found in NCBI's tree when NCBI knows it, offered for adding */
    async _pickHit(hit) {
        // NCBI's taxon: its own, a KEGG genome's entry's, or the one of that name (OBIS, GBIF)
        const token = (this._picking = {});
        this._showPick({ name: hit.name, rank: hit.rank, loading: true });
        const id =
            hit.ncbi?.id ??
            (hit.kegg
                ? await keggTaxon(hit.kegg.code).catch(() => null)
                : (await ncbiByName(hit.name).catch(() => null))?.id);
        if (this._picking !== token) return;
        if (id) {
            this._walkTo(id);
            return this._pickNcbi(id, hit);
        }
        const genome = hit.kegg ?? null;
        const pick = {
            name: hit.name,
            rank: hit.rank,
            kegg: genome,
            obis: hit.obis,
            gbif: hit.gbif,
            addable: !!genome || ORGANISM_RANKS.has(hit.rank),
            genomes: genome ? [genome] : [],
        };
        this._showPick(pick);
        // What OBIS and GBIF hold of it (NCBI: nothing under that name)
        if (!pick.addable) return;
        pick.counts = await recordCounts({ name: hit.name });
        if (this._picking === token) this._sourcesEl.textContent = holdings(pick);
    }

    /** An NCBI taxon picked (the tree or a suggestion): its report, its species' KEGG genomes */
    async _pickNcbi(id, hit = null) {
        const token = (this._picking = {});
        this._showPick({ name: hit?.name ?? 'Reading NCBI…', rank: '', loading: true });
        try {
            const report = await ncbiOrganism(id);
            if (this._picking !== token) return;
            const own = hit?.kegg ? [hit.kegg] : [];
            const pick = {
                name: report.taxon.name,
                rank: report.taxon.rank,
                ncbi: { id },
                obis: hit?.obis,
                gbif: hit?.gbif,
                addable: !!report.species || !!hit?.kegg,
                genomes: own,
                genome: hit?.kegg ?? null,
            };
            // Above species: said at once; a species: its KEGG genomes (KEGG's list read once, then kept),
            // none of its own: its nearest relatives in KEGG; what each source holds of it, as it comes
            if (!pick.addable || !report.species) return this._showPick(pick);
            this._showPick({ ...pick, loadingGenomes: true });
            const species = report.species;
            const counts = recordCounts({ ncbiSpeciesId: species.id, name: species.name });
            const genomes = await keggGenomes().catch(() => []);
            if (this._picking !== token) return;
            const ofSpecies = genomesOfSpecies(genomes, species.name);
            pick.genomes = [...own, ...ofSpecies.filter((g) => g.code !== hit?.kegg?.code)];
            if (!pick.genomes.length) pick.relatives = await nearestRelatives(report.classification).catch(() => null);
            if (this._picking !== token) return;
            this._showPick(pick);
            pick.counts = await counts;
            if (this._picking === token) this._sourcesEl.textContent = holdings(pick);
        } catch (err) {
            if (this._picking !== token) return;
            this._showPick(null);
            say(this._status, `NCBI did not answer: ${err.message}`, true);
        }
    }

    _showPick(pick) {
        this.pick = pick;
        this._pickEl.replaceChildren();
        say(this._status, '');
        this._offerAdd();
        if (!pick) {
            this._pickEl.append(
                el('div', {
                    textContent:
                        'Search an organism, or open the tree (▸) and click a species or a strain (＋), or pick a KEGG genome.',
                    style: 'color: #777; font-size: 12px;',
                })
            );
            return;
        }
        const title = el('div');
        title.append(el('span', { textContent: pick.name, style: 'color: #eee; font-weight: 600;' }));
        if (pick.rank) title.append(el('span', { textContent: ` ${pick.rank}`, style: 'color: #777;' }));
        this._pickEl.append(title);
        if (pick.loading) return;
        if (!pick.addable) {
            this._pickEl.append(
                el('div', {
                    className: 'mc-organism-hint',
                    textContent: `${pick.name} is a ${pick.rank || 'group'}: open it (▸) and click one of its species to add it.`,
                    style: `color: ${ACCENT}; font-size: 12px;`,
                })
            );
            return;
        }
        if (pick.loadingGenomes) {
            this._pickEl.append(
                el('div', { textContent: "Reading KEGG's genomes…", style: 'color: #999; font-size: 12px;' })
            );
            return;
        }
        // What each source holds of it (filled in once they answer)
        this._sourcesEl = el('div', {
            className: 'mc-organism-sources',
            textContent: holdings(pick),
            style: 'color: #999; font-size: 12px;',
        });
        this._pickEl.append(this._sourcesEl);
        const genomes = pick.genomes || [];
        const list = el('div', {
            className: 'mc-organism-genomes',
            style: 'display: flex; flex-direction: column; gap: 3px; max-height: 130px; overflow-y: auto;',
        });
        list.append(
            el('div', { textContent: 'Its metabolism, from a KEGG genome:', style: 'color: #999; font-size: 12px;' })
        );
        const choice = (value, text) => {
            const label = el('label', { style: 'display: flex; align-items: center; gap: 6px; cursor: pointer;' });
            const input = el('input', { type: 'radio', name: 'mc-organism-genome', value });
            input.addEventListener('change', () => {
                pick.genome = genomes.find((g) => g.code === value) ?? null;
                this._offerAdd();
            });
            label.append(input, document.createTextNode(text));
            list.append(label);
            return input;
        };
        const none = choice(
            '',
            genomes.length ? 'None: its name and points only' : 'None in KEGG: its name and points only'
        );
        const inputs = genomes.map((g) => [g, choice(g.code, `${g.code} — ${g.name}`)]);
        const chosen = pick.genome ?? (pick.kegg && genomes.find((g) => g.code === pick.kegg.code)) ?? null;
        pick.genome = chosen;
        (inputs.find(([g]) => g === chosen)?.[1] ?? none).checked = true;
        this._pickEl.append(list);
        if (!genomes.length && pick.relatives !== undefined) this._pickEl.append(this._relatives(pick.relatives));
        this._offerAdd();
        // The tree shorter now: its picked row kept in view
        this._tree.querySelector('[data-selected]')?.scrollIntoView({ block: 'nearest' });
    }

    /** A species' nearest relatives with a KEGG genome, each added as its own organism */
    _relatives(relatives) {
        const box = el('div', {
            className: 'mc-organism-relatives',
            style: 'display: flex; flex-direction: column; gap: 3px; max-height: 130px; overflow-y: auto;',
        });
        if (!relatives) {
            box.append(
                el('div', { textContent: 'No KEGG genome within its class.', style: 'color: #999; font-size: 12px;' })
            );
            return box;
        }
        const { rank, name, genomes } = relatives;
        box.append(
            el('div', {
                textContent: `Nearest in KEGG, its ${rank} ${name}: each added as its own organism.`,
                style: `color: ${ACCENT}; font-size: 12px;`,
            })
        );
        for (const genome of genomes.slice(0, RELATIVES_SHOWN)) {
            const line = el('div', { style: 'display: flex; align-items: center; gap: 6px;' });
            const add = el('button', {
                className: 'mc-organism-add-relative',
                textContent: 'Add',
                title: `Add ${genome.name}, with its metabolism, as its own organism`,
                style: `${buttonStyle} padding: 1px 8px; font-size: 12px; flex: none;`,
            });
            add.addEventListener('click', () => this._addTarget({ name: genome.name, kegg: genome }));
            line.append(add, el('span', { textContent: `${genome.code} — ${genome.name}` }));
            box.append(line);
        }
        if (genomes.length > RELATIVES_SHOWN) {
            box.append(
                el('div', {
                    textContent: `… and ${genomes.length - RELATIVES_SHOWN} more: search them by name`,
                    style: 'color: #777; font-size: 12px;',
                })
            );
        }
        return box;
    }

    /** The Add button for the pick: what it adds, else greyed with the reason (its tooltip) */
    _offerAdd() {
        const pick = this.pick;
        if (!pick) return this._setAdd(null, 'Pick a species, a strain or a KEGG genome first');
        if (pick.loading) return this._setAdd(null, 'Reading NCBI…');
        if (!pick.addable) return this._setAdd(null, `A ${pick.rank || 'group'} is not added: pick one of its species`);
        if (pick.loadingGenomes) return this._setAdd(null, "Reading KEGG's genomes…");
        this._setAdd(`Add ${pick.genome?.name ?? pick.name}`);
    }

    _setAdd(label, reason = '') {
        const button = this._addButton;
        button.disabled = !label;
        button.textContent = label || 'Add organism';
        button.title = label || reason;
        button.style.opacity = label ? '1' : '0.45';
        button.style.cursor = label ? 'pointer' : 'not-allowed';
    }

    _addPicked() {
        const pick = this.pick;
        if (!pick?.addable) return;
        const genome = pick.genome;
        // A KEGG genome picked: the organism is that genome (its own taxon), else the taxon picked
        return this._addTarget(
            genome
                ? { name: genome.name, kegg: genome, obis: pick.obis, gbif: pick.gbif }
                : { name: pick.name, ncbi: pick.ncbi, obis: pick.obis, gbif: pick.gbif }
        );
    }

    /** An organism into the project: a KEGG genome (with its metabolism) or a taxon, once */
    async _addTarget(target) {
        const genome = target.kegg ?? null;
        if (inProject({ name: target.name, kegg: genome?.code, ncbi: genome ? null : target.ncbi?.id })) {
            return say(this._status, `${target.name} is already in the project.`, true);
        }
        this._setAdd(null, 'Adding…');
        say(this._status, genome ? `Reading ${genome.code}'s metabolism from KEGG…` : `Adding ${target.name}…`);
        try {
            const { name, organism, rows } = await resolveOrganism(target);
            this.add({ name, organism, rows });
            const reactions = new Set(rows.map((r) => r[2])).size;
            const words = `${reactions} reaction${reactions > 1 ? 's' : ''}`;
            say(this._status, rows.length ? `Added ${name}: ${words}.` : `Added ${name}.`);
        } catch (err) {
            say(this._status, `Not added: ${err.message}`, true);
        } finally {
            this._offerAdd();
        }
    }

    // ── NCBI's tree ───────────────────────────────────────────────────────────

    /**
     * A taxon's row and its children's place (filled when it opens); a ＋ when it can be added.
     * @param {boolean} [belowSpecies] - Its parent is a species or below
     */
    _treeNode(taxon, depth, belowSpecies = false) {
        const node = el('div', { className: 'mc-organism-node' });
        node.dataset.taxid = String(taxon.id);
        const row = el('div', {
            style: `display: flex; align-items: center; gap: 4px; padding: 1px 6px 1px ${6 + depth * INDENT}px;
                white-space: nowrap; cursor: pointer;`,
        });
        const toggle = el('span', { textContent: '▸', style: 'width: 12px; color: #888; flex: none;' });
        const name = el('span', { textContent: taxon.name, style: 'color: #ccc;' });
        const rank = el('span', {
            textContent: taxon.rank ? ` ${taxon.rank}` : '',
            style: 'color: #666; font-size: 11px;',
        });
        row.append(toggle, name, rank);
        const addable = belowSpecies || ORGANISM_RANKS.has(taxon.rank);
        if (addable) {
            row.append(
                el('span', {
                    className: 'mc-organism-addable',
                    textContent: '＋',
                    title: 'Can be added: click it, then Add',
                    style: `color: ${ACCENT}; flex: none; font-size: 12px; margin-left: 2px;`,
                })
            );
        }
        const children = el('div', { style: 'display: none;' });
        node.append(row, children);
        const state = { taxon, depth, node, row, toggle, children, addable, open: false, loaded: false };
        node._state = state;
        if (Array.isArray(taxon.children) && !taxon.children.length) toggle.textContent = '';
        toggle.addEventListener('click', (e) => {
            e.stopPropagation();
            this._openNode(state, !state.open);
        });
        row.addEventListener('click', () => {
            this._select(state);
            this._pickNcbi(taxon.id);
        });
        row.addEventListener('dblclick', () => this._openNode(state, !state.open));
        return node;
    }

    _select(state) {
        for (const row of this._tree.querySelectorAll('[data-selected]')) {
            row.style.background = '';
            delete row.dataset.selected;
        }
        state.row.style.background = '#22224a';
        state.row.dataset.selected = '1';
        state.row.scrollIntoView({ block: 'nearest' });
        // Its name's start in view, however deep
        this._tree.scrollLeft = Math.max(0, state.depth * INDENT - 24);
    }

    /**
     * A node opened (its children read once) or closed.
     * @param {Object[]} [only] - Taxa shown instead of all its children (a line without siblings)
     */
    async _openNode(state, open, only = null) {
        state.open = open;
        state.toggle.textContent = open ? '▾' : '▸';
        state.children.style.display = open ? 'block' : 'none';
        if (!open || (state.loaded && !only)) return;
        state.children.replaceChildren(
            el('div', {
                textContent: 'Reading NCBI…',
                style: `color: #777; padding-left: ${20 + state.depth * INDENT}px;`,
            })
        );
        try {
            const { taxa, more } = only ? { taxa: only, more: 0 } : await ncbiChildren(state.taxon);
            state.children.replaceChildren(...taxa.map((t) => this._treeNode(t, state.depth + 1, state.addable)));
            if (more) {
                state.children.append(
                    el('div', {
                        textContent: `… and ${more} more: search them by name`,
                        style: `color: #777; padding-left: ${20 + state.depth * INDENT}px;`,
                    })
                );
            }
            if (!taxa.length) state.toggle.textContent = '';
            state.loaded = !only;
        } catch (err) {
            state.children.replaceChildren(
                el('div', { textContent: `NCBI did not answer: ${err.message}`, style: 'color: #e57373;' })
            );
        }
    }

    /** The tree opened down to a taxon (its relatives on the way, with Show siblings), the taxon selected */
    async _walkTo(id) {
        this._walk?.abort();
        const walk = (this._walk = new AbortController());
        try {
            const { lineage } = await ncbiOrganism(id, walk.signal);
            const line = [...lineage.filter(Number.isFinite), id];
            let level = this._tree;
            let state = null;
            const start = line.findIndex((t) => ROOTS.some((r) => r.id === t));
            if (start < 0) return;
            for (const taxid of line.slice(start)) {
                if (walk.signal.aborted) return;
                let node = [...level.children].find((n) => n.dataset?.taxid === String(taxid));
                if (!node && state) {
                    // Past the level's shown children, or Show siblings off: the line's own taxon
                    const [taxon] = await ncbiTaxa([taxid], walk.signal);
                    if (!taxon) return;
                    if (this._siblings.checked && state.loaded)
                        state.children.append(this._treeNode(taxon, state.depth + 1, state.addable));
                    else await this._openNode(state, true, [taxon]);
                    node = [...level.children].find((n) => n.dataset?.taxid === String(taxid));
                }
                if (!node) return;
                state = node._state;
                if (taxid === id) break;
                if (this._siblings.checked) await this._openNode(state, true);
                else {
                    state.open = true;
                    state.toggle.textContent = '▾';
                    state.children.style.display = 'block';
                    state.children.replaceChildren();
                    state.loaded = false;
                }
                level = state.children;
            }
            if (state && !walk.signal.aborted) this._select(state);
        } catch (err) {
            if (!walk.signal.aborted) console.warn(`[Organisms] NCBI tree: ${err.message}`);
        }
    }
}

/** "KEGG: 12 genomes · NCBI: 184 samples · OBIS: 2,939 records · GBIF: 2,611 records" (the last three once they answer) */
function holdings(pick) {
    const n = (count, unit) =>
        count === null
            ? 'no answer'
            : count
              ? `${count.toLocaleString('en-US')} ${unit}${count > 1 ? 's' : ''}`
              : 'none';
    const genomes = pick.genomes?.length || 0;
    const kegg = `KEGG: ${genomes ? n(genomes, 'genome') : 'no genome'}`;
    const c = pick.counts;
    if (!c) return `${kegg} · NCBI, OBIS, GBIF: reading…`;
    return [kegg, `NCBI: ${n(c.ncbi, 'sample')}`, `OBIS: ${n(c.obis, 'record')}`, `GBIF: ${n(c.gbif, 'record')}`].join(
        ' · '
    );
}

/** Whether the open project has this organism already: the same KEGG genome, NCBI taxon or name */
function inProject({ name, kegg = null, ncbi = null }) {
    for (const child of MC.data.currentProject?.children || []) {
        const sample = child.children?.[0];
        const organism = sample?.organism;
        if (kegg && organism?.kegg === kegg) return true;
        if (ncbi && !organism?.kegg && organism?.ncbiTaxon?.id === ncbi) return true;
        if ((sample?.name ?? child.title) === name) return true;
    }
    return false;
}

function badge(source) {
    return el('span', {
        className: `mc-organism-badge mc-organism-badge-${source}`,
        textContent: SOURCE_LABELS[source],
        style: `margin-left: 4px; padding: 0 4px; border: 1px solid #44446a; border-radius: 3px; font-size: 10px; color: ${ACCENT};`,
    });
}

function say(status, text, error = false) {
    status.textContent = text;
    status.style.color = error ? '#e57373' : '#999';
}

function el(tag, props = {}) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (key === 'style') node.style.cssText = value;
        else if (key === 'ariaLabel') node.setAttribute('aria-label', value);
        else node[key] = value;
    }
    return node;
}

const inputStyle = `width: 100%; box-sizing: border-box; padding: 6px 8px; background: #0e0e1e; color: #ddd;
    border: 1px solid #33335a; border-radius: 4px; font-family: inherit; font-size: 13px;`;
const buttonStyle = `padding: 6px 12px; background: #1e2a3a; color: ${ACCENT}; border: 1px solid #2e4a5a;
    border-radius: 4px; cursor: pointer; font-family: inherit; font-size: 13px;`;
const suggestionStyle = 'padding: 5px 8px; border-bottom: 1px solid #222244; font-size: 12px;';
