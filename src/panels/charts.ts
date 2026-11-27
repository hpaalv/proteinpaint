/**
 * ChartSpec → ECharts option.
 *
 * One builder per chart type, all sharing the same axes, tooltip and legend styling,
 * so a panel of six different charts still reads as one figure. The vocabulary
 * follows the user's Bokeh figures (analysis_part1.py): quiet axes, white-outlined
 * markers, dotted reference lines, KDE violins with a quartile bar and a median dot,
 * value labels over bars, sequential ramps with a colour bar.
 *
 * Every point carries its row id, so clicking a mark selects that design and the 3D
 * cells follow it.
 */

import type { EChartsOption } from 'echarts';
import type { Dataset, DatasetRow } from '@/dataset/types';
import { column, numberOf, stringOf } from '@/dataset/types';
import {
    binCount,
    finite,
    histogram,
    kde,
    linearFit,
    mean,
    pearson,
    quantileSorted,
    quartiles,
    sem,
    spearman,
    swarmOffsets,
} from './stats';
import { alpha, FONT, MONO, ramp, rampColors, seriesColor, THEMES, type ChartTheme } from './theme';
import { computeRanking, type RankingSpec } from '@/dataset/ranking';
import { CHART_TYPES, DEFAULT_CHART, lowerIsBetter, type Aggregate, type ChartSpec, type Gate } from './types';

export interface ChartContext {
    dataset: Dataset;
    /** Rows after the global filters. */
    rows: DatasetRow[];
    /** Selected row ids; non-empty dims everything else. */
    selection: Set<string>;
    /** Row under the cursor anywhere in the app. */
    hovered: string | null;
    theme: ChartTheme;
    /** Scales every font size — small cells need smaller type. */
    fontScale: number;
    /** The panel's base font sizes. */
    fonts?: Partial<typeof DEFAULT_FONTS>;
    /** Hides legends and axis names in a very small cell. */
    compact: boolean;
    /** The panel letters the cell's top-left corner, so the title starts further right. */
    lettered?: boolean;
    /**
     * Histogram only: the range filter on its own metric. `rows` then ignore it, so every
     * bin stays on screen (bins outside dimmed) and neighbours can still be clicked.
     */
    ownRange?: { min: number; max: number };
    /** Ranking chart: the session's ranking (columns, weights) and the chosen designs, starred. */
    ranking?: RankingSpec;
    chosen?: Set<string>;
}

export interface BuiltChart {
    option: EChartsOption;
    /** Why the chart is empty, when it is. */
    empty: string | null;
}

const labelOf = (d: Dataset, key: string | undefined, fallback = ''): string => {
    const c = column(d, key);
    return c ? (c.unit ? `${c.label} (${c.unit})` : c.label) : fallback;
};

const fmt = (v: number, digits = 3): string => {
    if (!Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a >= 1000) return v.toLocaleString('pt-BR', { maximumFractionDigits: 0 });
    if (a >= 10) return v.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
    if (a === 0) return '0';
    return v.toLocaleString('pt-BR', { maximumSignificantDigits: digits });
};

// ---------------------------------------------------------------------------
// Shared styling
// ---------------------------------------------------------------------------

/** Base font sizes (px at full cell size), set per panel; read while one chart is built. */
export const DEFAULT_FONTS = { title: 13, axis: 11, tick: 10.5, legend: 11 };
let F = DEFAULT_FONTS;

function textStyle(t: ChartTheme, size: number, muted = false) {
    return { fontFamily: FONT, fontSize: size, color: muted ? t.textMuted : t.text };
}

function axis(t: ChartTheme, s: number, name: string | undefined, options: { grid?: boolean; category?: boolean; rotated?: boolean } = {}) {
    return {
        name: name || undefined,
        nameLocation: 'middle' as const,
        // Rotated category labels need the axis name pushed further out or they collide.
        nameGap: ((options.rotated ? 62 : 30) + (F.tick - 10.5) * 1.6) * s,
        nameTextStyle: { ...textStyle(t, F.axis * s, true), fontWeight: 500 as const },
        axisLine: { show: true, lineStyle: { color: t.axis, width: 1 } },
        axisTick: { show: !options.category, lineStyle: { color: t.axis }, length: 4 * s },
        axisLabel: { ...textStyle(t, F.tick * s, true), hideOverlap: true, margin: 7 * s },
        splitLine: { show: options.grid !== false, lineStyle: { color: t.grid, width: 1 } },
        axisPointer: { show: false },
    };
}

function tooltipBase(t: ChartTheme, s: number) {
    return {
        backgroundColor: t.tooltipBg,
        borderColor: t.tooltipBorder,
        borderWidth: 1,
        padding: [7, 10] as [number, number],
        extraCssText: 'box-shadow: 0 10px 30px -8px rgba(0,0,0,0.45); border-radius: 8px; backdrop-filter: blur(8px);',
        textStyle: textStyle(t, 11.5 * s),
        confine: true,
        appendToBody: true,
        transitionDuration: 0.18,
    };
}

function legend(t: ChartTheme, s: number, show: boolean, data?: string[]) {
    return {
        show,
        type: 'scroll' as const,
        top: 2 * s,
        right: 4 * s,
        // Shares the top row with the title (left): a long legend pages instead of
        // running over it.
        width: '55%',
        itemWidth: 10 * s,
        itemHeight: 10 * s,
        itemGap: 10 * s,
        icon: 'roundRect',
        textStyle: textStyle(t, F.legend * s, true),
        pageTextStyle: textStyle(t, 10 * s, true),
        pageIconColor: t.textMuted,
        pageIconInactiveColor: t.axis,
        pageIconSize: 9 * s,
        ...(data ? { data } : {}),
    };
}

function titleBlock(spec: ChartSpec, t: ChartTheme, s: number, lettered = false) {
    if (!spec.title && !spec.subtitle) return undefined;
    return {
        text: spec.title || undefined,
        subtext: spec.subtitle || undefined,
        left: lettered ? 20 * s : 0,
        top: 0,
        textStyle: { ...textStyle(t, F.title * s), fontWeight: 600 as const },
        subtextStyle: textStyle(t, 11 * s, true),
    };
}

function gridFor(spec: ChartSpec, s: number, extra: { left?: number; right?: number; top?: number; bottom?: number } = {}) {
    const hasTitle = Boolean(spec.title || spec.subtitle);
    return {
        left: extra.left ?? 8,
        right: extra.right ?? 14,
        top: (extra.top ?? 8) + (hasTitle ? 26 * s : 0) + (spec.showLegend === false ? 0 : 14 * s),
        bottom: extra.bottom ?? 8,
        // ECharts 6: keep labels and axis names inside the cell (containLabel kept the names out).
        outerBoundsMode: 'same' as const, outerBoundsContain: 'all' as const,
    };
}

/** Dotted reference lines, as `markLine` data. */
function referenceLines(spec: ChartSpec, t: ChartTheme, s: number) {
    if (!spec.reference?.length) return undefined;
    return {
        silent: true,
        symbol: 'none',
        animation: false,
        label: {
            show: true,
            position: 'insideEndTop' as const,
            formatter: (p: { data: { label?: string; value?: number } }) => p.data.label ?? fmt(p.data.value ?? 0),
            ...textStyle(t, 10 * s, true),
        },
        lineStyle: { color: t.reference, type: 'dotted' as const, width: 1.5 },
        data: spec.reference.map((r) => ({ [r.axis === 'x' ? 'xAxis' : 'yAxis']: r.value, label: r.label, lineStyle: r.color ? { color: r.color } : undefined })),
    };
}

/** Marker opacity: dim everything outside the selection, lift the hovered row. */
function itemOpacity(ctx: ChartContext, rowId: string, base: number): number {
    if (ctx.hovered === rowId) return 1;
    if (ctx.selection.size === 0) return base;
    return ctx.selection.has(rowId) ? 1 : base * 0.18;
}

/**
 * Rows grouped by a categorical column, in a stable order. `slot` is the category's
 * position in the whole column, not among the groups present: it picks the colour, so a
 * protocol keeps its colour in every chart even where filters or missing values leave
 * other protocols out.
 */
function groupRows(rows: DatasetRow[], key: string | undefined, dataset: Dataset): { name: string; rows: DatasetRow[]; slot: number }[] {
    if (!key) return [{ name: '', rows, slot: 0 }];
    const col = column(dataset, key);
    const map = new Map<string, DatasetRow[]>();
    for (const r of rows) {
        const v = stringOf(r, key) || '—';
        const list = map.get(v);
        if (list) list.push(r);
        else map.set(v, [r]);
    }
    const order = col?.categories ?? [...map.keys()].sort();
    const out = order.flatMap((name, slot) => (map.has(name) ? [{ name, rows: map.get(name)!, slot }] : []));
    let extra = order.length;
    for (const [name, rs] of map) if (!order.includes(name)) out.push({ name, rows: rs, slot: extra++ });
    return out;
}

function aggregateOf(values: number[], how: Aggregate): number {
    if (how === 'count') return values.length;
    if (values.length === 0) return NaN;
    switch (how) {
        case 'mean':
            return mean(values);
        case 'median':
            return quantileSorted([...values].sort((a, b) => a - b), 0.5);
        case 'max':
            return Math.max(...values);
        case 'min':
            return Math.min(...values);
        case 'sum':
            return values.reduce((a, b) => a + b, 0);
    }
}

const AGGREGATE_LABELS: Record<Aggregate, string> = { mean: 'média', median: 'mediana', max: 'máximo', min: 'mínimo', count: 'contagem', sum: 'soma' };

/** The tooltip body for one design: its name plus the columns the chart uses. */
function rowTooltip(ctx: ChartContext, row: DatasetRow, keys: (string | undefined)[]): string {
    const t = ctx.theme;
    const seen = new Set<string>();
    const lines: string[] = [];
    for (const k of keys) {
        if (!k || seen.has(k)) continue;
        seen.add(k);
        const col = column(ctx.dataset, k);
        if (!col) continue;
        const v = row.values[k];
        const text = typeof v === 'number' ? `${fmt(v)}${col.unit ? ` ${col.unit}` : ''}` : v === null ? '—' : String(v);
        lines.push(
            `<div style="display:flex;gap:10px;justify-content:space-between"><span style="color:${t.textMuted}">${col.label}</span><span style="font-family:${MONO}">${text}</span></div>`,
        );
    }
    const name = row.id;
    const file = row.structurePath ? `<div style="color:${t.textMuted};font-size:10px;margin-top:3px">clique para abrir a estrutura</div>` : '';
    return `<div style="font-weight:600;margin-bottom:4px;max-width:320px;word-break:break-all">${name}</div>${lines.join('')}${file}`;
}

// ---------------------------------------------------------------------------
// Scatter
// ---------------------------------------------------------------------------

interface Point {
    value: [number, number];
    rowId: string;
    row: DatasetRow;
}

