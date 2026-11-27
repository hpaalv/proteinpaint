/**
 * State of the data workspace: the open dataset, the filters applied to it, the
 * selection shared by every chart and 3D cell, and the panels being composed.
 *
 * Selection is by row id and lives here rather than in a chart, which is what makes
 * clicking a point in one chart highlight the same design everywhere and load its
 * structure in the panel's 3D cells.
 */

import { create } from 'zustand';
import type { Column, Dataset, DatasetRow, Filter } from '@/dataset/types';
import { applyFilters, essentialColumns } from '@/dataset/types';
import { loadDataset, MAX_CATEGORIES } from '@/dataset/load';
import { platform, type DatasetScan } from '@/platform/bridge';
import { emptyPanel, findSlot, newId, RADAR_PREF_KEYS, type Cell, type CellContent, type ChartSpec, type Panel, type RadarPrefs, type StructureCellSpec } from '@/panels/types';
import { DEFAULT_STRUCTURE_CELL } from '@/panels/types';
import { toast, useApp } from './app';
import { BACKBONE_3D_KEY, computeRanking, DEFAULT_RANKING, type RankingResult, type RankingSpec, type RankTerm } from '@/dataset/ranking';
import type { BackboneResult } from '@/dataset/backbones';

export interface DataState {
    dataset: Dataset | null;
    /** Scan of the folder, kept so another table can be loaded without re-picking. */
    scan: DatasetScan | null;
    otherTables: string[];
    loading: boolean;
    error: string | null;

    filters: Filter[];
    /** Row ids selected; empty means "all", and charts stop dimming. */
    selection: Set<string>;
    /** Row under the cursor, for cross-chart highlight. */
    hovered: string | null;
    /** Row whose structure the 3D cells follow (the last one clicked). */
    focused: string | null;
    /**
     * Design each "follows the selection" 3D cell shows, by cell id. With two or more
     * such cells a click goes to one of them (`structureTarget`), so each can hold a
     * different design; a cell absent here shows `focused`.
     */
    cellRows: Record<string, string>;
    /** The 3D cell the next clicked design opens in: the last one the user picked. */
    structureTarget: string | null;
    /** Filters the user added to the short list in the sidebar, by column key. */
    extraFilters: string[];
    /** Filter blocks of the sidebar (by tool): collapsed, or showing all their metrics. */
    filterBlocks: Record<string, { closed?: boolean; all?: boolean }>;
    /** What a click in each 3D cell does — browsing state, not part of the figure. */
    cellPointer: Record<string, 'select' | 'explore'>;

    panels: Panel[];
    activePanelId: string | null;
    /** Cell being edited in the inspector. */
    activeCellId: string | null;
    /** Designs marked as chosen while reviewing, in the order they were picked. */
    chosen: string[];
    /** Table drawer under the panel. */
    tableOpen: boolean;
    tableHeight: number;
    /** Column shown in the table's extra numeric column list. */
    tableSort: { key: string; dir: 'asc' | 'desc' } | null;
    /** An export is rendering; the button shows a spinner. */
    exporting: boolean;
    /** Progress of reading the structures to group the backbones (`detectBackbones`). */
    backboneScan: { done: number; total: number } | null;
    /**
     * The radar of the design panels — metrics, directions, scale — as last edited in any
     * of them. Every design panel shares it, and the next one opens with it; it goes in
     * the session file and survives opening another folder (unknown metrics are skipped).
     */
    designRadar: RadarPrefs | null;
    /**
     * How the designs that pass the filters are ranked: columns, weights, directions.
     * One per session (saved with it, undoable); columns the open table lacks are skipped.
     */
    ranking: RankingSpec;
}

export const useData = create<DataState>(() => ({
    dataset: null,
    scan: null,
    otherTables: [],
    loading: false,
    error: null,
    filters: [],
    selection: new Set(),
    hovered: null,
    focused: null,
    cellRows: {},
    structureTarget: null,
    cellPointer: {},
    extraFilters: [],
    filterBlocks: {},
    panels: [],
    activePanelId: null,
    activeCellId: null,
    chosen: [],
    tableOpen: true,
    tableHeight: 240,
    tableSort: null,
    exporting: false,
    backboneScan: null,
    designRadar: null,
    ranking: DEFAULT_RANKING,
}));

// ---------------------------------------------------------------------------
// Derived
// ---------------------------------------------------------------------------

/** Rows after the global filters and the active panel's scope — what every chart draws. */
export function filteredRows(state: DataState = useData.getState()): DatasetRow[] {
    if (!state.dataset) return [];
    return scopeRows(applyFilters(state.dataset.rows, state.filters, state.dataset.idKey), state);
}

/** A "chosen" panel narrows everything shown to the chosen designs. */
export function scopeRows(rows: DatasetRow[], state: DataState = useData.getState()): DatasetRow[] {
    const panel = state.panels.find((p) => p.id === state.activePanelId);
    if (panel?.scope !== 'chosen') return rows;
    const chosen = new Set(state.chosen);
    return rows.filter((r) => chosen.has(r.id));
}

