/**
 * Shared selectors of the data workspace.
 *
 * `filteredRows` builds a new array, so it must never be used as a Zustand selector
 * directly: a fresh reference on every store read makes the component re-render,
 * which reads again — React stops that with "maximum update depth exceeded". These
 * hooks subscribe to the inputs and memoise the derived value instead.
 */

import { useMemo } from 'react';
import type { DatasetRow } from '@/dataset/types';
import { applyFilters } from '@/dataset/types';
import type { Cell, Panel } from '@/panels/types';
import { rankingOf, useData } from '@/store/data';
import type { RankingResult } from '@/dataset/ranking';

export function useFilteredRows(): DatasetRow[] {
    const dataset = useData((s) => s.dataset);
    const filters = useData((s) => s.filters);
    const scope = useData((s) => s.panels.find((p) => p.id === s.activePanelId)?.scope);
    const chosen = useData((s) => s.chosen);
    return useMemo(() => {
        if (!dataset) return [];
        const rows = applyFilters(dataset.rows, filters, dataset.idKey);
        if (scope !== 'chosen') return rows;
        const set = new Set(chosen);
        return rows.filter((r) => set.has(r.id));
    }, [dataset, filters, scope, chosen]);
}

export function useActivePanel(): Panel | null {
    const panels = useData((s) => s.panels);
    const id = useData((s) => s.activePanelId);
    return useMemo(() => panels.find((p) => p.id === id) ?? null, [panels, id]);
}

export function useActiveCell(): Cell | null {
    const panel = useActivePanel();
    const cellId = useData((s) => s.activeCellId);
    return useMemo(() => panel?.cells.find((c) => c.id === cellId) ?? null, [panel, cellId]);
}

/** The session's ranking over the rows shown, or null when it has no usable column. */
export function useRanking(): RankingResult | null {
    const rows = useFilteredRows();
    const ranking = useData((s) => s.ranking);
    const dataset = useData((s) => s.dataset);
    return useMemo(() => (dataset ? rankingOf(rows, { ...useData.getState(), ranking, dataset }) : null), [rows, ranking, dataset]);
}
