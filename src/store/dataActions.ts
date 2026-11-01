/**
 * Actions of the data workspace that reach outside the store: rendering a panel to a
 * file and writing the filtered table.
 *
 * Kept apart from data.ts so the store stays free of UI and platform imports.
 */

import { platform, type ArchiveSpec } from '@/platform/bridge';
import { parseDelimited, sniffDelimiter } from '@/dataset/load';
import { cellLetter } from '@/panels/types';
import { panelCsv, renderChartCell, renderPanel, type PanelExportOptions } from '@/panels/export';
import { THEMES } from '@/panels/theme';
import { chartInstances } from '@/ui/data/ChartCell';
import { structureViewers } from '@/ui/data/StructureCell';
import { toast } from './app';
import { activePanel, filteredRows, openChosenPanel, useData } from './data';

const slug = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '').toLowerCase() || 'painel';

export async function exportPanelImage(options: PanelExportOptions): Promise<void> {
    const panel = activePanel();
    if (!panel) return;
    if (panel.cells.length === 0) return toast('O painel está vazio.', 'error');
    useData.setState({ exporting: true });
    try {
        const image = await renderPanel(panel, options, {
            chart: (id) => chartInstances.get(id),
            structure: (id) => structureViewers.get(id),
        });
        const saved = await platform.savePng(image.dataUrl, `${slug(panel.title)}_${options.widthMm}mm_${options.dpi}dpi.png`);
        if (saved.ok) toast(`Painel ${image.width}×${image.height} salvo${saved.path ? ` em ${saved.path}` : ''}.`, 'ok', 5000);
        else if (!saved.canceled) toast(saved.error ?? 'Falha ao salvar.', 'error');
    } catch (e) {
        toast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
        useData.setState({ exporting: false });
    }
}

export async function exportCellImage(cellId: string, options: { widthMm: number; dpi: number; transparent: boolean }): Promise<void> {
    const panel = activePanel();
    const chart = chartInstances.get(cellId);
    if (!panel || !chart) return;
    const cell = panel.cells.find((c) => c.id === cellId);
    const title = cell?.content.kind === 'chart' ? cell.content.chart.title : '';
    useData.setState({ exporting: true });
    try {
        const theme = THEMES[panel.theme];
        const image = await renderChartCell(chart, options.widthMm, options.dpi, options.transparent, panel.background === 'white' ? '#ffffff' : theme.surface);
        const saved = await platform.savePng(image.dataUrl, `${slug(title || panel.title)}_${options.dpi}dpi.png`);
        if (saved.ok) toast(`Gráfico ${image.width}×${image.height} salvo.`, 'ok');
        else if (!saved.canceled) toast(saved.error ?? 'Falha ao salvar.', 'error');
    } catch (e) {
        toast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
        useData.setState({ exporting: false });
    }
}

/** The rows as they are filtered right now, with every column of the table. */
export async function exportTableCsv(): Promise<void> {
    const { dataset, selection } = useData.getState();
    if (!dataset) return;
    const rows = filteredRows().filter((r) => selection.size === 0 || selection.has(r.id));
    const headers = dataset.columns.map((c) => c.key);
    const csv = panelCsv(headers, rows.map((r) => headers.map((h) => r.values[h] ?? '')));
    const saved = await platform.saveText(csv, `${slug(dataset.name)}_filtrado.csv`);
    if (saved.ok) toast(`${rows.length} linhas salvas${saved.path ? ` em ${saved.path}` : ''}.`, 'ok');
}

// ---------------------------------------------------------------------------
// Package of the chosen designs
// ---------------------------------------------------------------------------