function buildScatter(spec: ChartSpec, ctx: ChartContext): BuiltChart {
    const { dataset, rows, theme: t } = ctx;
    const s = ctx.fontScale;
    const xKey = spec.x!;
    const yKey = spec.y!;
    const sizeKey = spec.size;
    const colorKey = spec.color;
    const colorCol = column(dataset, colorKey);
    const numericColor = colorCol?.kind === 'number';
    const base = spec.opacity ?? DEFAULT_CHART.opacity;
    const markerSize = spec.markerSize ?? DEFAULT_CHART.markerSize;

    const points: Point[] = [];
    for (const r of rows) {
        const x = numberOf(r, xKey);
        const y = numberOf(r, yKey);
        if (x === null || y === null) continue;
        points.push({ value: [x, y], rowId: r.id, row: r });
    }
    if (points.length === 0) return { option: {}, empty: 'Nenhuma linha tem as duas métricas.' };

    const sizeRange = sizeKey ? column(dataset, sizeKey)?.range : undefined;
    const symbolSize = (p: Point) => {
        if (!sizeKey || !sizeRange) return markerSize;
        const v = numberOf(p.row, sizeKey);
        if (v === null) return markerSize * 0.5;
        const t01 = sizeRange[1] > sizeRange[0] ? (v - sizeRange[0]) / (sizeRange[1] - sizeRange[0]) : 0.5;
        // Area-proportional, so a value twice as large looks twice as heavy.
        return markerSize * (0.55 + Math.sqrt(t01) * 1.15);
    };

    const groupKey = numericColor ? spec.group : (colorKey ?? spec.group);
    const groups = groupRows(points.map((p) => p.row), groupKey, dataset);
    const byId = new Map(points.map((p) => [p.rowId, p]));

    const series: Record<string, unknown>[] = [];
    const labelTop = spec.labelTop ?? 0;
    const labelled = new Set(
        labelTop > 0
            ? [...points]
                  .sort((a, b) => b.value[1] - a.value[1])
                  .slice(0, labelTop)
                  .map((p) => p.rowId)
            : [],
    );

    const mkItem = (p: Point, color: string) => ({
        value: p.value,
        rowId: p.rowId,
        name: p.rowId,
        symbolSize: symbolSize(p),
        itemStyle: {
            color,
            opacity: itemOpacity(ctx, p.rowId, base),
            borderColor: t.markerStroke,
            borderWidth: ctx.selection.has(p.rowId) || ctx.hovered === p.rowId ? 1.8 : 1,
            ...(ctx.hovered === p.rowId ? { shadowBlur: 10, shadowColor: color } : {}),
        },
        label: labelled.has(p.rowId)
            ? { show: true, formatter: shortName(p.rowId), position: 'right' as const, ...textStyle(t, 9.5 * s, true), distance: 4 }
            : { show: false },
    });

    if (numericColor && colorKey) {
        const range = colorCol?.range ?? [0, 1];
        // 'ocean' starts at white, which disappears on the dark theme: pick a ramp
        // that stays visible unless the user chose one.
        const colorRamp = spec.ramp ?? (t.id === 'dark' ? 'viridis' : DEFAULT_CHART.ramp);
        series.push({
            type: 'scatter',
            name: colorCol?.label,
            data: points.map((p) => {
                const v = numberOf(p.row, colorKey);
                const t01 = range[1] > range[0] && v !== null ? (v - range[0]) / (range[1] - range[0]) : 0.5;
                return mkItem(p, v === null ? t.axis : ramp(colorRamp, t01));
            }),
            emphasis: { scale: 1.25, focus: 'none' },
            animationDuration: 320,
        });
    } else {
        groups.forEach((g) => {
            const color = seriesColor(spec.palette ?? DEFAULT_CHART.palette, g.slot);
            series.push({
                type: 'scatter',
                name: g.name || labelOf(dataset, yKey),
                // Series colour too, so the legend swatch matches the points.
                itemStyle: { color },
                data: g.rows.map((r) => byId.get(r.id)).filter((p): p is Point => Boolean(p)).map((p) => mkItem(p, color)),
                emphasis: { scale: 1.25, focus: 'none' },
                animationDuration: 320,
            });
        });
    }

    if (spec.trend) {
        const fit = linearFit(points.map((p) => p.value[0]), points.map((p) => p.value[1]));
        if (fit) {
            series.push({
                type: 'line',
                name: 'tendência',
                data: fit.line,
                showSymbol: false,
                silent: true,
                lineStyle: { color: t.reference, width: 1.5, type: 'dashed' },
                tooltip: { show: false },
                z: 1,
            });
        }
    }
    if (spec.reference?.length) {
        series.push({ type: 'line', data: [], markLine: referenceLines(spec, t, s), silent: true, tooltip: { show: false } });
    }

    const r = spec.showStats ? pearson(points.map((p) => p.value[0]), points.map((p) => p.value[1])) : NaN;

    return {
        empty: null,
        option: {
            title: titleBlock(spec, t, s, ctx.lettered),
            grid: gridFor(spec, s, { right: numericColor ? 58 * s : 14, bottom: 6 }),
            tooltip: {
                ...tooltipBase(t, s),
                trigger: 'item',
                formatter: (p: { data?: { rowId?: string } }) => {
                    const row = rows.find((x) => x.id === p.data?.rowId);
                    return row ? rowTooltip(ctx, row, [xKey, yKey, colorKey, sizeKey, spec.group]) : '';
                },
            },
            legend: { ...legend(t, s, spec.showLegend !== false && !ctx.compact && groups.length > 1 && !numericColor) },
            xAxis: { type: spec.xLog ? 'log' : 'value', scale: true, ...axis(t, s, spec.xLabel || (ctx.compact ? undefined : labelOf(dataset, xKey)), { grid: spec.showGrid !== false }), ...rangeOf(spec.xRange) },
            yAxis: { type: spec.yLog ? 'log' : 'value', scale: true, ...axis(t, s, spec.yLabel || (ctx.compact ? undefined : labelOf(dataset, yKey)), { grid: spec.showGrid !== false }), ...rangeOf(spec.yRange) },
            ...(numericColor && colorCol?.range
                ? {
                      visualMap: {
                          type: 'continuous',
                          min: colorCol.range[0],
                          max: colorCol.range[1],
                          calculable: true,
                          orient: 'vertical',
                          right: 4 * s,
                          top: 'middle',
                          itemWidth: 10 * s,
                          itemHeight: 90 * s,
                          text: [fmt(colorCol.range[1]), fmt(colorCol.range[0])],
                          textStyle: textStyle(t, 10 * s, true),
                          inRange: { color: rampColors(spec.ramp ?? (t.id === 'dark' ? 'viridis' : DEFAULT_CHART.ramp)) },
                          // Colours are already baked per item; this is the colour bar.
                          seriesIndex: [],
                      },
                  }
                : {}),
            brush: ctx.compact ? undefined : { toolbox: ['rect', 'polygon', 'keep', 'clear'], xAxisIndex: 0, yAxisIndex: 0, throttleType: 'debounce', throttleDelay: 120, brushStyle: { borderColor: '#4CC9F0', borderWidth: 1, color: 'rgba(76,201,240,0.10)' } },
            toolbox: { show: false },
            labelLayout: { hideOverlap: true },
            series: series as EChartsOption['series'],
            graphic: spec.showStats && Number.isFinite(r) ? statBadge(`r = ${r.toFixed(2)} · n = ${points.length}`, t, s, (spec.title ? 28 : 4) * s) : undefined,
        } as unknown as EChartsOption,
    };
}

const shortName = (id: string): string => (id.length > 22 ? `${id.slice(0, 10)}…${id.slice(-9)}` : id);

function rangeOf(r: [number | null, number | null] | undefined) {
    if (!r) return {};
    return { ...(r[0] !== null ? { min: r[0] } : {}), ...(r[1] !== null ? { max: r[1] } : {}) };
}

/** Top-left, under the title: the bottom right belongs to the x axis and the legend. */
function statBadge(text: string, t: ChartTheme, s: number, top: number) {
    return [
        {
            type: 'text' as const,
            left: 2,
            top,
            silent: true,
            style: { text, fontFamily: MONO, fontSize: 10.5 * s, fill: t.textMuted },
        },
    ];
}

// ---------------------------------------------------------------------------
// Histogram
// ---------------------------------------------------------------------------

function buildHistogram(spec: ChartSpec, ctx: ChartContext): BuiltChart {
    const { dataset, rows, theme: t } = ctx;
    const s = ctx.fontScale;
    const key = spec.x!;
    const all = finite(rows.map((r) => numberOf(r, key)));
    if (all.length === 0) return { option: {}, empty: 'Sem valores numéricos nessa coluna.' };

    const domain: [number, number] = [Math.min(...all), Math.max(...all)];
    const bins = spec.bins && spec.bins > 0 ? spec.bins : binCount(all);
    const groups = groupRows(rows, spec.group, dataset);
    const series = groups.map((g, i) => {
        const values = finite(g.rows.map((r) => numberOf(r, key)));
        const h = histogram(values, bins, domain);
        const color = seriesColor(spec.palette ?? DEFAULT_CHART.palette, g.slot);
        return {
            type: 'bar' as const,
            name: g.name || 'designs',
            // `bin` carries the edges, so a click filters to exactly what the bar counts.
            data: h.centers.map((c, j) => {
                const out = ctx.ownRange && (c < ctx.ownRange.min || c > ctx.ownRange.max);
                return { value: [c, h.counts[j]!], bin: [h.edges[j]!, h.edges[j + 1]!], ...(out ? { itemStyle: { opacity: 0.18 } } : {}) };
            }),
            // Every series spans its bins exactly and overlaps the others (translucent):
            // side-by-side bars shifted each group off the bin it counts.
            barWidth: '96%',
            barGap: '-100%',
            itemStyle: { color: alpha(color, groups.length > 1 ? 0.62 : 0.88), borderColor: color, borderWidth: groups.length > 1 ? 1 : 0, borderRadius: [3, 3, 0, 0] },
            emphasis: { itemStyle: { color } },
            markLine: i === 0 ? referenceLines(spec, t, s) : undefined,
            animationDuration: 320,
        };
    });

    return {
        empty: null,
        option: {
            title: titleBlock(spec, t, s, ctx.lettered),
            grid: gridFor(spec, s),
            tooltip: {
                ...tooltipBase(t, s),
                trigger: 'axis',
                axisPointer: { type: 'shadow', shadowStyle: { color: alpha(t.textMuted, 0.08) } },
                formatter: (ps: { seriesName: string; value: [number, number]; color: string }[]) => {
                    const head = `<div style="font-weight:600;margin-bottom:3px">${labelOf(dataset, key)} ≈ ${fmt(ps[0]?.value[0] ?? 0)}</div>`;
                    const hint = `<div style="margin-top:4px;color:${t.textMuted};font-size:${10 * s}px">clique: filtrar · shift+clique: estender</div>`;
                    return head + ps.map((p) => `<div style="display:flex;gap:10px;justify-content:space-between"><span style="color:${p.color}">${p.seriesName}</span><span style="font-family:${MONO}">${p.value[1]}</span></div>`).join('') + (ctx.compact ? '' : hint);
                },
            },
            legend: legend(t, s, spec.showLegend !== false && !ctx.compact && groups.length > 1),
            xAxis: { type: 'value', scale: true, ...axis(t, s, spec.xLabel || (ctx.compact ? undefined : labelOf(dataset, key)), { grid: false }), ...rangeOf(spec.xRange) },
            yAxis: { type: 'value', ...axis(t, s, spec.yLabel || (ctx.compact ? undefined : 'designs'), { grid: spec.showGrid !== false }), ...rangeOf(spec.yRange) },
            series: series as EChartsOption['series'],
        } as unknown as EChartsOption,
    };
}

// ---------------------------------------------------------------------------
// Violin and box
// ---------------------------------------------------------------------------

interface GroupStats {
    name: string;
    slot: number;
    rows: DatasetRow[];
    values: number[];
    q: ReturnType<typeof quartiles>;
    density: ReturnType<typeof kde>;
}

function groupStats(spec: ChartSpec, ctx: ChartContext): GroupStats[] {
    const yKey = spec.y!;
    return groupRows(ctx.rows, spec.x, ctx.dataset)
        .map((g) => {
            const values = finite(g.rows.map((r) => numberOf(r, yKey)));
            return { name: g.name || labelOf(ctx.dataset, yKey), slot: g.slot, rows: g.rows, values, q: quartiles(values), density: kde(values) };
        })
        .filter((g) => g.values.length > 0);
}

/** Above this many designs a violin/box draws no points unless asked to. */
export const POINTS_LIMIT = 1500;