/** A chart pinned to one design: what makes a panel a design panel (radar now, profile in older sessions). */
export function isDesignChart(chart: ChartSpec): boolean {
    return (chart.type === 'radar' || chart.type === 'profile') && Boolean(chart.rowId);
}

/** The design the star in the top bar acts on: the one a design panel is about, else the single selected one. */
export function currentDesign(s: DataState = useData.getState()): string | null {
    const panel = s.panels.find((p) => p.id === s.activePanelId);
    for (const c of panel?.cells ?? []) if (c.content.kind === 'chart' && isDesignChart(c.content.chart)) return c.content.chart.rowId!;
    return s.selection.size === 1 ? s.selection.values().next().value! : null;
}

export function setBlockUi(id: string, patch: { closed?: boolean; all?: boolean }): void {
    useData.setState((s) => ({ filterBlocks: { ...s.filterBlocks, [id]: { ...s.filterBlocks[id], ...patch } } }));
}

export function toggleChosen(id: string): void {
    useData.setState((s) => ({ chosen: s.chosen.includes(id) ? s.chosen.filter((x) => x !== id) : [...s.chosen, id] }));
}

/**
 * The chosen designs as a panel of their own: the same comparison by protocol, with the
 * points on (there are few) and parallel coordinates for the overall shape of the set.
 * Reopening it returns to the existing one.
 */
export function openChosenPanel(): void {
    const { dataset, panels, chosen } = useData.getState();
    if (!dataset) return;
    if (chosen.length === 0) return toast('Nenhum design escolhido ainda: marque-os com a estrela.', 'info');
    const existing = panels.find((p) => p.scope === 'chosen');
    if (existing) return selectPanel(existing.id);
    const panel = dataset.groupKey ? comparisonPanel(dataset, dataset.groupKey) : starterPanel(dataset);
    panel.title = 'Escolhidos';
    panel.scope = 'chosen';
    panel.theme = activePanel()?.theme ?? panel.theme;
    const metrics = essentialColumns(dataset, 10)
        .filter((c) => c.kind === 'number')
        .map((c) => c.key);
    panel.cells = panel.cells.map((c) => {
        if (c.content.kind !== 'chart') return c;
        const chart = c.content.chart;
        if (chart.type === 'violin') return { ...c, content: { kind: 'chart', chart: { ...chart, showPoints: true } } };
        // The histogram of the comparison gives way to the profile of the whole set.
        if (chart.type === 'histogram') return { ...c, content: { kind: 'chart', chart: { type: 'parallel', title: 'Métricas principais', columns: metrics.slice(0, 6), color: dataset.groupKey ?? undefined, showLegend: true } as ChartSpec } };
        return c;
    });
    useData.setState((s) => ({ panels: [...s.panels, panel], activePanelId: panel.id, activeCellId: null }));
}

export function activePanel(state: DataState = useData.getState()): Panel | null {
    return state.panels.find((p) => p.id === state.activePanelId) ?? null;
}

export function activeCell(state: DataState = useData.getState()): Cell | null {
    const panel = activePanel(state);
    return panel?.cells.find((c) => c.id === state.activeCellId) ?? null;
}

export function rowById(id: string | null): DatasetRow | null {
    if (!id) return null;
    return useData.getState().dataset?.rows.find((r) => r.id === id) ?? null;
}

// ---------------------------------------------------------------------------
// Opening a dataset
// ---------------------------------------------------------------------------

export async function openDatasetFolder(): Promise<void> {
    const scan = await platform.openDataset();
    if (!scan.folder) return;
    await adoptScan(scan);
}

/** Opens a folder already known (drag and drop, or the structure mode's folder). */
export async function openDatasetPath(folder: string, tablePath?: string): Promise<void> {
    const scan = await platform.scanDataset(folder);
    if (!scan.folder) return;
    await adoptScan(scan, tablePath);
}

async function adoptScan(scan: DatasetScan, tablePath?: string): Promise<void> {
    useData.setState({ loading: true, error: null });
    try {
        const { dataset, otherTables } = await loadDataset(scan, tablePath);
        const panel = starterPanel(dataset);
        useData.setState({
            dataset,
            scan,
            otherTables,
            loading: false,
            filters: [],
            selection: new Set(),
            hovered: null,
            focused: dataset.rows[0]?.id ?? null,
            cellRows: {},
            structureTarget: null,
            extraFilters: [],
            chosen: [],
            panels: [panel],
            activePanelId: panel.id,
            activeCellId: panel.cells[0]?.id ?? null,
        });
        toast(`${dataset.rows.length} designs · ${dataset.columns.length} colunas · ${dataset.matched} com estrutura`, 'ok', 3500);
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        useData.setState({ loading: false, error: message });
        toast(message, 'error');
    }
}

