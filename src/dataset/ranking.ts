/**
 * Weighted ranking of the designs that pass the filters.
 *
 * Each chosen column is put on a 0–100 scale where higher is better (flipping the
 * columns where less is better), then the score is the weighted mean of those scales.
 * The scale is computed over the ranked rows themselves, not the whole folder: the
 * question is "which of these candidates is best", so a filter that removes the weak
 * designs spreads the remaining ones over the whole scale.
 */

import type { Column, Dataset, DatasetRow } from './types';
import { column, numberOf, stringOf } from './types';
import { lowerIsBetter } from '@/panels/types';

export interface RankTerm {
    key: string;
    /** Relative weight; 0 keeps the column listed but out of the score. */
    weight: number;
    /** True when a lower value is better; missing falls back to `lowerIsBetter(key)`. */
    invert?: boolean;
}

export type RankMethod = 'percentile' | 'minmax' | 'zscore';

export interface RankingSpec {
    terms: RankTerm[];
    /** percentile: position among the candidates · minmax: distance between worst and best · zscore: ±3 sd mapped to 0–100. */
    method: RankMethod;
    /** worst: a missing value scores 0 on that column · skip: the column is left out of that design's mean. */
    missing: 'worst' | 'skip';
    /**
     * Column that says which backbone a design came from. Undefined guesses it from the
     * column names (`guessBackboneColumn`); null turns the limit off.
     */
    backboneKey?: string | null;
    /** At most this many designs of one backbone enter the ranking (best first); 0 = no limit. Undefined = 5. */
    perBackbone?: number;
}

export const DEFAULT_PER_BACKBONE = 5;

/** Backbone column of the derived grouping (`detectBackbones`), when it has been computed. */
export const BACKBONE_3D_KEY = 'backbone_3d';

/**
 * Whether a column can stand for the backbone: filled in for most designs, more than
 * one value, and values that repeat (a column of unique ids groups nothing).
 */
export function groupsRows(col: Column, rows: DatasetRow[]): boolean {
    if (col.count < rows.length * 0.5) return false;
    const seen = new Set<string>();
    for (const r of rows) {
        const v = stringOf(r, col.key);
        if (v) seen.add(v);
    }
    return seen.size > 1 && seen.size < col.count;
}

export const DEFAULT_RANKING: RankingSpec = { terms: [], method: 'percentile', missing: 'worst' };

/**
 * A categorical column named like a backbone / scaffold id, whose values repeat (several
 * sequences per backbone).
 *
 * A column has to carry a usable grouping to be picked: pipelines ship tables with the
 * `backbone` column declared and never filled, and detecting that one put every design
 * in the same (empty) backbone, which silently turned the limit off.
 */
export function guessBackboneColumn(dataset: Dataset): string | null {
    const candidates = dataset.columns.filter(
        (c) => (c.kind === 'category' || c.kind === 'text') && c.key !== dataset.idKey && c.key !== dataset.groupKey && groupsRows(c, dataset.rows),
    );
    // The grouping measured on the structures wins over any column of the table.
    const named = [new RegExp(`^${BACKBONE_3D_KEY}$`), /^backbone(_?id)?$/i, /^(bb|scaffold|parent)(_?id)?$/i, /backbone/i, /scaffold/i];
    for (const p of named) {
        const c = candidates.find((x) => p.test(x.key));
        if (c) return c.key;
    }
    return null;
}

/** The backbone column the spec means for this table, or null when there is none / the limit is off. */
export function backboneColumn(dataset: Dataset, spec: RankingSpec): string | null {
    if ((spec.perBackbone ?? DEFAULT_PER_BACKBONE) <= 0) return null;
    const key = spec.backboneKey === undefined ? guessBackboneColumn(dataset) : spec.backboneKey;
    return key && column(dataset, key) ? key : null;
}

export interface RankedRow {
    row: DatasetRow;
    /** 1-based; ties share the rank of the first ("1, 2, 2, 4"). */
    rank: number;
    /** Weighted mean of the term scores, 0–100. */
    score: number;
    /** Per term (same order as `terms`): the 0–100 scale (null when missing) and its share of the score. */
    parts: { scaled: number | null; contribution: number }[];
    /** Its backbone ('' when unknown or no limit) and its place among that backbone's designs (1 = best). */
    backbone: string;
    backboneRank: number;
}

export interface RankingResult {
    /** Terms actually used: known numeric columns with weight > 0, in the spec's order. */
    terms: (RankTerm & { inverted: boolean; share: number })[];
    /** In the ranking, best first. */
    ranked: RankedRow[];
    /** Scored, but left out because their backbone already had `perBackbone` better designs (rank 0). */
    excluded: RankedRow[];
    /** Ranked and excluded rows alike. */
    byId: Map<string, RankedRow>;
    backboneKey: string | null;
    perBackbone: number;
}