function buildDistribution(spec: ChartSpec, ctx: ChartContext, violin: boolean): BuiltChart {
    const { dataset, theme: t } = ctx;
    const s = ctx.fontScale;
    const groups = groupStats(spec, ctx);
    if (groups.length === 0) return { option: {}, empty: 'Sem valores para distribuir.' };
    const yKey = spec.y!;
    const palette = spec.palette ?? DEFAULT_CHART.palette;
    // Thousands of points turn a swarm into a solid wall: off by default past that.
    const crowded = ctx.rows.length > POINTS_LIMIT;
    const showPoints = spec.showPoints ?? (!violin && !crowded);
    const showBox = spec.showBox ?? true;

    const all = groups.flatMap((g) => g.values);
    const lo = Math.min(...all);
    const hi = Math.max(...all);

    const series: Record<string, unknown>[] = [];
    const rotateX = groups.length > 4 || groups.some((g) => g.name.length > 7);

    if (violin) {
        // Custom polygons: one mirrored KDE per group, drawn in pixel space so the
        // width is independent of the value scale (as the Bokeh _violin does).
        series.push({
            type: 'custom',
            name: 'densidade',
            silent: true,
            z: 1,
            renderItem: (params: { dataIndex: number }, api: { coord: (v: number[]) => number[]; size: (v: number[]) => number[] }) => {
                const g = groups[params.dataIndex];
                if (!g?.density) return { type: 'group', children: [] };
                const half = (api.size([1, 0])[0] ?? 40) * 0.42;
                const right: number[][] = [];
                const left: number[][] = [];
                for (let i = 0; i < g.density.grid.length; i++) {
                    const [cx, cy] = api.coord([params.dataIndex, g.density.grid[i]!]);
                    const d = g.density.values[i]! * half;
                    right.push([cx! + d, cy!]);
                    left.push([cx! - d, cy!]);
                }
                const color = seriesColor(palette, groups[params.dataIndex]?.slot ?? params.dataIndex);
                return {
                    type: 'polygon',
                    shape: { points: [...right, ...left.reverse()] },
                    style: { fill: alpha(color, 0.5), stroke: color, lineWidth: 1.2 },
                };
            },
            data: groups.map((g) => [0, g.q?.median ?? 0, g.name]),
            animationDuration: 320,
        });
    }

    if (showBox) {
        series.push({
            type: 'custom',
            name: 'quartis',
            silent: true,
            z: 3,
            renderItem: (params: { dataIndex: number }, api: { coord: (v: number[]) => number[]; size: (v: number[]) => number[] }) => {
                const g = groups[params.dataIndex];
                if (!g?.q) return { type: 'group', children: [] };
                const slot = api.size([1, 0])[0] ?? 40;
                const color = seriesColor(palette, groups[params.dataIndex]?.slot ?? params.dataIndex);
                const [cx] = api.coord([params.dataIndex, 0]);
                const y = (v: number) => api.coord([params.dataIndex, v])[1]!;
                const boxW = violin ? slot * 0.1 : slot * 0.34;
                const children: Record<string, unknown>[] = [
                    // Whiskers.
                    { type: 'line', shape: { x1: cx, y1: y(g.q.lower), x2: cx, y2: y(g.q.upper) }, style: { stroke: violin ? t.text : color, lineWidth: 1.2, opacity: 0.8 } },
                    // Interquartile body.
                    {
                        type: 'rect',
                        shape: { x: cx! - boxW / 2, y: y(g.q.q3), width: boxW, height: Math.max(1, y(g.q.q1) - y(g.q.q3)) },
                        style: violin ? { fill: t.text, opacity: 0.85 } : { fill: alpha(color, 0.35), stroke: color, lineWidth: 1.4 },
                    },
                    // Median dot — the white circle of the reference violins.
                    { type: 'circle', shape: { cx, cy: y(g.q.median), r: Math.max(2.5, 3.2 * s) }, style: { fill: ctx.theme.background === 'transparent' ? '#fff' : t.background, stroke: violin ? t.text : color, lineWidth: 1.6 } },
                ];
                return { type: 'group', children };
            },
            data: groups.map((g) => [0, g.q?.median ?? 0]),
            animationDuration: 320,
        });
    }

    if (showPoints) {
        groups.forEach((g, i) => {
            const color = seriesColor(palette, g.slot);
            const span = 0.3;
            const offs = swarmOffsets(g.values, span, Math.max(0.012, (hi - lo) / 90));
            const rows = g.rows.filter((r) => numberOf(r, yKey) !== null);
            series.push({
                type: 'scatter',
                name: g.name,
                z: 4,
                symbolSize: (spec.markerSize ?? DEFAULT_CHART.markerSize) * 0.62,
                data: rows.map((r, j) => ({
                    value: [i + (offs[j] ?? 0), numberOf(r, yKey)!],
                    rowId: r.id,
                    itemStyle: {
                        color: violin ? t.text : color,
                        opacity: itemOpacity(ctx, r.id, violin ? 0.45 : 0.75),
                        borderColor: t.markerStroke,
                        borderWidth: 0.6,
                    },
                })),
                emphasis: { scale: 1.6 },
                animationDuration: 320,
            });
        });
    } else {
        // The y scale comes from series data, and without points that is only the medians:
        // two invisible points at the extremes of the density keep the whole shape in view.
        const ends = groups.flatMap((g) => (g.density ? [g.density.grid[0]!, g.density.grid[g.density.grid.length - 1]!] : g.values));
        series.push({ type: 'scatter', silent: true, symbolSize: 0, tooltip: { show: false }, data: [[0, Math.min(lo, ...ends)], [0, Math.max(hi, ...ends)]] });
    }
    if (!showPoints && ctx.selection.size > 0 && ctx.selection.size <= 200) {
        // No points drawn, but the designs clicked elsewhere still show where they fall.
        groups.forEach((g, i) => {
            const picked = g.rows.filter((r) => ctx.selection.has(r.id) && numberOf(r, yKey) !== null);
            if (picked.length === 0) return;
            series.push({
                type: 'scatter',
                name: g.name,
                z: 5,
                symbol: 'diamond',
                symbolSize: (spec.markerSize ?? DEFAULT_CHART.markerSize) * 1.3,
                data: picked.map((r) => ({ value: [i, numberOf(r, yKey)!], rowId: r.id })),
                itemStyle: { color: t.text, borderColor: seriesColor(palette, g.slot), borderWidth: 2 },
            });
        });
    }

    return {
        empty: null,
        option: {
            title: titleBlock(spec, t, s, ctx.lettered),
            grid: gridFor(spec, s, { bottom: 10 }),
            tooltip: {
                ...tooltipBase(t, s),
                trigger: 'item',
                formatter: (p: { data?: { rowId?: string }; dataIndex: number; seriesType: string }) => {
                    if (p.data?.rowId) {
                        const row = ctx.rows.find((x) => x.id === p.data!.rowId);
                        return row ? rowTooltip(ctx, row, [spec.x, yKey, spec.color]) : '';
                    }
                    const g = groups[p.dataIndex];
                    if (!g?.q) return '';
                    const line = (k: string, v: number) => `<div style="display:flex;gap:12px;justify-content:space-between"><span style="color:${t.textMuted}">${k}</span><span style="font-family:${MONO}">${fmt(v)}</span></div>`;
                    return `<div style="font-weight:600;margin-bottom:4px">${g.name}</div>${line('n', g.q.n)}${line('mediana', g.q.median)}${line('q1–q3', g.q.q1)}${line('', g.q.q3)}${line('média', g.q.mean)}`;
                },
            },
            legend: legend(t, s, false),
            xAxis: {
                type: 'value',
                min: -0.5,
                max: groups.length - 0.5,
                ...axis(t, s, spec.xLabel || (ctx.compact ? undefined : labelOf(dataset, spec.x)), { grid: false, category: true, rotated: rotateX }),
                axisLabel: {
                    ...textStyle(t, 10.5 * s, true),
                    // Groups sit at 0, 1, 2…; ticks generated from min (-0.5) would put each
                    // name half a group to the left, so the labels are pinned to the centres.
                    customValues: groups.map((_, i) => i),
                    margin: 9 * s,
                    hideOverlap: true,
                    formatter: (v: number) => groups[Math.round(v)]?.name ?? '',
                    rotate: rotateX ? 35 : 0,
                },
                axisTick: { show: false },
            },
            yAxis: {
                type: 'value',
                scale: true,
                // Padding as a percentage keeps round tick values (a raw min of
                // 0.68399999 is what an explicit min produces).
                boundaryGap: ['7%', '7%'],
                ...axis(t, s, spec.yLabel || (ctx.compact ? undefined : labelOf(dataset, yKey)), { grid: spec.showGrid !== false }),
                ...rangeOf(spec.yRange),
            },
            series: series as EChartsOption['series'],
        } as unknown as EChartsOption,
    };
}

// ---------------------------------------------------------------------------
// Bars
// ---------------------------------------------------------------------------

function buildBar(spec: ChartSpec, ctx: ChartContext): BuiltChart {
    const { dataset, theme: t } = ctx;
    const s = ctx.fontScale;
    const how = spec.aggregate ?? DEFAULT_CHART.aggregate;
    const yKey = spec.y;
    const groups = groupRows(ctx.rows, spec.x, dataset).map((g) => ({
        name: g.name || '—',
        rows: g.rows,
        slot: g.slot,
        value: yKey ? aggregateOf(finite(g.rows.map((r) => numberOf(r, yKey))), how) : g.rows.length,
    }));
    const usable = groups.filter((g) => Number.isFinite(g.value));
    if (usable.length === 0) return { option: {}, empty: 'Nada para agregar.' };

    const sort = spec.sort ?? DEFAULT_CHART.sort;
    const sorted =
        sort === 'natural'
            ? usable
            : [...usable].sort((a, b) => (sort === 'label' ? a.name.localeCompare(b.name, undefined, { numeric: true }) : sort === 'value-asc' ? a.value - b.value : b.value - a.value));
    const limited = spec.limit && spec.limit > 0 ? sorted.slice(0, spec.limit) : sorted;
    const palette = spec.palette ?? DEFAULT_CHART.palette;
    const valueLabel = yKey ? `${labelOf(dataset, yKey)} (${AGGREGATE_LABELS[how]})` : 'designs';
    const rotateBarX = limited.length > 6 || limited.some((g) => g.name.length > 8);

    return {
        empty: null,
        option: {
            title: titleBlock(spec, t, s, ctx.lettered),
            grid: gridFor(spec, s, { bottom: 10 }),
            tooltip: {
                ...tooltipBase(t, s),
                trigger: 'axis',
                axisPointer: { type: 'shadow', shadowStyle: { color: alpha(t.textMuted, 0.08) } },
                formatter: (ps: { name: string; value: number; dataIndex: number }[]) => {
                    const g = limited[ps[0]?.dataIndex ?? 0];
                    if (!g) return '';
                    return `<div style="font-weight:600;margin-bottom:3px">${g.name}</div><div style="display:flex;gap:12px;justify-content:space-between"><span style="color:${t.textMuted}">${valueLabel}</span><span style="font-family:${MONO}">${fmt(g.value)}</span></div><div style="display:flex;gap:12px;justify-content:space-between"><span style="color:${t.textMuted}">designs</span><span style="font-family:${MONO}">${g.rows.length}</span></div>`;
                },
            },
            legend: legend(t, s, false),
            xAxis: {
                type: 'category',
                data: limited.map((g) => g.name),
                ...axis(t, s, spec.xLabel || (ctx.compact ? undefined : labelOf(dataset, spec.x)), { grid: false, category: true, rotated: rotateBarX }),
                axisLabel: { ...textStyle(t, 10.5 * s, true), hideOverlap: true, margin: 8 * s, rotate: rotateBarX ? 38 : 0, interval: 0 },
            },
            yAxis: { type: 'value', ...axis(t, s, spec.yLabel || (ctx.compact ? undefined : valueLabel), { grid: spec.showGrid !== false }), ...rangeOf(spec.yRange) },
            series: [
                {
                    type: 'bar',
                    data: limited.map((g) => ({
                        value: g.value,
                        itemStyle: { color: seriesColor(palette, spec.x ? g.slot : 0), borderRadius: [4, 4, 0, 0], opacity: 0.92 },
                    })),
                    barMaxWidth: 48,
                    label: {
                        show: spec.showValues ?? false,
                        position: 'top',
                        formatter: (p: { value: number }) => fmt(p.value),
                        ...textStyle(t, 10 * s, true),
                    },
                    labelLayout: { hideOverlap: true },
                    emphasis: { itemStyle: { opacity: 1 } },
                    markLine: referenceLines(spec, t, s),
                    animationDuration: 320,
                },
            ] as EChartsOption['series'],
        } as unknown as EChartsOption,
    };
}