/** Switches to another table in the same folder. */
export async function useTable(path: string): Promise<void> {
    const scan = useData.getState().scan;
    if (scan) await adoptScan(scan, path);
}

export function closeDataset(): void {
    useData.setState({ dataset: null, scan: null, otherTables: [], filters: [], selection: new Set(), panels: [], activePanelId: null, activeCellId: null, focused: null, cellRows: {}, structureTarget: null });
}

// ---------------------------------------------------------------------------
// A first panel that already says something about the data
// ---------------------------------------------------------------------------

/** Picks the most promising numeric columns: well populated, with spread. */
function interestingNumeric(dataset: Dataset, n: number): string[] {
    return dataset.columns
        .filter((c) => c.kind === 'number' && c.missing < 0.3 && c.range && c.range[1] > c.range[0])
        .sort((a, b) => a.missing - b.missing)
        .slice(0, n)
        .map((c) => c.key);
}

function pick(dataset: Dataset, ...patterns: RegExp[]): string | undefined {
    for (const p of patterns) {
        const hit = dataset.columns.find((c) => c.kind === 'number' && p.test(c.key));
        if (hit) return hit.key;
    }
    return undefined;
}

/**
 * The opening figure: a scatter of the two headline metrics, the distribution of a
 * third by arm, and the design itself in 3D. It is a starting point to edit, not a
 * fixed report.
 */
/**
 * The opening figure for a folder of groups (protocols): every chart splits by the
 * group column in the same colours, so the three read as one comparison — headline
 * metrics against each other, then each metric's distribution per group.
 */
function comparisonPanel(dataset: Dataset, groupKey: string): Panel {
    const panel = emptyPanel('Comparação entre protocolos');
    panel.cols = 3;
    panel.rows = 2;
    const numeric = interestingNumeric(dataset, 8);
    const used = new Set<string>();
    const take = (...patterns: RegExp[]) => {
        for (const p of patterns) {
            const hit = dataset.columns.find((c) => c.kind === 'number' && !used.has(c.key) && c.missing < 0.5 && p.test(c.key));
            if (hit) {
                used.add(hit.key);
                return hit.key;
            }
        }
        const rest = numeric.find((k) => !used.has(k));
        if (rest) used.add(rest);
        return rest;
    };
    const y = take(/i_?ptm/i, /score/i, /plddt/i);
    const x = take(/^dG_separated$/i, /dG(?!_dSASA)/i, /area|dSASA/i);
    const score = take(/score/i, /plddt/i);
    const norm = take(/dG_dSASA/i, /pae/i);
    const pae = take(/pae/i, /rmsd/i);
    const label = (key: string | undefined) => dataset.columns.find((c) => c.key === key)?.label ?? key ?? '';
    const groupLabel = label(groupKey);

    const chart = (cx: number, cy: number, spec: Partial<ChartSpec> & { type: ChartSpec['type'] }): Cell => ({
        id: newId('cell'),
        x: cx,
        y: cy,
        w: 1,
        h: 1,
        content: { kind: 'chart', chart: { title: '', showLegend: true, ...spec } as ChartSpec },
    });
    const violin = (cx: number, cy: number, key: string | undefined): Cell | null =>
        key ? chart(cx, cy, { type: 'violin', title: `${label(key)} por ${groupLabel}`, x: groupKey, y: key, showPoints: dataset.rows.length <= 1500 ? true : undefined, showBox: true }) : null;

    const cells: (Cell | null)[] = [
        x && y ? chart(0, 0, { type: 'scatter', title: `${label(y)} × ${label(x)}`, x, y, color: groupKey, showStats: true, trend: false, labelTop: 0 }) : null,
        violin(1, 0, y),
        violin(2, 0, score),
        violin(0, 1, norm),
        pae ? chart(1, 1, { type: 'histogram', title: `${label(pae)} por ${groupLabel}`, x: pae, group: groupKey }) : null,
        { id: newId('cell'), x: 2, y: 1, w: 1, h: 1, content: { kind: 'structure', structure: { ...DEFAULT_STRUCTURE_CELL, title: 'Design selecionado', look: 'soft' } } },
    ];
    panel.cells = cells.filter((c): c is Cell => c !== null);
    return panel;
}