/** The input table cut down to some ids: header and lines kept as written, same delimiter. */
async function tableSubset(tablePath: string, idKey: string, keep: Set<string>): Promise<{ text: string; rows: number }> {
    const text = await platform.readText(tablePath);
    const firstLine = text.slice(0, text.indexOf('\n') === -1 ? text.length : text.indexOf('\n'));
    const delimiter = sniffDelimiter(firstLine);
    const table = parseDelimited(text, delimiter);
    const header = table[0] ?? [];
    const idIndex = header.findIndex((h) => h.trim() === idKey);
    const quote = (v: string) => (v.includes(delimiter) || /["\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const body = table.slice(1).filter((r) => idIndex >= 0 && keep.has((r[idIndex] ?? '').trim()));
    return { text: [header, ...body].map((r) => r.map(quote).join(delimiter)).join('\n') + '\n', rows: body.length };
}

/** Waits until every chart of the active panel has an ECharts instance (the panel was just shown). */
async function chartsReady(timeoutMs = 10_000): Promise<void> {
    const t0 = performance.now();
    for (;;) {
        const panel = activePanel();
        const charts = panel?.cells.filter((c) => c.content.kind === 'chart') ?? [];
        if (charts.every((c) => chartInstances.has(c.id)) || performance.now() - t0 > timeoutMs) break;
        await new Promise((r) => setTimeout(r, 200));
    }
    // One more beat for the last setOption and the 3D cells to draw.
    await new Promise((r) => setTimeout(r, 1500));
}

/**
 * The chosen designs as a .tar.gz shaped like the input folder: one subfolder per
 * protocol with its metadata table (only the chosen lines) and the structures at their
 * original relative paths, plus the chosen panel's charts and a merged table.
 */
export async function exportChosenArchive(): Promise<void> {
    const { dataset, chosen } = useData.getState();
    if (!dataset) return;
    if (chosen.length === 0) return toast('Nenhum design escolhido: marque-os com a estrela.', 'info');
    const chosenSet = new Set(chosen);
    const rows = dataset.rows.filter((r) => chosenSet.has(r.id));
    const root = dataset.folder.replace(/\/$/, '');
    const rel = (p: string) => (p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p.split('/').pop()!);
    const name = `${slug(dataset.name)}_escolhidos`;
    const entries: ArchiveSpec['entries'] = [];
    const keptSelection = useData.getState().selection;
    useData.setState({ exporting: true });
    try {
        // Tables: one per group, cut from the original file; or the single table.
        const groupKey = dataset.groupKey;
        if (groupKey && dataset.groupTables) {
            for (const [value, g] of Object.entries(dataset.groupTables)) {
                const ids = new Set(
                    rows
                        .filter((r) => String(r.values[groupKey] ?? '') === value)
                        // Ids repeated across protocols were prefixed "<folder>/" by the loader.
                        .map((r) => (r.id.startsWith(`${g.folder}/`) ? r.id.slice(g.folder.length + 1) : r.id)),
                );
                if (ids.size === 0) continue;
                const sub = await tableSubset(g.table, dataset.idKey, ids);
                entries.push({ dest: rel(g.table), text: sub.text });
            }
        } else {
            const sub = await tableSubset(dataset.tablePath, dataset.idKey, new Set(rows.map((r) => r.id)));
            entries.push({ dest: rel(dataset.tablePath), text: sub.text });
        }
        // Every chosen design in one table, with the protocol column.
        const headers = dataset.columns.map((c) => c.key);
        entries.push({ dest: 'escolhidos.csv', text: panelCsv(headers, rows.map((r) => headers.map((h) => r.values[h] ?? ''))) + '\n' });
        // Structures, at the same relative paths as in the input.
        for (const r of rows) if (r.structurePath) entries.push({ dest: rel(r.structurePath), src: r.structurePath });

        // Charts of the chosen panel: the whole figure and each chart on its own. A
        // selection would dim every other design in the figures; it is put back after.
        useData.setState({ selection: new Set(), hovered: null });
        openChosenPanel();
        await chartsReady();
        const panel = activePanel();
        if (panel?.scope === 'chosen') {
            const renderers = { chart: (id: string) => chartInstances.get(id), structure: (id: string) => structureViewers.get(id) };
            const figure = await renderPanel(panel, { widthMm: 260, dpi: 300, includeTitle: true }, renderers);
            entries.push({ dest: 'graficos/painel_escolhidos.png', png: figure.dataUrl });
            const theme = THEMES[panel.theme];
            for (const c of panel.cells) {
                const chart = chartInstances.get(c.id);
                if (c.content.kind !== 'chart' || !chart) continue;
                const image = await renderChartCell(chart, 120, 300, false, panel.background === 'white' ? '#ffffff' : theme.surface);
                entries.push({ dest: `graficos/${cellLetter(panel, c.id)}_${slug(c.content.chart.title || c.content.chart.type)}.png`, png: image.dataUrl });
            }
        }
        const missing = rows.filter((r) => !r.structurePath).length;
        const saved = await platform.saveArchive({ name, entries }, `${name}.tar.gz`);
        if (saved.ok) {
            const mb = saved.size ? ` · ${(saved.size / 1e6).toFixed(1)} MB` : '';
            toast(`${rows.length} escolhidos empacotados${mb}${missing ? ` (${missing} sem estrutura)` : ''}${saved.path ? ` em ${saved.path}` : ''}.`, 'ok', 7000);
        } else if (!saved.canceled) toast(saved.error ?? 'Falha ao salvar o pacote.', 'error');
    } catch (e) {
        toast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
        useData.setState({ exporting: false, selection: keptSelection });
    }
}