function buildStacked(spec: ChartSpec, ctx: ChartContext): BuiltChart {
    const { dataset, theme: t } = ctx;
    const s = ctx.fontScale;
    const xGroups = groupRows(ctx.rows, spec.x, dataset);
    const stackKey = spec.group;
    if (!stackKey) return { option: {}, empty: 'Escolha a coluna que empilha as barras.' };
    const stackGroups = groupRows(ctx.rows, stackKey, dataset);
    const stacks = stackGroups.map((g) => g.name);
    if (xGroups.length === 0) return { option: {}, empty: 'Nada para empilhar.' };
    const normalize = spec.normalize ?? true;
    const palette = spec.palette ?? DEFAULT_CHART.palette;

    const counts = xGroups.map((g) => {
        const total = g.rows.length || 1;
        const per = new Map<string, number>();
        for (const r of g.rows) {
            const k = stringOf(r, stackKey) || '—';
            per.set(k, (per.get(k) ?? 0) + 1);
        }
        return { name: g.name || '—', total: g.rows.length, per, fraction: (k: string) => ((per.get(k) ?? 0) / total) * (normalize ? 100 : 1) };
    });

    return {
        empty: null,
        option: {
            title: titleBlock(spec, t, s, ctx.lettered),
            grid: gridFor(spec, s, { bottom: 10 }),
            tooltip: {
                ...tooltipBase(t, s),
                trigger: 'axis',
                axisPointer: { type: 'shadow', shadowStyle: { color: alpha(t.textMuted, 0.08) } },
                formatter: (ps: { dataIndex: number; seriesName: string; color: string }[]) => {
                    const c = counts[ps[0]?.dataIndex ?? 0];
                    if (!c) return '';
                    const lines = ps
                        .filter((p) => (c.per.get(p.seriesName) ?? 0) > 0)
                        .map((p) => {
                            const n = c.per.get(p.seriesName) ?? 0;
                            const pct = ((n / (c.total || 1)) * 100).toFixed(0);
                            return `<div style="display:flex;gap:12px;justify-content:space-between"><span style="color:${p.color}">${p.seriesName}</span><span style="font-family:${MONO}">${n} · ${pct}%</span></div>`;
                        });
                    return `<div style="font-weight:600;margin-bottom:3px">${c.name} · ${c.total} designs</div>${lines.join('')}`;
                },
            },
            legend: legend(t, s, spec.showLegend !== false && !ctx.compact),
            xAxis: {
                type: 'category',
                data: counts.map((c) => c.name),
                ...axis(t, s, spec.xLabel || (ctx.compact ? undefined : labelOf(dataset, spec.x)), { grid: false, category: true, rotated: counts.length > 4 }),
                axisLabel: { ...textStyle(t, 10.5 * s, true), hideOverlap: true, margin: 8 * s, rotate: counts.length > 4 ? 38 : 0, interval: 0 },
            },
            yAxis: {
                type: 'value',
                max: normalize ? 100 : undefined,
                ...axis(t, s, spec.yLabel || (ctx.compact ? undefined : (normalize ? 'designs (%)' : 'designs')), { grid: spec.showGrid !== false }),
                axisLabel: { ...textStyle(t, 10.5 * s, true), formatter: normalize ? '{value}%' : '{value}' },
            },
            series: stacks.map((name, i) => ({
                type: 'bar' as const,
                name,
                stack: 'total',
                barMaxWidth: 54,
                data: counts.map((c) => c.fraction(name)),
                itemStyle: { color: seriesColor(palette, stackGroups[i]!.slot), borderColor: t.background, borderWidth: 1 },
                label: {
                    // Inside labels only while the bars are wide enough to hold them:
                    // ECharts' hideOverlap does not apply to labels inside bars.
                    show: (spec.showValues ?? false) && normalize && counts.length <= 8,
                    position: 'inside',
                    formatter: (p: { value: number }) => (p.value >= 9 ? `${p.value.toFixed(0)}%` : ''),
                    ...textStyle(t, 10 * s),
                    color: '#fff',
                    fontWeight: 600,
                },
                labelLayout: { hideOverlap: true },
                emphasis: { focus: 'series' },
                animationDuration: 320,
            })) as EChartsOption['series'],
        } as unknown as EChartsOption,
    };
}

// ---------------------------------------------------------------------------
// Line
// ---------------------------------------------------------------------------