export function starterPanel(dataset: Dataset): Panel {
    if (dataset.groupKey) return comparisonPanel(dataset, dataset.groupKey);
    const panel = emptyPanel('Visão geral');
    panel.cols = 2;
    panel.rows = 2;
    const numeric = interestingNumeric(dataset, 6);
    const x = pick(dataset, /area/i, /ires|contact/i) ?? numeric[0];
    const y = pick(dataset, /i_ptm|iptm|ptm/i, /score|plddt/i) ?? numeric[1] ?? numeric[0];
    const color = pick(dataset, /i_pae|pae/i) ?? numeric[2];
    const category = dataset.columns.find((c) => c.kind === 'category' && (c.categories?.length ?? 0) > 1 && (c.categories?.length ?? 0) <= 12);

    const cells: Cell[] = [];
    if (x && y) {
        cells.push({
            id: newId('cell'),
            x: 0,
            y: 0,
            w: 1,
            h: 1,
            content: {
                kind: 'chart',
                chart: {
                    type: 'scatter',
                    title: 'Panorama',
                    x,
                    y,
                    color,
                    showLegend: true,
                    showStats: true,
                    trend: false,
                    labelTop: 0,
                } as ChartSpec,
            },
        });
    }
    if (y) {
        cells.push({
            id: newId('cell'),
            x: 1,
            y: 0,
            w: 1,
            h: 1,
            content: {
                kind: 'chart',
                chart: category
                    ? ({ type: 'violin', title: `${dataset.columns.find((c) => c.key === y)?.label ?? y} por ${category.label}`, x: category.key, y, showPoints: true, showBox: true } as ChartSpec)
                    : ({ type: 'histogram', title: 'Distribuição', x: y } as ChartSpec),
            },
        });
    }
    cells.push({
        id: newId('cell'),
        x: 0,
        y: 1,
        w: 1,
        h: 1,
        content: { kind: 'structure', structure: { ...DEFAULT_STRUCTURE_CELL, title: 'Design selecionado', look: 'soft' } },
    });
    const ret = dataset.columns.filter((c) => c.kind === 'number' && /^ret_/.test(c.key)).map((c) => c.key);
    cells.push({
        id: newId('cell'),
        x: 1,
        y: 1,
        w: 1,
        h: 1,
        content: {
            kind: 'chart',
            chart:
                ret.length >= 2
                    ? ({ type: 'heatmap', title: 'Retenção por alvo', columns: ret, ramp: 'blue-red', rampCenter: 1, limit: 30 } as ChartSpec)
                    : ({ type: 'correlation', title: 'Correlação entre métricas', columns: numeric.slice(0, 6), showValues: true } as ChartSpec),
        },
    });
    panel.cells = cells;
    return panel;
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

export function setSelection(ids: Iterable<string>): void {
    const set = new Set(ids);
    useData.setState({ selection: set });
}

export function toggleSelected(id: string, additive: boolean): void {
    useData.setState((s) => {
        const next = new Set(additive ? s.selection : []);
        if (additive && s.selection.has(id)) next.delete(id);
        else next.add(id);
        return { selection: next, ...routeFocus(s, id) };
    });
}

/** The 3D cells of the active panel that follow the clicked design. */
function followingCells(s: DataState): Cell[] {
    return activePanel(s)?.cells.filter((c) => c.content.kind === 'structure' && c.content.structure.source.kind === 'selected') ?? [];
}

export function followingCount(s: DataState = useData.getState()): number {
    return followingCells(s).length;
}

/** The 3D cell a clicked design opens in, when there is more than one to choose from. */
export function receivingCell(s: DataState = useData.getState()): string | null {
    const cells = followingCells(s);
    if (cells.length === 0) return null;
    return cells.find((c) => c.id === s.structureTarget)?.id ?? cells[0]!.id;
}

/** State change for "this design was clicked": it becomes focused and opens in one 3D cell. */
function routeFocus(s: DataState, id: string): Pick<DataState, 'focused' | 'cellRows'> {
    const target = receivingCell(s);
    if (!target) return { focused: id, cellRows: s.cellRows };
    // The other cells keep what they show now; one that only followed the focus so far
    // would otherwise change along with the target.
    const cellRows = { ...s.cellRows };
    for (const c of followingCells(s)) if (!(c.id in cellRows) && s.focused) cellRows[c.id] = s.focused;
    cellRows[target] = id;
    return { focused: id, cellRows };
}

export function clearSelection(): void {
    useData.setState({ selection: new Set() });
}

export function setHovered(id: string | null): void {
    if (useData.getState().hovered !== id) useData.setState({ hovered: id });
}

/** The design a 3D cell shows, or null for a loose file / nothing. */
export function cellRowId(s: DataState, cellId: string, spec: StructureCellSpec): string | null {
    if (spec.source.kind === 'row') return spec.source.rowId;
    if (spec.source.kind === 'selected') return s.cellRows[cellId] ?? s.focused;
    return null;
}

export function setCellPointer(cellId: string, mode: 'select' | 'explore'): void {
    useData.setState((s) => ({ cellPointer: { ...s.cellPointer, [cellId]: mode } }));
}

export function focusRow(id: string): void {
    useData.setState((s) => routeFocus(s, id));
}

/** Focuses the first of a brushed set of designs. */
export function selectBrushed(ids: Set<string>): void {
    const first = [...ids][0];
    useData.setState((s) => ({ selection: ids, ...(first ? routeFocus(s, first) : {}) }));
}

/** Keeps only the selected designs, as a filter, and clears the selection. */
export function keepSelection(): void {
    const { selection, dataset } = useData.getState();
    if (!dataset || selection.size === 0) return;
    const ids = [...selection];
    useData.setState((s) => ({
        filters: [...s.filters, { kind: 'categories', key: dataset.idKey, values: ids }],
        selection: new Set(),
    }));
}

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

export function addFilter(filter: Filter): void {
    useData.setState((s) => ({ filters: [...s.filters.filter((f) => !(f.kind === filter.kind && 'key' in f && 'key' in filter && f.key === filter.key)), filter] }));
}

/**
 * A histogram bar clicked: keep only the designs in that bin. With `extend` the current
 * range on that metric grows to cover the bar, so neighbouring bars add up.
 */
export function filterToBin(key: string, lo: number, hi: number, extend: boolean): void {
    const current = useData.getState().filters.find((f): f is Extract<Filter, { kind: 'range' }> => f.kind === 'range' && f.key === key);
    // The bar that already is the whole filter: clicking it again takes the filter off.
    if (!extend && current && current.min === lo && current.max === hi) {
        useData.setState((s) => ({ filters: s.filters.filter((f) => f !== current) }));
        return;
    }
    const range = extend && current ? { min: Math.min(current.min, lo), max: Math.max(current.max, hi) } : { min: lo, max: hi };
    addFilter({ kind: 'range', key, ...range });
}

export function removeFilter(index: number): void {
    useData.setState((s) => ({ filters: s.filters.filter((_, i) => i !== index) }));
}

export function clearFilters(): void {
    useData.setState({ filters: [] });
}

// ---------------------------------------------------------------------------
// Panels and cells
// ---------------------------------------------------------------------------

function updatePanel(id: string, fn: (p: Panel) => Panel): void {
    useData.setState((s) => ({ panels: s.panels.map((p) => (p.id === id ? fn(p) : p)) }));
}

export function patchPanel(patch: Partial<Panel>): void {
    const id = useData.getState().activePanelId;
    if (!id) return;
    updatePanel(id, (p) => {
        const next = { ...p, ...patch };
        // A 3D cell still on a theme's default look follows the theme; an explicit
        // choice (Glossy, Goodsell…) is never overwritten.
        if (patch.theme && patch.theme !== p.theme) {
            const from = p.theme === 'dark' ? 'soft' : 'white-figure';
            const to = patch.theme === 'dark' ? 'soft' : 'white-figure';
            next.cells = p.cells.map((c) => (c.content.kind === 'structure' && c.content.structure.look === from ? { ...c, content: { kind: 'structure', structure: { ...c.content.structure, look: to } } } : c));
        }
        return next;
    });
}

export function addPanel(): void {
    const dataset = useData.getState().dataset;
    const panel = emptyPanel(`Painel ${useData.getState().panels.length + 1}`);
    if (dataset) panel.theme = activePanel()?.theme ?? 'dark';
    useData.setState((s) => ({ panels: [...s.panels, panel], activePanelId: panel.id, activeCellId: null }));
}

/** The radar metrics a new design panel starts with: the session's choice, else the essential ones. */
function designMetrics(dataset: NonNullable<DataState['dataset']>, prefs: RadarPrefs | null): string[] {
    const numeric = new Set(dataset.columns.filter((c) => c.kind === 'number').map((c) => c.key));
    const kept = (prefs?.columns ?? []).filter((k) => numeric.has(k));
    if (kept.length >= 3) return kept;
    return essentialColumns(dataset, 10)
        .filter((c) => c.kind === 'number')
        .map((c) => c.key);
}

/**
 * A panel for one design: its structure large, pinned to the design, beside a radar of
 * its metrics against the protocols' means. The radar starts from the session's last
 * choice (`designRadar`), so every design is read on the same spokes.
 */
export function openDesignPanel(rowId: string): void {
    const { dataset, panels, designRadar } = useData.getState();
    const row = dataset?.rows.find((r) => r.id === rowId);
    if (!dataset || !row) return;
    const existing = panels.find((p) => p.cells.some((c) => c.content.kind === 'chart' && isDesignChart(c.content.chart) && c.content.chart.rowId === rowId));
    if (existing) return selectPanel(existing.id);
    const panel = emptyPanel(row.id);
    panel.theme = activePanel()?.theme ?? 'dark';
    panel.cols = 2;
    panel.rows = 2;
    const radar: ChartSpec = {
        type: 'radar',
        title: 'Perfil do design',
        rowId,
        group: dataset.groupKey ?? undefined,
        showLegend: true,
        ...designRadar,
        columns: designMetrics(dataset, designRadar),
    };
    panel.cells = [
        {
            id: newId('cell'),
            x: 0,
            y: 0,
            w: 1,
            h: 2,
            content: {
                kind: 'structure',
                structure: { ...DEFAULT_STRUCTURE_CELL, title: '', source: row.structurePath ? { kind: 'row', rowId } : { kind: 'selected' }, look: panel.theme === 'dark' ? 'soft' : 'white-figure', interface: true },
            },
        },
        { id: newId('cell'), x: 1, y: 0, w: 1, h: 2, content: { kind: 'chart', chart: radar } },
    ];
    useData.setState((s) => ({ panels: [...s.panels, panel], activePanelId: panel.id, activeCellId: panel.cells[1]!.id }));
}

/** The protocol shown, or null for all: a one-value filter on the group column. */
export function groupView(s: DataState = useData.getState()): string | null {
    const key = s.dataset?.groupKey;
    const f = key ? s.filters.find((x) => x.kind === 'categories' && x.key === key) : undefined;
    return f && f.kind === 'categories' && f.values.length === 1 ? f.values[0]! : null;
}

export function setGroupView(value: string | null): void {
    const key = useData.getState().dataset?.groupKey;
    if (!key) return;
    if (value === null) useData.setState((s) => ({ filters: s.filters.filter((f) => !(f.kind === 'categories' && f.key === key)) }));
    else addFilter({ kind: 'categories', key, values: [value] });
}

export function duplicatePanel(): void {
    const panel = activePanel();
    if (!panel) return;
    const copy: Panel = {
        ...panel,
        id: newId('panel'),
        title: `${panel.title} (cópia)`,
        created: Date.now(),
        cells: panel.cells.map((c) => ({ ...c, id: newId('cell') })),
    };
    useData.setState((s) => ({ panels: [...s.panels, copy], activePanelId: copy.id }));
}

export function removePanel(id: string): void {
    useData.setState((s) => {
        const panels = s.panels.filter((p) => p.id !== id);
        return { panels, activePanelId: s.activePanelId === id ? (panels[0]?.id ?? null) : s.activePanelId };
    });
}

export function selectPanel(id: string): void {
    useData.setState({ activePanelId: id, activeCellId: null });
}

export function addCell(content: CellContent, size: { w: number; h: number } = { w: 1, h: 1 }): void {
    const panel = activePanel();
    if (!panel) return;
    let next = panel;
    let slot = findSlot(next, size.w, size.h);
    // Grow downwards rather than refusing: a panel is never "full".
    if (!slot) {
        next = { ...next, rows: next.rows + size.h };
        slot = findSlot(next, size.w, size.h) ?? { x: 0, y: next.rows - size.h };
    }
    const cell: Cell = { id: newId('cell'), x: slot.x, y: slot.y, w: size.w, h: size.h, content };
    updatePanel(panel.id, (p) => ({ ...next, cells: [...p.cells, cell] }));
    useData.setState({ activeCellId: cell.id });
}

export function addChartCell(spec: Partial<ChartSpec> & { type: ChartSpec['type'] }): void {
    addCell({ kind: 'chart', chart: { title: '', ...spec } as ChartSpec });
}

export function addStructureCell(patch: Partial<StructureCellSpec> = {}): void {
    // A 3D cell keeps its own background, so start it from the look that matches the panel.
    const look = activePanel()?.theme === 'dark' ? 'soft' : 'white-figure';
    addCell({ kind: 'structure', structure: { ...DEFAULT_STRUCTURE_CELL, look, ...patch } });
}

export function updateCell(cellId: string, fn: (c: Cell) => Cell): void {
    const panel = activePanel();
    if (!panel) return;
    updatePanel(panel.id, (p) => ({ ...p, cells: p.cells.map((c) => (c.id === cellId ? fn(c) : c)) }));
}

/** Patches the chart spec of a cell — what every control in the inspector calls. */
export function patchChart(cellId: string, patch: Partial<ChartSpec>): void {
    if (shareDesignRadar(cellId, patch)) return;
    updateCell(cellId, (c) => (c.content.kind === 'chart' ? { ...c, content: { kind: 'chart', chart: { ...c.content.chart, ...patch } } } : c));
}

/**
 * A radar choice made in a design panel becomes the session's: remembered for the next
 * design panel and applied to the open ones, so every design is read on the same spokes.
 * One state update, so a single Ctrl+Z takes back the edit everywhere. False when the
 * cell is not a design radar (the caller patches it as any other chart).
 */
function shareDesignRadar(cellId: string, patch: Partial<ChartSpec>): boolean {
    if (!RADAR_PREF_KEYS.some((k) => k in patch)) return false;
    const s = useData.getState();
    const edited = activePanel(s)?.cells.find((c) => c.id === cellId);
    if (edited?.content.kind !== 'chart' || edited.content.chart.type !== 'radar' || !edited.content.chart.rowId) return false;
    const chart = { ...edited.content.chart, ...patch };
    const prefs = Object.fromEntries(RADAR_PREF_KEYS.map((k) => [k, chart[k]])) as RadarPrefs;
    const isDesignRadar = (c: Cell) => c.content.kind === 'chart' && c.content.chart.type === 'radar' && Boolean(c.content.chart.rowId);
    const sync = (c: Cell): Cell => (c.id === cellId ? { ...c, content: { kind: 'chart', chart } } : isDesignRadar(c) && c.content.kind === 'chart' ? { ...c, content: { kind: 'chart', chart: { ...c.content.chart, ...prefs } } } : c);
    useData.setState({ designRadar: prefs, panels: s.panels.map((p) => (p.cells.some(isDesignRadar) ? { ...p, cells: p.cells.map(sync) } : p)) });
    return true;
}

/** Back to the essential metrics with automatic directions, here and in every design panel. */
export function resetDesignRadar(cellId: string): void {
    const dataset = useData.getState().dataset;
    if (!dataset) return;
    patchChart(cellId, { columns: designMetrics(dataset, null), invert: undefined, radarScale: undefined, radarGroups: undefined });
}

export function patchStructure(cellId: string, patch: Partial<StructureCellSpec>): void {
    updateCell(cellId, (c) => (c.content.kind === 'structure' ? { ...c, content: { kind: 'structure', structure: { ...c.content.structure, ...patch } } } : c));
}

export function patchText(cellId: string, patch: Partial<{ text: string; size: number; align: 'left' | 'center'; caption: boolean }>): void {
    updateCell(cellId, (c) => (c.content.kind === 'text' ? { ...c, content: { kind: 'text', text: { ...c.content.text, ...patch } } } : c));
}

export function removeCell(cellId: string): void {
    const panel = activePanel();
    if (!panel) return;
    updatePanel(panel.id, (p) => ({ ...p, cells: p.cells.filter((c) => c.id !== cellId) }));
    useData.setState((s) => ({ activeCellId: s.activeCellId === cellId ? null : s.activeCellId }));
}

export function duplicateCell(cellId: string): void {
    const panel = activePanel();
    const cell = panel?.cells.find((c) => c.id === cellId);
    if (!panel || !cell) return;
    const slot = findSlot(panel, cell.w, cell.h);
    const copy: Cell = { ...cell, id: newId('cell'), ...(slot ?? { x: cell.x, y: panel.rows }) };
    const rows = slot ? panel.rows : panel.rows + cell.h;
    updatePanel(panel.id, (p) => ({ ...p, rows, cells: [...p.cells, copy] }));
    useData.setState({ activeCellId: copy.id });
}

export function moveCell(cellId: string, to: { x: number; y: number; w?: number; h?: number }): void {
    const panel = activePanel();
    if (!panel) return;
    const cell = panel.cells.find((c) => c.id === cellId);
    if (!cell) return;
    const w = to.w ?? cell.w;
    const h = to.h ?? cell.h;
    const x = Math.max(0, Math.min(panel.cols - w, to.x));
    const y = Math.max(0, Math.min(panel.rows - h, to.y));
    // Cells swap rather than overlap: dropping onto an occupied slot moves the other one here.
    const occupant = panel.cells.find((c) => c.id !== cellId && x < c.x + c.w && x + w > c.x && y < c.y + c.h && y + h > c.y);
    updatePanel(panel.id, (p) => ({
        ...p,
        cells: p.cells.map((c) => (c.id === cellId ? { ...c, x, y, w, h } : occupant && c.id === occupant.id ? { ...c, x: cell.x, y: cell.y, w: Math.min(cell.w, p.cols - cell.x), h: Math.min(cell.h, p.rows - cell.y) } : c)),
    }));
}

export function selectCell(cellId: string | null): void {
    useData.setState((s) => {
        const cell = activePanel(s)?.cells.find((c) => c.id === cellId);
        const follows = cell?.content.kind === 'structure' && cell.content.structure.source.kind === 'selected';
        return { activeCellId: cellId, ...(follows && { structureTarget: cellId }) };
    });
}

// ---------------------------------------------------------------------------
// Workspace switch
// ---------------------------------------------------------------------------

/** The data workspace needs its own chrome; the structure one keeps the viewport. */
export function setWorkspace(workspace: 'structure' | 'data'): void {
    useApp.setState({ workspace });
}

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

/** The ranking of the rows shown (filters and panel scope applied). */
export function rankingOf(rows: DatasetRow[], state: DataState = useData.getState()): RankingResult | null {
    const d = state.dataset;
    if (!d) return null;
    const result = computeRanking(rows, state.ranking, d);
    return result.terms.length ? result : null;
}

/**
 * Changes the ranking. A ranking panel's radar shows the same columns and directions,
 * so it is kept in step here — in the same update, so one Ctrl+Z undoes both.
 */
export function setRanking(patch: Partial<RankingSpec>): void {
    useData.setState((s) => {
        const ranking = { ...s.ranking, ...patch };
        const radar = { columns: ranking.terms.map((t) => t.key), invert: Object.fromEntries(ranking.terms.filter((t) => t.invert !== undefined).map((t) => [t.key, t.invert!])) };
        const panels = s.panels.map((p) =>
            p.ranking ? { ...p, cells: p.cells.map((c) => (c.content.kind === 'chart' && c.content.chart.type === 'radar' ? { ...c, content: { kind: 'chart' as const, chart: { ...c.content.chart, ...radar } } } : c)) } : p,
        );
        return { ranking, panels };
    });
}

/**
 * Adds the backbone grouping measured on the structure files as a column of the table,
 * and makes the ranking limit use it. A column, not a field apart, so the charts and
 * filters can separate the designs by backbone like any other category.
 */
export function applyBackbones(result: BackboneResult): void {
    useData.setState((s) => {
        const d = s.dataset;
        if (!d) return {};
        const rows = d.rows.map((r) => ({ ...r, values: { ...r.values, [BACKBONE_3D_KEY]: result.byId.get(r.id) ?? null } }));
        const count = rows.filter((r) => r.values[BACKBONE_3D_KEY] !== null).length;
        const col: Column = {
            key: BACKBONE_3D_KEY,
            label: 'backbone (3D)',
            kind: 'category',
            categories: result.groups.map((g) => g.label).slice(0, MAX_CATEGORIES),
            count,
            missing: rows.length ? 1 - count / rows.length : 1,
            group: 'Geral',
        };
        const columns = [...d.columns.filter((c) => c.key !== BACKBONE_3D_KEY), col];
        return { dataset: { ...d, columns, rows }, ranking: { ...s.ranking, backboneKey: BACKBONE_3D_KEY } };
    });
}

export function addRankTerm(key: string): void {
    const { terms } = useData.getState().ranking;
    if (!terms.some((t) => t.key === key)) setRanking({ terms: [...terms, { key, weight: 1 }] });
}

export function patchRankTerm(key: string, patch: Partial<RankTerm>): void {
    setRanking({ terms: useData.getState().ranking.terms.map((t) => (t.key === key ? { ...t, ...patch } : t)) });
}

export function removeRankTerm(key: string): void {
    setRanking({ terms: useData.getState().ranking.terms.filter((t) => t.key !== key) });
}

/** Marks the first n of the ranking as chosen (added to those already chosen). */
export function chooseTop(n: number): void {
    const result = rankingOf(filteredRows());
    if (!result) return;
    const top = result.ranked.slice(0, n).map((r) => r.row.id);
    useData.setState((s) => ({ chosen: [...s.chosen, ...top.filter((id) => !s.chosen.includes(id))] }));
    toast(`${top.length} primeiros marcados como escolhidos.`, 'ok');
}

/**
 * The ranking as a panel: the bars of the best designs on the left; on the right the
 * structure of the design clicked and its radar on the ranking's columns. Opens with the
 * first design selected; reopening returns to the existing panel.
 */
export function openRankingPanel(): void {
    const { dataset, panels, ranking } = useData.getState();
    if (!dataset) return;
    const existing = panels.find((p) => p.ranking);
    if (existing) {
        useData.setState({ activePanelId: existing.id, activeCellId: existing.cells.find((c) => c.content.kind === 'chart' && c.content.chart.type === 'ranking')?.id ?? null });
        return;
    }
    // Start from the essential metrics so the panel is never empty; the user edits from there.
    const terms: RankTerm[] = ranking.terms.length
        ? ranking.terms
        : essentialColumns(dataset, 8)
              .filter((c) => c.kind === 'number')
              .slice(0, 5)
              .map((c) => ({ key: c.key, weight: 1 }));
    const panel = emptyPanel('Ranqueamento');
    panel.ranking = true;
    panel.theme = activePanel()?.theme ?? 'dark';
    panel.cols = 2;
    panel.rows = 2;
    const look = panel.theme === 'dark' ? 'soft' : 'white-figure';
    panel.cells = [
        { id: newId('cell'), x: 0, y: 0, w: 1, h: 2, content: { kind: 'chart', chart: { type: 'ranking', title: 'Ranqueamento', limit: 25, showLegend: true } as ChartSpec } },
        { id: newId('cell'), x: 1, y: 0, w: 1, h: 1, content: { kind: 'structure', structure: { ...DEFAULT_STRUCTURE_CELL, look, interface: true } } },
        {
            id: newId('cell'),
            x: 1,
            y: 1,
            w: 1,
            h: 1,
            content: { kind: 'chart', chart: { type: 'radar', title: 'Perfil do selecionado', group: dataset.groupKey ?? undefined, showLegend: false, radarGroups: 'own' } as ChartSpec },
        },
    ];
    useData.setState((s) => ({ panels: [...s.panels, panel], activePanelId: panel.id, activeCellId: panel.cells[0]!.id }));
    setRanking({ terms });
    const first = rankingOf(filteredRows())?.ranked[0]?.row.id;
    if (first) {
        setSelection([first]);
        focusRow(first);
    }
}