export const isInverted = (t: RankTerm): boolean => t.invert ?? lowerIsBetter(t.key);

/** Scales one column's values over the candidates; returns a function value → 0–100 (higher = better). */
function scaler(values: number[], method: RankMethod, inverted: boolean): (v: number) => number {
    const sorted = [...values].sort((a, b) => a - b);
    const n = sorted.length;
    let f: (v: number) => number;
    if (method === 'minmax') {
        const lo = sorted[0] ?? 0;
        const hi = sorted[n - 1] ?? 0;
        f = (v) => (hi > lo ? (100 * (v - lo)) / (hi - lo) : 50);
    } else if (method === 'zscore') {
        const mean = sorted.reduce((a, b) => a + b, 0) / Math.max(1, n);
        const sd = Math.sqrt(sorted.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1));
        f = (v) => (sd > 0 ? 50 + (50 * Math.max(-3, Math.min(3, (v - mean) / sd))) / 3 : 50);
    } else {
        // Mid-rank percentile: ties count half, so flipping the direction is exactly 100 − p.
        const bound = (v: number, strict: boolean) => {
            let lo = 0;
            let hi = n;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (strict ? sorted[mid]! < v : sorted[mid]! <= v) lo = mid + 1;
                else hi = mid;
            }
            return lo;
        };
        f = (v) => (n <= 1 ? 50 : (100 * (bound(v, true) + bound(v, false))) / 2 / n);
    }
    return (v) => {
        const x = Math.max(0, Math.min(100, f(v)));
        return inverted ? 100 - x : x;
    };
}

export function computeRanking(rows: DatasetRow[], spec: RankingSpec, dataset: Dataset): RankingResult {
    const numericKeys = new Set(dataset.columns.filter((c) => c.kind === 'number').map((c) => c.key));
    const backboneKey = backboneColumn(dataset, spec);
    const perBackbone = backboneKey ? (spec.perBackbone ?? DEFAULT_PER_BACKBONE) : 0;
    const used = spec.terms.filter((t) => t.weight > 0 && numericKeys.has(t.key));
    const total = used.reduce((a, t) => a + t.weight, 0) || 1;
    const terms = used.map((t) => ({ ...t, inverted: isInverted(t), share: t.weight / total }));
    const scales = terms.map((t) => {
        const values: number[] = [];
        for (const r of rows) {
            const v = numberOf(r, t.key);
            if (v !== null) values.push(v);
        }
        return scaler(values, spec.method, t.inverted);
    });

    const scored: RankedRow[] = rows.map((row) => {
        const scaled = terms.map((t, i) => {
            const v = numberOf(row, t.key);
            return v === null ? null : scales[i]!(v);
        });
        // "skip" re-weights over the columns this design has; "worst" counts a hole as 0.
        const weightHere = spec.missing === 'skip' ? terms.reduce((a, t, i) => a + (scaled[i] === null ? 0 : t.share), 0) || 1 : 1;
        const parts = terms.map((t, i) => ({ scaled: scaled[i]!, contribution: ((scaled[i] ?? 0) * t.share) / weightHere }));
        return { row, rank: 0, score: parts.reduce((a, p) => a + p.contribution, 0), parts, backbone: backboneKey ? stringOf(row, backboneKey) : '', backboneRank: 0 };
    });
    // Best first; equal scores keep the file's order so the ranking is stable.
    scored.sort((a, b) => b.score - a.score || a.row.index - b.row.index);

    // Diversity: walking best-first, a backbone stops entering once it has `perBackbone`
    // designs in. Scores are not recomputed: the scale stays the one of all filtered designs.
    const seen = new Map<string, number>();
    const ranked: RankedRow[] = [];
    const excluded: RankedRow[] = [];
    for (const r of scored) {
        // A design without a backbone value is its own backbone: never limited.
        const n = r.backbone ? (seen.get(r.backbone) ?? 0) + 1 : 1;
        if (r.backbone) seen.set(r.backbone, n);
        r.backboneRank = n;
        if (perBackbone > 0 && n > perBackbone) excluded.push(r);
        else ranked.push(r);
    }
    ranked.forEach((r, i) => {
        const prev = ranked[i - 1];
        r.rank = prev && Math.abs(prev.score - r.score) < 1e-9 ? prev.rank : i + 1;
    });
    return { terms, ranked, excluded, byId: new Map(scored.map((r) => [r.row.id, r])), backboneKey, perBackbone };
}