function buildLine(spec: ChartSpec, ctx: ChartContext): BuiltChart {
    const { dataset, theme: t } = ctx;
    const s = ctx.fontScale;
    const xKey = spec.x!;
    const yKey = spec.y!;
    const xCol = column(dataset, xKey);
    const numericX = xCol?.kind === 'number';
    const groups = groupRows(ctx.rows, spec.group, dataset);
    const palette = spec.palette ?? DEFAULT_CHART.palette;
    const series: Record<string, unknown>[] = [];

    const categories = numericX ? [] : [...new Set(ctx.rows.map((r) => stringOf(r, xKey)).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    groups.forEach((g, i) => {
        const color = seriesColor(palette, g.slot);
        // One point per distinct x: repeated x values are aggregated, which is what
        // makes a "metric vs cutoff" curve out of a long table.
        const byX = new Map<string | number, number[]>();
        for (const r of g.rows) {
            const xv = numericX ? numberOf(r, xKey) : stringOf(r, xKey);
            const yv = numberOf(r, yKey);
            if (xv === null || xv === '' || yv === null) continue;
            const list = byX.get(xv);
            if (list) list.push(yv);
            else byX.set(xv, [yv]);
        }
        const points = [...byX.entries()]
            .map(([xv, ys]) => ({ x: xv, mean: aggregateOf(ys, spec.aggregate ?? 'mean'), sem: sem(ys), n: ys.length }))
            .sort((a, b) => (numericX ? (a.x as number) - (b.x as number) : categories.indexOf(a.x as string) - categories.indexOf(b.x as string)));
        if (points.length === 0) return;

        if (spec.showBand && points.some((p) => p.sem > 0)) {
            // Lower bound invisible, band stacked on top — the standard ECharts band.
            series.push(
                {
                    type: 'line',
                    name: `${g.name}-base`,
                    stack: `band-${i}`,
                    data: points.map((p) => [numericX ? p.x : categories.indexOf(p.x as string), p.mean - p.sem]),
                    lineStyle: { opacity: 0 },
                    showSymbol: false,
                    silent: true,
                    tooltip: { show: false },
                    legendHoverLink: false,
                    z: 1,
                },
                {
                    type: 'line',
                    name: `${g.name}-band`,
                    stack: `band-${i}`,
                    data: points.map((p) => [numericX ? p.x : categories.indexOf(p.x as string), 2 * p.sem]),
                    lineStyle: { opacity: 0 },
                    areaStyle: { color: alpha(color, 0.16) },
                    showSymbol: false,
                    silent: true,
                    tooltip: { show: false },
                    legendHoverLink: false,
                    z: 1,
                },
            );
        }
        series.push({
            type: 'line',
            name: g.name || labelOf(dataset, yKey),
            data: points.map((p) => ({ value: [numericX ? p.x : categories.indexOf(p.x as string), p.mean], n: p.n, sem: p.sem })),
            smooth: 0.18,
            symbol: 'circle',
            symbolSize: (spec.markerSize ?? DEFAULT_CHART.markerSize) * 0.78,
            itemStyle: { color, borderColor: t.markerStroke, borderWidth: 1 },
            lineStyle: { color, width: spec.lineWidth ?? DEFAULT_CHART.lineWidth },
            emphasis: { scale: 1.4, focus: 'series' },
            markLine: i === 0 ? referenceLines(spec, t, s) : undefined,
            z: 3,
            animationDuration: 320,
        });
    });

    if (series.length === 0) return { option: {}, empty: 'Sem pares (x, y) para traçar.' };

    return {
        empty: null,
        option: {
            title: titleBlock(spec, t, s, ctx.lettered),
            grid: gridFor(spec, s),
            tooltip: {
                ...tooltipBase(t, s),
                trigger: 'axis',
                axisPointer: { type: 'line', lineStyle: { color: t.axis, type: 'dotted' } },
                formatter: (ps: { seriesName: string; value: [number, number]; color: string; data?: { n?: number } }[]) => {
                    const visible = ps.filter((p) => !p.seriesName.endsWith('-base') && !p.seriesName.endsWith('-band'));
                    if (visible.length === 0) return '';
                    const x = visible[0]!.value[0];
                    const head = numericX ? `${labelOf(dataset, xKey)} = ${fmt(x)}` : (categories[x] ?? '');
                    return (
                        `<div style="font-weight:600;margin-bottom:3px">${head}</div>` +
                        visible
                            .map(
                                (p) =>
                                    `<div style="display:flex;gap:12px;justify-content:space-between"><span style="color:${p.color}">${p.seriesName}</span><span style="font-family:${MONO}">${fmt(p.value[1])}${p.data?.n ? ` (n=${p.data.n})` : ''}</span></div>`,
                            )
                            .join('')
                    );
                },
            },
            legend: legend(t, s, spec.showLegend !== false && !ctx.compact && groups.length > 1, groups.map((g) => g.name).filter(Boolean)),
            xAxis: {
                type: numericX ? 'value' : 'category',
                ...(numericX ? { scale: true } : { data: categories }),
                ...axis(t, s, spec.xLabel || (ctx.compact ? undefined : labelOf(dataset, xKey)), { grid: false, category: !numericX }),
                ...rangeOf(spec.xRange),
            },
            yAxis: { type: spec.yLog ? 'log' : 'value', scale: true, ...axis(t, s, spec.yLabel || (ctx.compact ? undefined : labelOf(dataset, yKey)), { grid: spec.showGrid !== false }), ...rangeOf(spec.yRange) },
            series: series as EChartsOption['series'],
        } as unknown as EChartsOption,
    };
}

// ---------------------------------------------------------------------------
// Heatmap and correlation
// ---------------------------------------------------------------------------

function buildHeatmap(spec: ChartSpec, ctx: ChartContext): BuiltChart {
    const { dataset, theme: t } = ctx;
    const s = ctx.fontScale;
    const cols = (spec.columns ?? []).filter((k) => column(dataset, k)?.kind === 'number');
    if (cols.length === 0) return { option: {}, empty: 'Escolha ao menos uma métrica para a matriz.' };

    const rowGroups = spec.rowKey
        ? groupRows(ctx.rows, spec.rowKey, dataset).map((g) => ({ name: g.name || '—', rows: g.rows }))
        : ctx.rows.map((r) => ({ name: r.id, rows: [r] }));
    const limited = spec.limit && spec.limit > 0 ? rowGroups.slice(0, spec.limit) : rowGroups.slice(0, 400);
    const how = spec.aggregate ?? 'mean';

    const data: { value: [number, number, number]; rowId?: string }[] = [];
    let lo = Infinity;
    let hi = -Infinity;
    limited.forEach((g, yi) => {
        cols.forEach((key, xi) => {
            const v = aggregateOf(finite(g.rows.map((r) => numberOf(r, key))), how);
            if (!Number.isFinite(v)) return;
            lo = Math.min(lo, v);
            hi = Math.max(hi, v);
            data.push({ value: [xi, yi, v], rowId: g.rows.length === 1 ? g.rows[0]!.id : undefined });
        });
    });
    if (data.length === 0) return { option: {}, empty: 'Sem valores para a matriz.' };

    // The colour range covers the central 96% of the values: a handful of outliers
    // would otherwise flatten every other cell to the middle of the ramp.
    const sorted = data.map((d) => d.value[2]).sort((a, b) => a - b);
    const p02 = quantileSorted(sorted, 0.02);
    const p98 = quantileSorted(sorted, 0.98);
    const center = spec.rampCenter ?? null;
    const reach = center !== null ? Math.max(Math.abs(p98 - center), Math.abs(center - p02)) || Math.max(Math.abs(hi - center), Math.abs(center - lo)) : 0;
    const min = spec.rampRange?.[0] ?? (center !== null ? center - reach : p02);
    const max = spec.rampRange?.[1] ?? (center !== null ? center + reach : p98);
    const showRowLabels = limited.length <= 40;

    return {
        empty: null,
        option: {
            title: titleBlock(spec, t, s, ctx.lettered),
            grid: { left: showRowLabels ? 8 : 4, right: 70 * s, top: 8 + (spec.title ? 26 * s : 0), bottom: 8, outerBoundsMode: 'same' as const, outerBoundsContain: 'all' as const },
            tooltip: {
                ...tooltipBase(t, s),
                trigger: 'item',
                formatter: (p: { value: [number, number, number] }) => {
                    const [xi, yi, v] = p.value;
                    const col = column(dataset, cols[xi]!);
                    const g = limited[yi];
                    return `<div style="font-weight:600;margin-bottom:3px;max-width:300px;word-break:break-all">${g?.name ?? ''}</div><div style="display:flex;gap:12px;justify-content:space-between"><span style="color:${t.textMuted}">${col?.label ?? ''}</span><span style="font-family:${MONO}">${fmt(v)}${col?.unit ? ` ${col.unit}` : ''}</span></div>${g && g.rows.length > 1 ? `<div style="color:${t.textMuted};font-size:10px">${g.rows.length} designs · ${AGGREGATE_LABELS[how]}</div>` : ''}`;
                },
            },
            xAxis: {
                type: 'category',
                data: cols.map((k) => column(dataset, k)?.label ?? k),
                ...axis(t, s, undefined, { grid: false, category: true }),
                splitArea: { show: false },
                axisLabel: { ...textStyle(t, 10.5 * s, true), rotate: cols.length > 5 ? 40 : 0, hideOverlap: true, margin: 7 * s },
            },
            yAxis: {
                type: 'category',
                data: limited.map((g) => (showRowLabels ? shortName(g.name) : '')),
                inverse: true,
                ...axis(t, s, undefined, { grid: false, category: true }),
                axisLabel: { ...textStyle(t, 10 * s, true), hideOverlap: true, width: 130 * s, overflow: 'truncate' },
            },
            visualMap: {
                type: 'continuous',
                min,
                max,
                calculable: true,
                orient: 'vertical',
                right: 6 * s,
                top: 'middle',
                itemWidth: 11 * s,
                itemHeight: 110 * s,
                precision: 2,
                textStyle: textStyle(t, 10 * s, true),
                inRange: { color: rampColors(spec.ramp ?? DEFAULT_CHART.ramp) },
            },
            series: [
                {
                    type: 'heatmap',
                    data: data.map((d) => ({ value: d.value, rowId: d.rowId })),
                    label: {
                        show: (spec.showValues ?? false) && limited.length * cols.length <= 200,
                        formatter: (p: { value: [number, number, number] }) => fmt(p.value[2], 2),
                        ...textStyle(t, 9.5 * s),
                        color: t.background,
                    },
                    itemStyle: { borderColor: t.background, borderWidth: 1 },
                    emphasis: { itemStyle: { borderColor: t.text, borderWidth: 1.5 } },
                    progressive: 2000,
                    animation: false,
                },
            ] as EChartsOption['series'],
        } as unknown as EChartsOption,
    };
}

function buildCorrelation(spec: ChartSpec, ctx: ChartContext): BuiltChart {
    const { dataset, theme: t } = ctx;
    const s = ctx.fontScale;
    const cols = (spec.columns ?? []).filter((k) => column(dataset, k)?.kind === 'number');
    if (cols.length < 2) return { option: {}, empty: 'Escolha pelo menos duas métricas.' };
    const method = spec.method ?? 'pearson';

    const series: { value: [number, number, number] }[] = [];
    const vectors = cols.map((k) => ctx.rows.map((r) => numberOf(r, k)));
    for (let i = 0; i < cols.length; i++) {
        for (let j = 0; j < cols.length; j++) {
            // Only rows where both metrics exist take part in a pair's coefficient.
            const xs: number[] = [];
            const ys: number[] = [];
            for (let n = 0; n < ctx.rows.length; n++) {
                const a = vectors[i]![n];
                const b = vectors[j]![n];
                if (a === null || b === null || a === undefined || b === undefined) continue;
                xs.push(a);
                ys.push(b);
            }
            const r = method === 'spearman' ? spearman(xs, ys) : pearson(xs, ys);
            if (Number.isFinite(r)) series.push({ value: [j, i, r] });
        }
    }

    const labels = cols.map((k) => column(dataset, k)?.label ?? k);
    return {
        empty: null,
        option: {
            title: titleBlock(spec, t, s, ctx.lettered),
            grid: { left: 8, right: 70 * s, top: 8 + (spec.title ? 26 * s : 0), bottom: 8, outerBoundsMode: 'same' as const, outerBoundsContain: 'all' as const },
            tooltip: {
                ...tooltipBase(t, s),
                trigger: 'item',
                formatter: (p: { value: [number, number, number] }) =>
                    `<div style="font-weight:600;margin-bottom:3px">${labels[p.value[1]]} × ${labels[p.value[0]]}</div><div style="font-family:${MONO}">${method === 'spearman' ? 'ρ' : 'r'} = ${p.value[2].toFixed(3)}</div>`,
            },
            xAxis: { type: 'category', data: labels, ...axis(t, s, undefined, { grid: false, category: true }), axisLabel: { ...textStyle(t, 10 * s, true), rotate: 40, hideOverlap: true } },
            yAxis: { type: 'category', data: labels, inverse: true, ...axis(t, s, undefined, { grid: false, category: true }), axisLabel: { ...textStyle(t, 10 * s, true), hideOverlap: true } },
            visualMap: {
                type: 'continuous',
                min: -1,
                max: 1,
                calculable: true,
                orient: 'vertical',
                right: 6 * s,
                top: 'middle',
                itemWidth: 11 * s,
                itemHeight: 110 * s,
                textStyle: textStyle(t, 10 * s, true),
                inRange: { color: rampColors(spec.ramp && (DIVERGING_SAFE as readonly string[]).includes(spec.ramp) ? spec.ramp : 'blue-red') },
            },
            series: [
                {
                    type: 'heatmap',
                    data: series,
                    label: {
                        show: spec.showValues ?? cols.length <= 10,
                        formatter: (p: { value: [number, number, number] }) => (Math.abs(p.value[2]) >= 0.995 ? '1' : p.value[2].toFixed(2).replace('0.', '.')),
                        ...textStyle(t, 9.5 * s),
                        color: t.text,
                    },
                    itemStyle: { borderColor: t.background, borderWidth: 1 },
                    emphasis: { itemStyle: { borderColor: t.text, borderWidth: 1.5 } },
                    labelLayout: { hideOverlap: true },
                    animation: false,
                },
            ] as EChartsOption['series'],
        } as unknown as EChartsOption,
    };
}

const DIVERGING_SAFE = ['blue-red', 'teal-brown'] as const;

// ---------------------------------------------------------------------------
// Dumbbell
// ---------------------------------------------------------------------------

function buildDumbbell(spec: ChartSpec, ctx: ChartContext): BuiltChart {
    const { dataset, theme: t } = ctx;
    const s = ctx.fontScale;
    const aKey = spec.y!;
    const bKey = spec.y2;
    if (!bKey) return { option: {}, empty: 'Escolha a segunda métrica.' };
    const how = spec.aggregate ?? 'mean';

    const groups = (spec.x ? groupRows(ctx.rows, spec.x, dataset).map((g) => ({ name: g.name || '—', rows: g.rows })) : ctx.rows.map((r) => ({ name: r.id, rows: [r] })))
        .map((g) => ({
            name: g.name,
            rowId: g.rows.length === 1 ? g.rows[0]!.id : undefined,
            a: aggregateOf(finite(g.rows.map((r) => numberOf(r, aKey))), how),
            b: aggregateOf(finite(g.rows.map((r) => numberOf(r, bKey))), how),
            n: g.rows.length,
        }))
        .filter((g) => Number.isFinite(g.a) && Number.isFinite(g.b));
    if (groups.length === 0) return { option: {}, empty: 'Sem pares de valores.' };

    const sort = spec.sort ?? 'value-desc';
    const sorted = sort === 'natural' ? groups : [...groups].sort((x, y) => (sort === 'label' ? x.name.localeCompare(y.name, undefined, { numeric: true }) : sort === 'value-asc' ? x.b - y.b : y.b - x.b));
    const limited = spec.limit && spec.limit > 0 ? sorted.slice(0, spec.limit) : sorted.slice(0, 60);
    const colorA = seriesColor(spec.palette ?? DEFAULT_CHART.palette, 1);
    const colorB = seriesColor(spec.palette ?? DEFAULT_CHART.palette, 0);
    const ms = (spec.markerSize ?? DEFAULT_CHART.markerSize) * 0.95;

    return {
        empty: null,
        option: {
            title: titleBlock(spec, t, s, ctx.lettered),
            grid: gridFor(spec, s, { left: 8, bottom: 10 }),
            tooltip: {
                ...tooltipBase(t, s),
                trigger: 'axis',
                axisPointer: { type: 'shadow', shadowStyle: { color: alpha(t.textMuted, 0.08) } },
                formatter: (ps: { dataIndex: number }[]) => {
                    const g = limited[ps[0]?.dataIndex ?? 0];
                    if (!g) return '';
                    const line = (k: string, v: number, c: string) => `<div style="display:flex;gap:12px;justify-content:space-between"><span style="color:${c}">${k}</span><span style="font-family:${MONO}">${fmt(v)}</span></div>`;
                    return `<div style="font-weight:600;margin-bottom:3px;max-width:300px;word-break:break-all">${g.name}</div>${line(labelOf(dataset, aKey), g.a, colorA)}${line(labelOf(dataset, bKey), g.b, colorB)}${line('Δ', g.b - g.a, t.textMuted)}`;
                },
            },
            legend: legend(t, s, spec.showLegend !== false && !ctx.compact, [labelOf(dataset, aKey), labelOf(dataset, bKey)]),
            xAxis: {
                type: 'category',
                data: limited.map((g) => shortName(g.name)),
                ...axis(t, s, spec.xLabel || (ctx.compact ? undefined : labelOf(dataset, spec.x)), { grid: false, category: true }),
                axisLabel: { ...textStyle(t, 10 * s, true), rotate: limited.length > 5 ? 40 : 0, hideOverlap: true, interval: 0 },
            },
            yAxis: { type: 'value', scale: true, ...axis(t, s, spec.yLabel || (ctx.compact ? undefined : ''), { grid: spec.showGrid !== false }), ...rangeOf(spec.yRange) },
            series: [
                {
                    type: 'custom',
                    name: 'ligação',
                    silent: true,
                    z: 1,
                    renderItem: (params: { dataIndex: number }, api: { coord: (v: (number | string)[]) => number[] }) => {
                        const g = limited[params.dataIndex];
                        if (!g) return { type: 'group', children: [] };
                        const [x, y1] = api.coord([params.dataIndex, g.a]);
                        const [, y2] = api.coord([params.dataIndex, g.b]);
                        return { type: 'line', shape: { x1: x, y1, x2: x, y2 }, style: { stroke: alpha(colorB, 0.55), lineWidth: 2.2 } };
                    },
                    data: limited.map((g) => [0, g.a]),
                    animationDuration: 320,
                },
                {
                    type: 'scatter',
                    name: labelOf(dataset, aKey),
                    symbolSize: ms,
                    z: 2,
                    data: limited.map((g, i) => ({ value: [i, g.a], rowId: g.rowId, itemStyle: { color: t.background, borderColor: colorA, borderWidth: 2, opacity: 1 } })),
                },
                {
                    type: 'scatter',
                    name: labelOf(dataset, bKey),
                    symbolSize: ms,
                    z: 3,
                    data: limited.map((g, i) => ({ value: [i, g.b], rowId: g.rowId, itemStyle: { color: colorB, borderColor: t.markerStroke, borderWidth: 1 } })),
                },
            ] as EChartsOption['series'],
        } as unknown as EChartsOption,
    };
}

// ---------------------------------------------------------------------------
// Parallel coordinates
// ---------------------------------------------------------------------------

function buildParallel(spec: ChartSpec, ctx: ChartContext): BuiltChart {
    const { dataset, theme: t } = ctx;
    const s = ctx.fontScale;
    const cols = (spec.columns ?? []).filter((k) => column(dataset, k)?.kind === 'number');
    if (cols.length < 2) return { option: {}, empty: 'Escolha pelo menos duas métricas.' };

    const colorKey = spec.color;
    const colorCol = column(dataset, colorKey);
    const groups = colorCol && colorCol.kind !== 'number' ? groupRows(ctx.rows, colorKey, dataset) : [{ name: '', rows: ctx.rows, slot: 0 }];
    const palette = spec.palette ?? DEFAULT_CHART.palette;
    const numericColor = colorCol?.kind === 'number';

    const axes = cols.map((k, i) => {
        const col = column(dataset, k)!;
        return {
            dim: i,
            name: col.label,
            nameTextStyle: textStyle(t, 10.5 * s, true),
            axisLine: { lineStyle: { color: t.axis } },
            axisTick: { lineStyle: { color: t.axis } },
            axisLabel: textStyle(t, 9.5 * s, true),
            ...(col.range ? { min: col.range[0], max: col.range[1] } : {}),
        };
    });

    const series = groups.map((g, gi) => ({
        type: 'parallel' as const,
        name: g.name || 'designs',
        smooth: 0.1,
        lineStyle: {
            width: 1.3,
            opacity: ctx.selection.size ? 0.1 : Math.min(0.6, 14 / Math.sqrt(Math.max(1, g.rows.length))),
            color: numericColor ? undefined : seriesColor(palette, g.slot),
        },
        emphasis: { lineStyle: { width: 2.4, opacity: 1 } },
        data: g.rows.map((r) => ({
            value: cols.map((k) => numberOf(r, k) ?? null),
            rowId: r.id,
            name: r.id,
            ...(ctx.selection.has(r.id)
                ? { lineStyle: { opacity: 1, width: 2.2, color: numericColor ? undefined : seriesColor(palette, gi) }, z: 5 }
                : {}),
        })),
        animationDuration: 320,
    }));

    return {
        empty: null,
        option: {
            title: titleBlock(spec, t, s, ctx.lettered),
            tooltip: {
                ...tooltipBase(t, s),
                trigger: 'item',
                formatter: (p: { data?: { rowId?: string } }) => {
                    const row = ctx.rows.find((x) => x.id === p.data?.rowId);
                    return row ? rowTooltip(ctx, row, [...cols, colorKey]) : '';
                },
            },
            legend: legend(t, s, spec.showLegend !== false && !ctx.compact && groups.length > 1),
            parallel: {
                left: 36 * s,
                right: 36 * s,
                top: 30 * s + (spec.title ? 22 * s : 0),
                bottom: 18 * s,
                parallelAxisDefault: { type: 'value', nameLocation: 'end', nameGap: 14 * s },
            },
            parallelAxis: axes,
            series: series as EChartsOption['series'],
        } as unknown as EChartsOption,
    };
}

// ---------------------------------------------------------------------------
// Funnel
// ---------------------------------------------------------------------------

export function gateLabel(dataset: Dataset, g: Gate): string {
    if (g.label) return g.label;
    const col = column(dataset, g.key);
    const op = g.op === '>=' ? '≥' : g.op === '<=' ? '≤' : g.op === '==' ? '=' : g.op === '!=' ? '≠' : g.op;
    return `${col?.label ?? g.key} ${op} ${fmt(g.value)}`;
}

export function passesGate(row: DatasetRow, g: Gate): boolean {
    const v = numberOf(row, g.key);
    if (v === null) return false;
    switch (g.op) {
        case '>=':
            return v >= g.value;
        case '<=':
            return v <= g.value;
        case '>':
            return v > g.value;
        case '<':
            return v < g.value;
        case '==':
            return v === g.value;
        case '!=':
            return v !== g.value;
    }
}

/** Rows surviving each cumulative gate, in order. */
export function funnelSteps(rows: DatasetRow[], gates: Gate[]): { label: Gate | null; rows: DatasetRow[] }[] {
    const steps: { label: Gate | null; rows: DatasetRow[] }[] = [{ label: null, rows }];
    let current = rows;
    for (const g of gates) {
        current = current.filter((r) => passesGate(r, g));
        steps.push({ label: g, rows: current });
    }
    return steps;
}

function buildFunnel(spec: ChartSpec, ctx: ChartContext): BuiltChart {
    const { dataset, theme: t } = ctx;
    const s = ctx.fontScale;
    const gates = spec.gates ?? [];
    if (gates.length === 0) return { option: {}, empty: 'Adicione um critério para montar o funil.' };
    const steps = funnelSteps(ctx.rows, gates);
    const total = steps[0]!.rows.length || 1;
    const palette = spec.palette ?? DEFAULT_CHART.palette;

    const data = steps.map((st, i) => ({
        name: st.label ? gateLabel(dataset, st.label) : 'todos os designs',
        value: st.rows.length,
        itemStyle: {
            color: i === 0 ? alpha(seriesColor(palette, 0), 0.45) : seriesColor(palette, Math.min(i - 1, 6)),
            borderColor: t.background,
            borderWidth: 2,
            opacity: 0.94,
        },
        dropped: i > 0 ? steps[i - 1]!.rows.length - st.rows.length : 0,
    }));

    return {
        empty: null,
        option: {
            title: titleBlock(spec, t, s, ctx.lettered),
            tooltip: {
                ...tooltipBase(t, s),
                trigger: 'item',
                formatter: (p: { name: string; value: number; data: { dropped: number } }) =>
                    `<div style="font-weight:600;margin-bottom:3px">${p.name}</div><div style="display:flex;gap:12px;justify-content:space-between"><span style="color:${t.textMuted}">sobram</span><span style="font-family:${MONO}">${p.value} · ${((p.value / total) * 100).toFixed(0)}%</span></div>${p.data.dropped ? `<div style="display:flex;gap:12px;justify-content:space-between"><span style="color:${t.textMuted}">reprovados aqui</span><span style="font-family:${MONO}">${p.data.dropped}</span></div>` : ''}`,
            },
            legend: legend(t, s, false),
            series: [
                {
                    type: 'funnel',
                    top: (spec.title ? 30 : 10) * s,
                    bottom: 10 * s,
                    left: '6%',
                    right: '6%',
                    min: 0,
                    max: total,
                    sort: 'none',
                    gap: 3,
                    label: {
                        show: true,
                        position: 'inside',
                        formatter: (p: { name: string; value: number }) => `${p.name}  ·  ${p.value}`,
                        ...textStyle(t, 11 * s),
                        color: '#fff',
                        fontWeight: 500,
                        overflow: 'truncate',
                    },
                    labelLine: { show: false },
                    emphasis: { label: { fontWeight: 700 } },
                    data,
                    animationDuration: 420,
                },
            ] as EChartsOption['series'],
        } as unknown as EChartsOption,
    };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** True when the spec has everything its type needs. */
// ---------------------------------------------------------------------------
// Design profile
// ---------------------------------------------------------------------------

interface MetricStats {
    mean: number;
    sd: number;
    /** Every finite value, sorted (percentiles and the min–max scale of the radar). */
    sorted: number[];
    /** Per group: mean and the sorted values (for the design's percentile). */
    groups: Map<string, { mean: number; sorted: number[] }>;
}

/** Over every row of the dataset, not the filtered ones: "the protocol's mean" is fixed. */
const statsCache = new WeakMap<Dataset, Map<string, MetricStats>>();

function metricStats(dataset: Dataset, key: string, groupKey: string | undefined): MetricStats {
    let byKey = statsCache.get(dataset);
    if (!byKey) statsCache.set(dataset, (byKey = new Map()));
    const cacheKey = `${key}\u0000${groupKey ?? ''}`;
    const hit = byKey.get(cacheKey);
    if (hit) return hit;
    const all = finite(dataset.rows.map((r) => numberOf(r, key))).sort((a, b) => a - b);
    const mean = all.reduce((a, b) => a + b, 0) / Math.max(1, all.length);
    const sd = Math.sqrt(all.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, all.length - 1));
    const groups = new Map<string, { mean: number; sorted: number[] }>();
    for (const g of groupRows(dataset.rows, groupKey, dataset)) {
        const values = finite(g.rows.map((r) => numberOf(r, key))).sort((a, b) => a - b);
        if (values.length) groups.set(g.name, { mean: values.reduce((a, b) => a + b, 0) / values.length, sorted: values });
    }
    const out = { mean, sd, sorted: all, groups };
    byKey.set(cacheKey, out);
    return out;
}

/** Share of `sorted` at or below `v`, 0–100. */
function percentileOf(sorted: number[], v: number): number {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid]! <= v) lo = mid + 1;
        else hi = mid;
    }
    return (100 * lo) / Math.max(1, sorted.length);
}

/**
 * One design against the protocols, metric by metric. Metrics have different units, so
 * the axis is the z-score against all designs: the design (diamond) and each protocol's
 * mean (dots) share one scale, and the raw numbers live in the labels and tooltip.
 */
function buildProfile(spec: ChartSpec, ctx: ChartContext): BuiltChart {
    const { dataset, theme: t } = ctx;
    const s = ctx.fontScale;
    const rowId = spec.rowId ?? ctx.selection.values().next().value;
    const row = rowId ? dataset.rows.find((r) => r.id === rowId) : undefined;
    if (!row) return { option: {}, empty: 'Clique num design (gráfico ou tabela) ou fixe um no menu à direita.' };
    const groupKey = spec.group ?? dataset.groupKey ?? undefined;
    const ownGroup = groupKey ? stringOf(row, groupKey) || '—' : '';
    const palette = spec.palette ?? DEFAULT_CHART.palette;
    const groupOrder = groupRows(dataset.rows, groupKey, dataset);
    const slotOf = new Map(groupOrder.map((g) => [g.name, g.slot]));

    const metrics = (spec.columns ?? [])
        .map((key) => ({ key, label: labelOf(dataset, key), stats: metricStats(dataset, key, groupKey), value: numberOf(row, key) }))
        .filter((m) => m.stats.sd >= 0);
    if (metrics.length === 0) return { option: {}, empty: 'Escolha as métricas.' };
    const z = (m: (typeof metrics)[number], v: number) => (m.stats.sd > 0 ? (v - m.stats.mean) / m.stats.sd : 0);

    const tip = (i: number) => {
        const m = metrics[i]!;
        const line = (k: string, v: string, color?: string) =>
            `<div style="display:flex;gap:14px;justify-content:space-between"><span style="color:${color ?? t.textMuted}">${k}</span><span style="font-family:${MONO}">${v}</span></div>`;
        const own = m.stats.groups.get(ownGroup);
        let html = `<div style="font-weight:600;margin-bottom:4px">${m.label}</div>`;
        html += line('este design', m.value === null ? '—' : fmt(m.value), t.text);
        if (own && m.value !== null && groupKey) html += line(`percentil em ${ownGroup}`, `${Math.round(percentileOf(own.sorted, m.value))}%`);
        for (const [name, g] of m.stats.groups) html += line(groupKey ? `média ${name}` : 'média', fmt(g.mean), seriesColor(palette, slotOf.get(name) ?? 0));
        if (groupKey) html += line('média geral', fmt(m.stats.mean));
        return html;
    };

    const series: Record<string, unknown>[] = [];
    // Link from the design's own protocol mean to the design: how far it stands out.
    const ownSlot = slotOf.get(ownGroup) ?? 0;
    series.push({
        type: 'lines',
        coordinateSystem: 'cartesian2d',
        silent: true,
        z: 1,
        lineStyle: { color: alpha(seriesColor(palette, ownSlot), 0.55), width: 2 * s },
        data: metrics.flatMap((m, i) => {
            const own = m.stats.groups.get(ownGroup);
            return own && m.value !== null ? [{ coords: [[z(m, own.mean), i], [z(m, m.value), i]] }] : [];
        }),
    });
    for (const [name, slot] of slotOf) {
        const color = seriesColor(palette, slot);
        series.push({
            type: 'scatter',
            name: groupKey ? `média ${name}` : 'média',
            z: 2,
            symbolSize: (name === ownGroup ? 12 : 9) * s,
            itemStyle: { color, borderColor: t.background, borderWidth: 1 },
            data: metrics.flatMap((m, i) => {
                const g = m.stats.groups.get(name);
                return g ? [{ value: [z(m, g.mean), i], metric: i }] : [];
            }),
        });
    }
    series.push({
        type: 'scatter',
        name: 'este design',
        symbol: 'diamond',
        z: 3,
        symbolSize: 17 * s,
        itemStyle: { color: t.text, borderColor: seriesColor(palette, ownSlot), borderWidth: 2 },
        label: {
            show: spec.showValues !== false,
            position: 'right',
            distance: 8 * s,
            ...textStyle(t, 10.5 * s),
            formatter: (p: { data: { metric: number } }) => {
                const m = metrics[p.data.metric]!;
                const own = m.stats.groups.get(ownGroup);
                if (m.value === null) return '';
                return groupKey && own ? `${fmt(m.value)}  {p|p${Math.round(percentileOf(own.sorted, m.value))}}` : fmt(m.value);
            },
            rich: { p: { ...textStyle(t, 9.5 * s, true) } },
        },
        data: metrics.flatMap((m, i) => (m.value === null ? [] : [{ value: [z(m, m.value), i], metric: i, rowId: row.id }])),
    });

    const span = Math.max(2, ...series.flatMap((x) => ((x.data as { value?: number[] }[]) ?? []).map((d) => Math.abs(d.value?.[0] ?? 0))));
    return {
        empty: null,
        option: {
            // The axis unit goes in the subtitle: an axis name would sit on the bottom legend.
            title: titleBlock({ ...spec, subtitle: spec.subtitle || `${shortName(row.id)}${groupKey ? ` · ${ownGroup}` : ''} · eixo: desvios-padrão da média geral` }, t, s, ctx.lettered),
            // Legend below: in a tall, narrow cell a top legend pages after two entries.
            grid: { ...gridFor({ ...spec, subtitle: spec.subtitle || 'x', showLegend: false }, s, { right: 70 * s, top: 12 }), bottom: spec.showLegend !== false && !ctx.compact ? 30 * s : 8 },
            tooltip: { ...tooltipBase(t, s), trigger: 'item', formatter: (p: { data?: { metric?: number } }) => (p.data?.metric === undefined ? '' : tip(p.data.metric)) },
            legend: { ...legend(t, s, spec.showLegend !== false && !ctx.compact), top: undefined, bottom: 0, right: undefined, left: 'center', width: '96%' },
            xAxis: {
                type: 'value',
                min: -Math.ceil(span * 1.1 * 2) / 2,
                max: Math.ceil(span * 1.1 * 2) / 2,
                ...axis(t, s, spec.xLabel || undefined, { grid: spec.showGrid !== false }),
            },
            yAxis: {
                type: 'category',
                inverse: true,
                data: metrics.map((m) => m.label),
                ...axis(t, s, undefined, { grid: false, category: true }),
                axisLabel: { ...textStyle(t, 10.5 * s), margin: 8 * s },
                splitLine: { show: true, lineStyle: { color: alpha(t.axis, 0.35) } },
            },
            series: [
                ...series,
                {
                    type: 'line',
                    silent: true,
                    data: [],
                    markLine: { silent: true, symbol: 'none', lineStyle: { color: t.textMuted, type: 'dashed', width: 1 }, label: { show: false }, data: [{ xAxis: 0 }] },
                },
            ] as EChartsOption['series'],
        } as unknown as EChartsOption,
    };
}

// ---------------------------------------------------------------------------
// Design radar
// ---------------------------------------------------------------------------

/** Mid-rank percentile, 0–100: ties count half, so flipping the direction is just 100 − p. */
function midPercentile(sorted: number[], v: number): number {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid]! < v) lo = mid + 1;
        else hi = mid;
    }
    const atOrBelow = (percentileOf(sorted, v) * sorted.length) / 100;
    return (100 * (lo + atOrBelow)) / 2 / Math.max(1, sorted.length);
}

/**
 * Spoke names for these columns. Prefix groups share labels ("camp_i_pTM" and "rp_i_pTM"
 * are both "i pTM"), so a label that repeats gets its group: "i pTM · Campanha".
 */
export function radarLabels(dataset: Dataset, keys: string[]): string[] {
    const base = keys.map((k) => column(dataset, k)?.label ?? k);
    return keys.map((k, i) => (base.filter((b) => b === base[i]).length > 1 ? `${base[i]} · ${column(dataset, k)?.group ?? k}` : base[i]!));
}

/**
 * One design as a polygon: one spoke per metric, each on a 0–100 scale where outward is
 * better (percentile among all designs, or position between the extremes), so metrics
 * with different units and directions share one picture. The protocol means are drawn
 * behind it; raw values sit in the spoke names and the tooltip.
 */
function buildRadar(spec: ChartSpec, ctx: ChartContext): BuiltChart {
    const { dataset, theme: t } = ctx;
    const s = ctx.fontScale;
    const rowId = spec.rowId ?? ctx.selection.values().next().value;
    const row = rowId ? dataset.rows.find((r) => r.id === rowId) : undefined;
    if (!row) return { option: {}, empty: 'Clique num design (gráfico ou tabela) ou fixe um no menu à direita.' };
    const groupKey = spec.group ?? dataset.groupKey ?? undefined;
    const ownGroup = groupKey ? stringOf(row, groupKey) || '—' : '';
    const palette = spec.palette ?? DEFAULT_CHART.palette;
    const slotOf = new Map(groupRows(dataset.rows, groupKey, dataset).map((g) => [g.name, g.slot]));
    const scale = spec.radarScale ?? 'percentile';
    // Means of many groups turn into a tangle: past five, only the design's own by default.
    const shownGroups = spec.radarGroups ?? (slotOf.size > 5 ? 'own' : 'all');

    const keys = (spec.columns ?? []).filter((key) => column(dataset, key)?.kind === 'number');
    const labels = radarLabels(dataset, keys);
    const metrics = keys
        .map((key, i) => {
            const stats = metricStats(dataset, key, groupKey);
            const inverted = spec.invert?.[key] ?? lowerIsBetter(key);
            return { key, label: labels[i]!, stats, inverted, value: numberOf(row, key) };
        })
        .filter((m) => m.stats.sorted.length > 0);
    if (metrics.length === 0) return { option: {}, empty: 'Escolha as métricas.' };
    if (metrics.length < 3) return { option: {}, empty: 'Escolha pelo menos 3 métricas para formar o polígono.' };

    type M = (typeof metrics)[number];
    const norm = (m: M, v: number | null): number | null => {
        if (v === null) return null;
        const sorted = m.stats.sorted;
        let x: number;
        if (scale === 'minmax') {
            const lo = sorted[0]!;
            const hi = sorted[sorted.length - 1]!;
            x = hi > lo ? (100 * (v - lo)) / (hi - lo) : 50;
        } else x = midPercentile(sorted, v);
        x = Math.max(0, Math.min(100, x));
        return m.inverted ? 100 - x : x;
    };

    const designNorm = metrics.map((m) => norm(m, m.value));
    const known = designNorm.filter((x): x is number => x !== null);
    const overall = known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
    const ownSlot = slotOf.get(ownGroup) ?? 0;
    const ownColor = seriesColor(palette, ownSlot);
    const unitName = scale === 'percentile' ? 'percentil' : 'mín–máx';

    // Spoke names: metric (↓ when less is better), then the design's raw value and its score.
    const byLabel = new Map(metrics.map((m, i) => [m.label, i]));
    const nameOf = (i: number) => {
        const m = metrics[i]!;
        const v = designNorm[i] ?? null;
        const raw = m.value === null ? '—' : fmt(m.value);
        // A disambiguated label ("i pAE · Reprevisto") puts the group on its own line: narrower spokes.
        const [name, group] = m.label.split(' · ');
        return `{n|${name}${m.inverted ? ' ↓' : ''}}${group ? `\n{g|${group}}` : ''}\n{v|${raw}}  {p|${v === null ? 'sem valor' : scale === 'percentile' ? `p${Math.round(v)}` : Math.round(v)}}`;
    };

    const tip = (title: string, color: string, values: (number | null)[], raws: (number | null)[], note?: string) => {
        const cell = (x: string, extra = '') => `<td style="padding:1px 0 1px 12px;text-align:right;font-family:${MONO}${extra}">${x}</td>`;
        let html = `<div style="display:flex;align-items:center;gap:6px;font-weight:600;margin-bottom:5px"><span style="width:9px;height:9px;border-radius:3px;background:${color}"></span>${title}</div>`;
        if (note) html += `<div style="color:${t.textMuted};margin:-3px 0 5px">${note}</div>`;
        html += '<table style="border-collapse:collapse">';
        metrics.forEach((m, i) => {
            const v = values[i] ?? null;
            const r = raws[i] ?? null;
            const bar = v === null ? '' : `<span style="display:inline-block;width:${Math.round(v * 0.42)}px;height:5px;border-radius:3px;background:${color};opacity:.85"></span>`;
            html += `<tr><td style="color:${t.textMuted};padding:1px 0">${m.label}${m.inverted ? ' ↓' : ''}</td>${cell(r === null ? '—' : fmt(r))}${cell(v === null ? '—' : String(Math.round(v)), `;color:${t.textMuted}`)}<td style="padding-left:8px;width:44px">${bar}</td></tr>`;
        });
        html += `</table><div style="color:${t.textMuted};margin-top:5px;font-size:${10 * s}px">escala: ${unitName} entre todos os designs · ↓ menor é melhor</div>`;
        return html;
    };

    const groupEntries = [...slotOf].filter(([name]) => shownGroups === 'all' || (shownGroups === 'own' && name === ownGroup));
    type Item = { name: string; value: number[]; tip: string; rowId?: string; [k: string]: unknown };
    const series: Record<string, unknown>[] = [];
    for (const [name, slot] of groupEntries) {
        const own = name === ownGroup;
        // Without protocols there is one mean, of everything: neutral, so the design keeps the colour.
        const color = groupKey ? seriesColor(palette, slot) : t.textMuted;
        const means = metrics.map((m) => m.stats.groups.get(name)?.mean ?? null);
        const values = metrics.map((m, i) => norm(m, means[i] ?? null));
        const label = groupKey ? `média ${name}` : 'média';
        series.push({
            type: 'radar',
            name: label,
            z: own ? 3 : 2,
            symbol: 'circle',
            symbolSize: (own ? 4 : 3) * s,
            lineStyle: { color, width: (own ? 1.8 : 1.2) * s, type: own ? 'dashed' : 'solid', opacity: own ? 0.95 : 0.6 },
            itemStyle: { color, borderColor: t.background, borderWidth: 1, opacity: own ? 1 : 0.7 },
            areaStyle: own ? { color: alpha(color, 0.07) } : undefined,
            emphasis: { focus: 'self', lineStyle: { width: 2.6 * s, opacity: 1 } },
            data: [{ name: label, value: values.map((v) => v ?? 0), tip: tip(label, color, values, means, groupKey ? `${dataset.rows.filter((r) => stringOf(r, groupKey) === name).length} designs` : undefined) } satisfies Item],
        });
    }
    series.push({
        type: 'radar',
        name: 'este design',
        z: 5,
        symbol: 'circle',
        symbolSize: 7 * s,
        lineStyle: { color: ownColor, width: 2.6 * s, shadowBlur: 10 * s, shadowColor: alpha(ownColor, 0.45) },
        itemStyle: { color: ownColor, borderColor: t.background, borderWidth: 1.5 },
        areaStyle: {
            // Radial: densest at the rim, where the design reaches.
            color: { type: 'radial', x: 0.5, y: 0.5, r: 0.5, colorStops: [{ offset: 0, color: alpha(ownColor, 0.12) }, { offset: 1, color: alpha(ownColor, 0.42) }] },
        },
        emphasis: { focus: 'self', lineStyle: { width: 3.2 * s } },
        data: [
            {
                name: 'este design',
                value: designNorm.map((v) => v ?? 0),
                rowId: row.id,
                tip: tip(shortName(row.id), ownColor, designNorm, metrics.map((m) => m.value), `${groupKey ? `${ownGroup} · ` : ''}nota média ${overall === null ? '—' : Math.round(overall)}/100`),
            } satisfies Item,
        ],
    });

    const legendOn = spec.showLegend !== false && !ctx.compact;
    // Rings from the centre: 25, 50, 75, 100. The middle one (the median of all designs on
    // the percentile scale) is drawn stronger as the reference.
    const ring = alpha(t.axis, 0.55);
    // Spoke names are not kept inside the cell by ECharts: long ones shrink the web instead.
    const longest = Math.max(...metrics.flatMap((m) => m.label.split(' · ').map((x) => x.length + (m.inverted ? 2 : 0))));
    const radius = Math.max(44, Math.min(ctx.compact ? 68 : 64, 64 - (longest - 9) * 1.4));
    return {
        empty: null,
        option: {
            title: titleBlock(
                {
                    ...spec,
                    subtitle:
                        spec.subtitle ||
                        `${shortName(row.id)}${groupKey ? ` · ${ownGroup}` : ''} · nota média ${overall === null ? '—' : Math.round(overall)}/100 · ${unitName}, para fora = melhor`,
                },
                t,
                s,
                ctx.lettered,
            ),
            tooltip: { ...tooltipBase(t, s), trigger: 'item', formatter: (p: { data?: { tip?: string } }) => p.data?.tip ?? '' },
            legend: { ...legend(t, s, legendOn, [...groupEntries.map(([n]) => (groupKey ? `média ${n}` : 'média')), 'este design']), top: undefined, bottom: 0, right: undefined, left: 'center', width: '96%' },
            radar: {
                // The subtitle is always there (design · score), so the web sits a little low.
                center: ['50%', '53%'],
                radius: `${radius}%`,
                startAngle: 90,
                shape: 'polygon',
                splitNumber: 4,
                indicator: metrics.map((m) => ({ name: m.label, min: 0, max: 100 })),
                axisNameGap: 8 * s,
                axisName: {
                    formatter: (name?: string) => nameOf(byLabel.get(name ?? '') ?? 0),
                    rich: {
                        n: { ...textStyle(t, 10.5 * s), fontWeight: 600, lineHeight: 15 * s, align: 'center' },
                        g: { ...textStyle(t, 9.5 * s, true), lineHeight: 13 * s, align: 'center' },
                        v: { fontFamily: MONO, fontSize: 10 * s, color: t.text, lineHeight: 14 * s },
                        p: { ...textStyle(t, 9.5 * s, true), lineHeight: 14 * s },
                    },
                },
                axisLine: { lineStyle: { color: alpha(t.axis, 0.5), width: 1 } },
                splitLine: { show: spec.showGrid !== false, lineStyle: { color: [ring, alpha(t.textMuted, 0.8), ring, alpha(t.axis, 0.95)], width: 1 } },
                splitArea: { show: spec.showGrid !== false, areaStyle: { color: [alpha(t.text, 0.035), alpha(t.text, 0.012), alpha(t.text, 0.035), alpha(t.text, 0.012)] } },
                axisLabel: { show: false },
            },
            series: series as EChartsOption['series'],
            animationDuration: 520,
            animationEasing: 'cubicOut',
        } as unknown as EChartsOption,
    };
}

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

const METHOD_LABEL = { percentile: 'percentil', minmax: 'mín–máx', zscore: 'z-score' } as const;

/**
 * The best designs among those shown, as horizontal bars of their weighted score (0–100).
 * Each bar is split by column: a segment's length is that column's scaled value times its
 * weight share, so the bar says why a design ranks where it does.
 */
function buildRanking(spec: ChartSpec, ctx: ChartContext): BuiltChart {
    const { dataset, theme: t } = ctx;
    const s = ctx.fontScale;
    if (!ctx.ranking) return { option: {}, empty: 'Escolha as colunas e os pesos no menu à direita.' };
    const result = computeRanking(ctx.rows, ctx.ranking, dataset);
    if (result.terms.length === 0) return { option: {}, empty: 'Escolha as colunas e os pesos no menu à direita.' };
    const top = result.ranked.slice(0, Math.max(1, spec.limit ?? 25));
    const palette = spec.palette ?? DEFAULT_CHART.palette;
    const labels = radarLabels(
        dataset,
        result.terms.map((x) => x.key),
    );
    const dim = ctx.selection.size > 0;
    const termName = (i: number) => `${labels[i]}${result.terms[i]!.inverted ? ' ↓' : ''} · ${Math.round(result.terms[i]!.share * 100)}%`;

    const tip = (k: number) => {
        const r = top[k]!;
        const head = `<div style="font-weight:600;margin-bottom:2px">#${r.rank} · ${shortName(r.row.id)}${ctx.chosen?.has(r.row.id) ? ' ★' : ''}</div><div style="color:${t.textMuted};margin-bottom:${result.backboneKey ? 2 : 6}px">nota <b style="color:${t.text};font-family:${MONO}">${r.score.toFixed(1)}</b> / 100 · de ${result.ranked.length} designs</div>${result.backboneKey ? `<div style="color:${t.textMuted};margin-bottom:6px">backbone <span style="font-family:${MONO};color:${t.text}">${shortName(r.backbone || '—')}</span> · ${r.backboneRank}º dele (máx. ${result.perBackbone})</div>` : ''}`;
        const cell = (x: string, extra = '') => `<td style="padding:1px 0 1px 12px;text-align:right;font-family:${MONO}${extra}">${x}</td>`;
        let rows = `<tr style="color:${t.textMuted};font-size:${9.5 * s}px"><td></td>${cell('valor')}${cell('escala')}${cell('peso')}${cell('pontos')}</tr>`;
        result.terms.forEach((term, i) => {
            const v = numberOf(r.row, term.key);
            const p = r.parts[i]!;
            rows += `<tr><td style="padding:1px 0"><span style="display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px;background:${seriesColor(palette, i)}"></span>${labels[i]}${term.inverted ? ' ↓' : ''}</td>${cell(v === null ? '—' : fmt(v))}${cell(p.scaled === null ? '—' : String(Math.round(p.scaled)), `;color:${t.textMuted}`)}${cell(`${Math.round(term.share * 100)}%`, `;color:${t.textMuted}`)}${cell(p.contribution.toFixed(1))}</tr>`;
        });
        return `${head}<table style="border-collapse:collapse">${rows}</table><div style="color:${t.textMuted};margin-top:5px;font-size:${10 * s}px">escala ${METHOD_LABEL[ctx.ranking!.method]} entre os designs filtrados · ↓ menor é melhor</div>`;
    };

    const series: Record<string, unknown>[] = result.terms.map((_, i) => ({
        type: 'bar',
        name: termName(i),
        stack: 'score',
        barWidth: '62%',
        itemStyle: { color: seriesColor(palette, i), borderColor: t.background, borderWidth: 0.5 },
        emphasis: { focus: 'none' },
        data: top.map((r, k) => {
            const faded = dim && !ctx.selection.has(r.row.id) && ctx.hovered !== r.row.id;
            return {
                value: r.parts[i]!.contribution,
                rowId: r.row.id,
                k,
                itemStyle: {
                    // Light dimming: the ranking stays readable while one design is selected.
                    opacity: faded ? 0.5 : 1,
                    // Round only the outer end of the stack.
                    borderRadius: i === result.terms.length - 1 ? [0, 4 * s, 4 * s, 0] : 0,
                },
            };
        }),
    }));
    // The total at the end of each bar.
    series.push({
        type: 'bar',
        name: '__total',
        stack: 'score',
        silent: true,
        itemStyle: { color: 'transparent' },
        label: {
            show: spec.showValues !== false,
            position: 'insideLeft',
            distance: 4 * s,
            formatter: (p: { dataIndex: number }) => top[p.dataIndex]!.score.toFixed(1),
            ...textStyle(t, 10 * s),
            fontFamily: MONO,
            fontWeight: 600,
        },
        data: top.map(() => 0.0001),
        tooltip: { show: false },
        // In a short cell the bars get thin: drop the scores that would collide.
        labelLayout: { hideOverlap: true },
    });

    const rankWidth = String(top[top.length - 1]!.rank).length;
    const categories = top.map((r) => `${String(r.rank).padStart(rankWidth, ' ')}  ${shortName(r.row.id)}${ctx.chosen?.has(r.row.id) ? ' ★' : ''}`);
    const legendOn = spec.showLegend !== false && !ctx.compact;
    return {
        empty: null,
        option: {
            title: titleBlock(
                {
                    ...spec,
                    // Ranked = passed the filters minus those over their backbone's limit.
                    subtitle:
                        spec.subtitle ||
                        (result.backboneKey
                            ? `Top ${top.length} de ${result.ranked.length} · ${ctx.rows.length} filtrados, ${result.excluded.length} fora (máx. ${result.perBackbone}/backbone)`
                            : `Top ${top.length} de ${result.ranked.length} filtrados · nota 0–100 (${METHOD_LABEL[ctx.ranking.method]})`),
                },
                t,
                s,
                ctx.lettered,
            ),
            tooltip: { ...tooltipBase(t, s), trigger: 'item', formatter: (p: { data?: { k?: number } }) => (p.data?.k === undefined ? '' : tip(p.data.k)) },
            legend: { ...legend(t, s, legendOn, result.terms.map((_, i) => termName(i))), top: undefined, bottom: 0, right: undefined, left: 'center', width: '96%' },
            grid: { ...gridFor({ ...spec, subtitle: 'x', showLegend: false }, s, { right: 40 * s, top: 14 }), bottom: legendOn ? 34 * s : 8 },
            xAxis: { type: 'value', min: 0, max: 100, ...axis(t, s, undefined, { grid: spec.showGrid !== false }), splitNumber: 4 },
            yAxis: {
                type: 'category',
                inverse: true,
                data: categories,
                ...axis(t, s, undefined, { grid: false, category: true }),
                axisLabel: {
                    ...textStyle(t, 10 * s),
                    fontFamily: MONO,
                    margin: 8 * s,
                    // Selected designs stand out in the axis too.
                    formatter: (v: string, i: number) => (ctx.selection.has(top[i]?.row.id ?? '') ? `{sel|${v}}` : v),
                    rich: { sel: { fontFamily: MONO, fontSize: 10 * s, color: t.text, fontWeight: 700 } },
                },
            },
            series: series as EChartsOption['series'],
            animationDuration: 380,
        } as unknown as EChartsOption,
    };
}

export function specReady(spec: ChartSpec): boolean {
    const info = CHART_TYPES[spec.type];
    return info.required.every((r) => (r === 'columns' ? (spec.columns?.length ?? 0) > 0 : r === 'gates' ? (spec.gates?.length ?? 0) > 0 : Boolean(spec[r])));
}

export function buildChart(spec: ChartSpec, ctx: ChartContext): BuiltChart {
    F = { ...DEFAULT_FONTS, ...ctx.fonts };
    if (!specReady(spec)) {
        const info = CHART_TYPES[spec.type];
        return { option: {}, empty: `Escolha ${info.required.map((r) => (r === 'columns' ? 'as métricas' : r === 'gates' ? 'os critérios' : `o eixo ${r.toUpperCase()}`)).join(' e ')}.` };
    }
    if (ctx.rows.length === 0) return { option: {}, empty: 'Nenhum design passa pelos filtros.' };
    switch (spec.type) {
        case 'scatter':
            return buildScatter(spec, ctx);
        case 'histogram':
            return buildHistogram(spec, ctx);
        case 'violin':
            return buildDistribution(spec, ctx, true);
        case 'box':
            return buildDistribution(spec, ctx, false);
        case 'bar':
            return buildBar(spec, ctx);
        case 'stacked':
            return buildStacked(spec, ctx);
        case 'line':
            return buildLine(spec, ctx);
        case 'heatmap':
            return buildHeatmap(spec, ctx);
        case 'correlation':
            return buildCorrelation(spec, ctx);
        case 'dumbbell':
            return buildDumbbell(spec, ctx);
        case 'parallel':
            return buildParallel(spec, ctx);
        case 'funnel':
            return buildFunnel(spec, ctx);
        case 'profile':
            return buildProfile(spec, ctx);
        case 'radar':
            return buildRadar(spec, ctx);
        case 'ranking':
            return buildRanking(spec, ctx);
    }
}

export const chartThemeOf = (id: keyof typeof THEMES): ChartTheme => THEMES[id];
