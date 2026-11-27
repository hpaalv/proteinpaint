import { useState } from 'react';
import * as E from '@/engine';
import type { Column, ColumnKind, Dataset } from '@/dataset/types';
import { column } from '@/dataset/types';
import { CHART_TYPES, lowerIsBetter, type ChartSpec, type ChartType, type Gate, type Panel, type StructureCellSpec } from '@/panels/types';
import { RAMPS, SERIES_PALETTES, THEMES, type RampId, type SeriesPaletteId, type ThemeId } from '@/panels/theme';
import { gateLabel, POINTS_LIMIT, DEFAULT_FONTS, radarLabels } from '@/panels/charts';
import {
    addPanel,
    cellRowId,
    duplicatePanel,
    openDesignPanel,
    patchChart,
    patchPanel,
    patchStructure,
    patchText,
    removeCell,
    removePanel,
    resetDesignRadar,
    chooseTop,
    patchRankTerm,
    removeRankTerm,
    setRanking,
    rowById,
    selectPanel,
    setCellPointer,
    toggleChosen,
    useData,
} from '@/store/data';
import { loadPaths } from '@/store/actions';
import { setPanels, useApp } from '@/store/app';
import { structureViewers } from './StructureCell';
import { detectBackbones, exportPanelImage, exportCellImage, exportRankingCsv, exportTableCsv } from '@/store/dataActions';
import { backboneColumn, DEFAULT_PER_BACKBONE, guessBackboneColumn, isInverted, type RankMethod } from '@/dataset/ranking';
import { useRanking } from './hooks';
import { Button, Field, IconButton, Section, Segmented, Select, Slider, TextInput, Toggle, cx } from '../components/Primitives';
import { Icon } from '../components/Icon';
import { useActiveCell, useActivePanel, useFilteredRows } from './hooks';

// ---------------------------------------------------------------------------
// Column pickers
// ---------------------------------------------------------------------------

function columnsOf(dataset: Dataset, kinds?: ColumnKind[]): Column[] {
    return kinds ? dataset.columns.filter((c) => kinds.includes(c.kind)) : dataset.columns;
}

function ColumnSelect({
    dataset,
    value,
    onChange,
    kinds,
    allowEmpty,
    label,
}: {
    dataset: Dataset;
    value: string | undefined;
    onChange: (key: string | undefined) => void;
    kinds?: ColumnKind[];
    allowEmpty?: boolean;
    label: string;
}) {
    const options = columnsOf(dataset, kinds);
    return (
        <Field label={label}>
            <Select
                value={value ?? ''}
                onChange={(v) => onChange(v || undefined)}
                options={[...(allowEmpty ? [{ value: '', label: '— nenhum —' }] : []), ...options.map((c) => ({ value: c.key, label: c.unit ? `${c.label} (${c.unit})` : c.label }))]}
            />
        </Field>
    );
}

function MultiColumnSelect({ dataset, values, onChange, kinds, label }: { dataset: Dataset; values: string[]; onChange: (keys: string[]) => void; kinds?: ColumnKind[]; label: string }) {
    const [query, setQuery] = useState('');
    const options = columnsOf(dataset, kinds).filter((c) => !query || c.label.toLowerCase().includes(query.toLowerCase()) || c.key.toLowerCase().includes(query.toLowerCase()));
    return (
        <Field label={`${label} · ${values.length} escolhida${values.length === 1 ? '' : 's'}`}>
            <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                placeholder="filtrar métricas…"
                className="h-6 w-full rounded border border-stroke-2 bg-bg-1 px-2 text-[11.5px] outline-none focus:border-accent"
            />
            <div className="scroll-themed max-h-44 overflow-y-auto rounded-md border border-stroke bg-bg-1 p-1">
                {options.map((c) => {
                    const on = values.includes(c.key);
                    return (
                        <button
                            key={c.key}
                            type="button"
                            onClick={() => onChange(on ? values.filter((k) => k !== c.key) : [...values, c.key])}
                            className={cx('flex h-6 w-full items-center gap-1.5 rounded px-1.5 text-left text-[11.5px] transition-colors', on ? 'bg-accent/15 text-accent' : 'text-text-1 hover:bg-bg-3')}
                        >
                            <span className={cx('h-2.5 w-2.5 shrink-0 rounded-[3px] border', on ? 'border-accent bg-accent' : 'border-stroke-2')} />
                            <span className="min-w-0 flex-1 truncate">{c.label}</span>
                        </button>
                    );
                })}
            </div>
            {values.length > 0 && (
                <button type="button" onClick={() => onChange([])} className="self-start text-[10.5px] text-text-2 hover:text-text-0">
                    limpar
                </button>
            )}
        </Field>
    );
}

// ---------------------------------------------------------------------------
// Chart menus
// ---------------------------------------------------------------------------

const CHART_ORDER: ChartType[] = ['scatter', 'histogram', 'violin', 'box', 'bar', 'stacked', 'line', 'heatmap', 'correlation', 'dumbbell', 'parallel', 'funnel', 'profile', 'radar', 'ranking'];

/** A tiny glyph per chart type — faster to recognise than a label alone. */
function ChartGlyph({ type, className }: { type: ChartType; className?: string }) {
    const paths: Record<ChartType, React.ReactNode> = {
        scatter: (
            <>
                <circle cx="6" cy="16" r="2" />
                <circle cx="11" cy="9" r="2" />
                <circle cx="17" cy="12" r="2" />
                <circle cx="19" cy="6" r="2" />
            </>
        ),
        histogram: (
            <>
                <rect x="4" y="12" width="3.4" height="8" />
                <rect x="8.5" y="7" width="3.4" height="13" />
                <rect x="13" y="10" width="3.4" height="10" />
                <rect x="17.5" y="15" width="3.4" height="5" />
            </>
        ),
        violin: (
            <>
                <path d="M8 4c3 3 3 13 0 16-3-3-3-13 0-16z" />
                <path d="M17 6c2.5 2.5 2.5 9.5 0 12-2.5-2.5-2.5-9.5 0-12z" />
            </>
        ),
        box: (
            <>
                <rect x="5" y="8" width="6" height="8" />
                <path d="M8 4v4M8 16v4" />
                <rect x="14" y="10" width="6" height="6" />
                <path d="M17 6v4M17 16v3" />
            </>
        ),
        bar: (
            <>
                <rect x="4" y="9" width="4" height="11" />
                <rect x="10" y="5" width="4" height="15" />
                <rect x="16" y="13" width="4" height="7" />
            </>
        ),
        stacked: (
            <>
                <rect x="5" y="13" width="5" height="7" />
                <rect x="5" y="7" width="5" height="5" />
                <rect x="14" y="11" width="5" height="9" />
                <rect x="14" y="5" width="5" height="5" />
            </>
        ),
        line: <path d="M4 17l5-6 4 3 7-9" />,
        heatmap: (
            <>
                <rect x="4" y="5" width="6" height="6" />
                <rect x="12" y="5" width="6" height="6" />
                <rect x="4" y="13" width="6" height="6" />
                <rect x="12" y="13" width="6" height="6" />
            </>
        ),
        correlation: (
            <>
                <rect x="4" y="4" width="7" height="7" />
                <rect x="13" y="13" width="7" height="7" />
                <path d="M4 20l16-16" />
            </>
        ),
        dumbbell: (
            <>
                <circle cx="7" cy="8" r="2" />
                <circle cx="17" cy="16" r="2" />
                <path d="M8.6 9.6l6.8 4.8" />
            </>
        ),
        parallel: (
            <>
                <path d="M5 4v16M12 4v16M19 4v16" />
                <path d="M5 9l7 6 7-8" />
            </>
        ),
        funnel: <path d="M4 5h16l-6 7v7l-4-2v-5z" />,
        profile: (
            <>
                <path d="M12 3v18" strokeDasharray="2 2" />
                <path d="M4 6h16M4 12h16M4 18h16" opacity="0.35" />
                <path d="M15 4.5l1.5 1.5-1.5 1.5-1.5-1.5zM7 10.5l1.5 1.5L7 13.5 5.5 12zM17 16.5l1.5 1.5-1.5 1.5-1.5-1.5z" />
            </>
        ),
        ranking: (
            <>
                <path d="M4 6h15M4 12h11M4 18h7" strokeWidth="2.6" />
            </>
        ),
        radar: (
            <>
                <path d="M12 3l8.5 6.2-3.3 10H6.8L3.5 9.2z" opacity="0.35" />
                <path d="M12 7l5 3.6-2.4 6.1H9.2L7.4 10.4z" fill="currentColor" fillOpacity="0.25" />
            </>
        ),
    };
    return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className}>
            {paths[type]}
        </svg>
    );
}

function ChartTypeGallery({ value, onChange }: { value: ChartType; onChange: (t: ChartType) => void }) {
    return (
        <div className="grid grid-cols-4 gap-1">
            {CHART_ORDER.map((t) => (
                <button
                    key={t}
                    type="button"
                    title={CHART_TYPES[t].hint}
                    onClick={() => onChange(t)}
                    className={cx(
                        'press flex h-[46px] flex-col items-center justify-center gap-0.5 rounded-md border text-[9.5px]',
                        value === t ? 'border-accent bg-accent/12 text-accent' : 'border-stroke-2 bg-bg-2 text-text-2 hover:border-text-2 hover:text-text-0',
                    )}
                >
                    <ChartGlyph type={t} />
                    {CHART_TYPES[t].label.split(' ')[0]}
                </button>
            ))}
        </div>
    );
}

function PalettePicker({ value, onChange }: { value: SeriesPaletteId; onChange: (v: SeriesPaletteId) => void }) {
    return (
        <Field label="Paleta das séries">
            <div className="flex flex-col gap-1">
                {(Object.keys(SERIES_PALETTES) as SeriesPaletteId[]).map((id) => (
                    <button
                        key={id}
                        type="button"
                        onClick={() => onChange(id)}
                        className={cx('press flex items-center gap-2 rounded-md border px-1.5 py-1', value === id ? 'border-accent bg-accent/10' : 'border-stroke-2 hover:border-text-2')}
                    >
                        <span className="flex gap-0.5">
                            {SERIES_PALETTES[id].slice(0, 7).map((c) => (
                                <span key={c} className="h-3 w-3 rounded-[3px]" style={{ background: c }} />
                            ))}
                        </span>
                        <span className={cx('text-[10.5px]', value === id ? 'text-accent' : 'text-text-2')}>{id}</span>
                    </button>
                ))}
            </div>
        </Field>
    );
}

function RampPicker({ value, onChange }: { value: RampId; onChange: (v: RampId) => void }) {
    return (
        <Field label="Escala de cor">
            <div className="grid grid-cols-2 gap-1">
                {(Object.keys(RAMPS) as RampId[]).map((id) => (
                    <button
                        key={id}
                        type="button"
                        onClick={() => onChange(id)}
                        className={cx('press flex flex-col gap-1 rounded-md border p-1', value === id ? 'border-accent' : 'border-stroke-2 hover:border-text-2')}
                    >
                        <span className="h-2.5 w-full rounded-[3px]" style={{ background: `linear-gradient(90deg, ${RAMPS[id].join(',')})` }} />
                        <span className={cx('text-[10px]', value === id ? 'text-accent' : 'text-text-2')}>{id}</span>
                    </button>
                ))}
            </div>
        </Field>
    );
}

function ReferenceEditor({ spec, cellId }: { spec: ChartSpec; cellId: string }) {
    const lines = spec.reference ?? [];
    return (
        <Field label="Linhas de referência">
            {lines.map((r, i) => (
                <div key={i} className="flex items-center gap-1">
                    <Segmented<'x' | 'y'>
                        className="w-[76px] shrink-0"
                        value={r.axis}
                        onChange={(axis) => patchChart(cellId, { reference: lines.map((l, k) => (k === i ? { ...l, axis } : l)) })}
                        options={[
                            { value: 'x', label: 'X' },
                            { value: 'y', label: 'Y' },
                        ]}
                    />
                    <input
                        type="number"
                        value={r.value}
                        onChange={(e) => patchChart(cellId, { reference: lines.map((l, k) => (k === i ? { ...l, value: Number(e.target.value) } : l)) })}
                        onKeyDown={(e) => e.stopPropagation()}
                        className="tnum h-6 w-16 rounded border border-stroke-2 bg-bg-1 px-1.5 text-[11.5px] outline-none focus:border-accent"
                    />
                    <input
                        value={r.label ?? ''}
                        placeholder="rótulo"
                        onChange={(e) => patchChart(cellId, { reference: lines.map((l, k) => (k === i ? { ...l, label: e.target.value } : l)) })}
                        onKeyDown={(e) => e.stopPropagation()}
                        className="h-6 min-w-0 flex-1 rounded border border-stroke-2 bg-bg-1 px-1.5 text-[11.5px] outline-none focus:border-accent"
                    />
                    <IconButton icon="trash" size={20} title="Remover" onClick={() => patchChart(cellId, { reference: lines.filter((_, k) => k !== i) })} />
                </div>
            ))}
            <Button icon="plus" variant="ghost" onClick={() => patchChart(cellId, { reference: [...lines, { axis: 'y', value: 0 }] })}>
                Adicionar linha
            </Button>
        </Field>
    );
}

function GateEditor({ dataset, spec, cellId }: { dataset: Dataset; spec: ChartSpec; cellId: string }) {
    const gates = spec.gates ?? [];
    const numeric = dataset.columns.filter((c) => c.kind === 'number');
    const update = (i: number, patch: Partial<Gate>) => patchChart(cellId, { gates: gates.map((g, k) => (k === i ? { ...g, ...patch } : g)) });
    return (
        <Field label="Critérios cumulativos">
            {gates.map((g, i) => (
                <div key={i} className="flex items-center gap-1">
                    <span className="tnum w-4 shrink-0 text-center text-[10px] text-text-2">{i + 1}</span>
                    <Select className="min-w-0 flex-1" value={g.key} onChange={(key) => update(i, { key })} options={numeric.map((c) => ({ value: c.key, label: c.label }))} />
                    <Select
                        className="w-14 shrink-0"
                        value={g.op}
                        onChange={(op) => update(i, { op: op as Gate['op'] })}
                        options={[
                            { value: '>=', label: '≥' },
                            { value: '<=', label: '≤' },
                            { value: '>', label: '>' },
                            { value: '<', label: '<' },
                            { value: '==', label: '=' },
                        ]}
                    />
                    <input
                        type="number"
                        step="any"
                        value={g.value}
                        onChange={(e) => update(i, { value: Number(e.target.value) })}
                        onKeyDown={(e) => e.stopPropagation()}
                        className="tnum h-6 w-16 shrink-0 rounded border border-stroke-2 bg-bg-1 px-1.5 text-[11.5px] outline-none focus:border-accent"
                    />
                    <IconButton icon="trash" size={20} title="Remover critério" onClick={() => patchChart(cellId, { gates: gates.filter((_, k) => k !== i) })} />
                </div>
            ))}
            <Button
                icon="plus"
                variant="ghost"
                onClick={() => {
                    const col = numeric[0];
                    if (col) patchChart(cellId, { gates: [...gates, { key: col.key, op: '>=', value: Number((col.range?.[0] ?? 0).toFixed(2)) }] });
                }}
            >
                Adicionar critério
            </Button>
            {gates.length > 0 && <p className="text-[10px] leading-snug text-text-2">{gates.map((g) => gateLabel(dataset, g)).join(' · ')}</p>}
        </Field>
    );
}

function ChosenToggle({ id }: { id: string }) {
    const isChosen = useData((s) => s.chosen.includes(id));
    return (
        <Button onClick={() => toggleChosen(id)} title={isChosen ? 'Tirar dos escolhidos' : 'Marcar como escolhido'}>
            <Icon name="star" size={12} className={isChosen ? 'fill-warn text-warn' : ''} />
            {isChosen ? 'Escolhido' : 'Marcar como escolhido'}
        </Button>
    );
}

/** Which design a profile shows: pinned, or whatever is selected. */
function ProfileDesignField({ cellId, spec }: { cellId: string; spec: ChartSpec }) {
    const selected = useData((s) => (s.selection.size > 0 ? s.selection.values().next().value! : null));
    const shown = spec.rowId ?? selected;
    return (
        <Field label="Design">
            <div className="mono truncate text-[11.5px] text-text-0" title={shown ?? undefined}>
                {shown ?? 'nenhum selecionado'}
            </div>
            {shown && <ChosenToggle id={shown} />}
            {spec.rowId ? (
                <Button onClick={() => patchChart(cellId, { rowId: undefined })} title="Passa a mostrar o design clicado nos gráficos ou na tabela">
                    Seguir a seleção
                </Button>
            ) : (
                <Button disabled={!selected} onClick={() => selected && patchChart(cellId, { rowId: selected })} title="Mantém este design mesmo quando outro for clicado">
                    Fixar este design
                </Button>
            )}
        </Field>
    );
}

/**
 * The radar's spokes, in drawing order (clockwise from the top): move, flip the direction
 * ("less is better" draws a low value outward) or drop each one. In a design panel these
 * choices are the session's: the next design opens with the same spokes.
 */
function RadarMetricsField({ dataset, cellId, spec }: { dataset: Dataset; cellId: string; spec: ChartSpec }) {
    const keys = spec.columns ?? [];
    const labels = radarLabels(dataset, keys);
    const pinned = Boolean(spec.rowId);
    const move = (i: number, d: -1 | 1) => {
        const next = [...keys];
        const j = i + d;
        if (j < 0 || j >= next.length) return;
        [next[i], next[j]] = [next[j]!, next[i]!];
        patchChart(cellId, { columns: next });
    };
    return (
        <>
            <Field label={`Eixos do radar · ${keys.length}${keys.length < 3 ? ' (mínimo 3)' : ''}`}>
                <div className="flex flex-col gap-0.5 rounded-md border border-stroke bg-bg-1 p-1">
                    {keys.length === 0 && <p className="px-1.5 py-1 text-[11px] text-text-2">Nenhuma métrica: escolha abaixo.</p>}
                    {keys.map((key, i) => {
                        const col = dataset.columns.find((c) => c.key === key);
                        const inverted = spec.invert?.[key] ?? lowerIsBetter(key);
                        return (
                            <div key={key} className="group flex h-6 items-center gap-1 rounded px-1 hover:bg-bg-3">
                                <span className="tnum w-3.5 shrink-0 text-center text-[9.5px] text-text-2">{i + 1}</span>
                                <span className={cx('min-w-0 flex-1 truncate text-[11.5px]', col ? 'text-text-0' : 'text-text-2 line-through')} title={col ? key : `${key} não existe nesta tabela`}>
                                    {labels[i]}
                                </span>
                                <button
                                    type="button"
                                    onClick={() => patchChart(cellId, { invert: { ...spec.invert, [key]: !inverted } })}
                                    title={inverted ? 'Menor é melhor: valores baixos ficam para fora. Clique para inverter.' : 'Maior é melhor: valores altos ficam para fora. Clique para inverter.'}
                                    className={cx('h-5 shrink-0 rounded border px-1 text-[9.5px] transition-colors', inverted ? 'border-warn/50 text-warn' : 'border-stroke-2 text-text-2 hover:text-text-0')}
                                >
                                    {inverted ? '↓ menor' : '↑ maior'}
                                </button>
                                <IconButton icon="up" size={20} title="Subir" disabled={i === 0} onClick={() => move(i, -1)} />
                                <IconButton icon="down" size={20} title="Descer" disabled={i === keys.length - 1} onClick={() => move(i, 1)} />
                                <IconButton icon="close" size={20} title="Tirar do radar" onClick={() => patchChart(cellId, { columns: keys.filter((k) => k !== key) })} />
                            </div>
                        );
                    })}
                </div>
            </Field>
            <MultiColumnSelect dataset={dataset} label="Adicionar ou tirar métricas" values={keys} kinds={['number']} onChange={(columns) => patchChart(cellId, { columns })} />
            <Field label="Escala de cada eixo">
                <Segmented<'percentile' | 'minmax'>
                    value={spec.radarScale ?? 'percentile'}
                    onChange={(radarScale) => patchChart(cellId, { radarScale })}
                    options={[
                        { value: 'percentile', label: 'Percentil', title: 'Posição do design entre todos os designs (0–100); o anel do meio é a mediana' },
                        { value: 'minmax', label: 'Mín–máx', title: 'Distância entre o pior e o melhor valor do conjunto' },
                    ]}
                />
            </Field>
            <Field label="Médias por trás do design">
                <Segmented<'all' | 'own' | 'none'>
                    value={spec.radarGroups ?? ((spec.group ?? dataset.groupKey) && (column(dataset, spec.group ?? dataset.groupKey ?? undefined)?.categories?.length ?? 0) > 5 ? 'own' : 'all')}
                    onChange={(radarGroups) => patchChart(cellId, { radarGroups })}
                    options={[
                        { value: 'all', label: 'Todos', title: 'A média de cada protocolo' },
                        { value: 'own', label: 'Só o dele', title: 'Só a média do protocolo do design' },
                        { value: 'none', label: 'Nenhuma' },
                    ]}
                />
            </Field>
            {pinned && (
                <div className="flex flex-col gap-1.5 rounded-md border border-accent/25 bg-accent/6 p-2">
                    <p className="text-[10.5px] leading-snug text-text-1">
                        <Icon name="pin" size={11} className="mr-1 inline text-accent" />
                        Estas escolhas valem para todos os painéis de design desta sessão, abertos e próximos, e vão no arquivo da sessão.
                    </p>
                    <Button icon="reset" variant="ghost" onClick={() => resetDesignRadar(cellId)} title="Volta às métricas essenciais, com direções automáticas">
                        Restaurar métricas padrão
                    </Button>
                </div>
            )}
        </>
    );
}

/**
 * The session's ranking: which columns count, how much each weighs and which way is
 * better. Weights are relative (shown as their share of the score); the ranked designs
 * are those passing the filters, scaled among themselves.
 */
/**
 * At most N designs of one backbone in the ranking, so the top is not five sequences of
 * the same scaffold. The column is guessed from the names and can be changed; 0 turns it off.
 */
function BackboneLimit({ dataset }: { dataset: Dataset }) {
    const ranking = useData((s) => s.ranking);
    const scan = useData((s) => s.backboneScan);
    const result = useRanking();
    const limit = ranking.perBackbone ?? DEFAULT_PER_BACKBONE;
    const guessed = guessBackboneColumn(dataset);
    const key = ranking.backboneKey === undefined ? guessed : ranking.backboneKey;
    const active = backboneColumn(dataset, ranking);
    const activeColumn = column(dataset, active);
    // How many backbones the chosen column actually tells apart, and whether it is empty.
    const groups = activeColumn ? new Set(dataset.rows.map((r) => String(r.values[activeColumn.key] ?? '')).filter(Boolean)).size : 0;
    const withStructure = dataset.rows.filter((r) => r.structurePath).length;
    const options = dataset.columns.filter((c) => (c.kind === 'category' || c.kind === 'text') && c.key !== dataset.idKey);
    return (
        <Field label="Limite por backbone">
            <div className="flex items-center gap-1.5">
                <span className="text-[11.5px] text-text-1">no máximo</span>
                <input
                    type="number"
                    min={0}
                    step={1}
                    value={limit}
                    title="Designs do mesmo backbone que podem entrar no ranking (0 = sem limite)"
                    onChange={(e) => setRanking({ perBackbone: Math.max(0, Math.round(Number(e.target.value) || 0)) })}
                    onKeyDown={(e) => e.stopPropagation()}
                    className="tnum h-6 w-12 rounded border border-stroke-2 bg-bg-1 px-1.5 text-right text-[11.5px] outline-none focus:border-accent"
                />
                <span className="text-[11.5px] text-text-1">por backbone</span>
            </div>
            <Select
                value={key ?? ''}
                onChange={(v) => setRanking({ backboneKey: v === '' ? null : v })}
                options={[
                    { value: '', label: '— nenhuma coluna (sem limite) —' },
                    ...options.map((c) => ({ value: c.key, label: `${c.label}${c.key === guessed ? ' (detectada)' : ''}${c.count === 0 ? ' — vazia' : ''}` })),
                ]}
            />
            <Button
                icon="layers"
                loading={Boolean(scan)}
                disabled={withStructure < 2}
                title={
                    withStructure < 2
                        ? 'Os designs desta tabela não têm arquivos 3D.'
                        : `Lê o Cα de ${withStructure} arquivos e agrupa os designs que se superpõem (RMSD < 2 Å)`
                }
                onClick={() => void detectBackbones()}
            >
                {scan ? `Lendo ${scan.done}/${scan.total}…` : 'Agrupar pela estrutura 3D'}
            </Button>
            <p className="text-[10.5px] leading-snug text-text-2">
                {activeColumn && activeColumn.count === 0
                    ? `A coluna "${activeColumn.label}" está vazia na tabela: ela não separa backbone nenhum. Agrupe pela estrutura 3D.`
                    : !active
                      ? limit <= 0
                          ? 'Sem limite: 0 desliga.'
                          : 'Nenhuma coluna da tabela identifica o backbone. Agrupe pela estrutura 3D ou escolha uma coluna.'
                      : result
                        ? `${groups} backbones nesta coluna. Do melhor para o pior, cada um entra até ${limit} vezes; ${result.excluded.length} design${result.excluded.length === 1 ? '' : 's'} ficaram de fora (aparecem no fim da tabela). A nota não muda.`
                        : `${groups} backbones nesta coluna; cada um entra até ${limit} vezes.`}
            </p>
        </Field>
    );
}

function RankingEditor({ dataset, cellId, spec }: { dataset: Dataset; cellId: string; spec: ChartSpec }) {
    const ranking = useData((s) => s.ranking);
    const shown = useFilteredRows().length;
    const [topN, setTopN] = useState(10);
    const keys = ranking.terms.map((t) => t.key);
    const labels = radarLabels(dataset, keys);
    const numeric = new Set(dataset.columns.filter((c) => c.kind === 'number').map((c) => c.key));
    const total = ranking.terms.reduce((a, t) => a + (numeric.has(t.key) ? Math.max(0, t.weight) : 0), 0) || 1;
    return (
        <>
            <Field label={`Colunas e pesos · ${keys.length}`}>
                <div className="flex flex-col gap-0.5 rounded-md border border-stroke bg-bg-1 p-1">
                    {keys.length === 0 && <p className="px-1.5 py-1 text-[11px] text-text-2">Nenhuma coluna: escolha abaixo.</p>}
                    {ranking.terms.map((term, i) => {
                        const known = numeric.has(term.key);
                        const inverted = isInverted(term);
                        const share = known ? Math.max(0, term.weight) / total : 0;
                        return (
                            <div key={term.key} className="flex flex-col gap-0.5 rounded px-1 py-0.5 hover:bg-bg-3">
                                <div className="flex h-6 items-center gap-1">
                                    <span className={cx('min-w-0 flex-1 truncate text-[11.5px]', known ? 'text-text-0' : 'text-text-2 line-through')} title={known ? term.key : `${term.key} não existe nesta tabela`}>
                                        {labels[i]}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => patchRankTerm(term.key, { invert: !inverted })}
                                        title={inverted ? 'Menor é melhor. Clique para inverter.' : 'Maior é melhor. Clique para inverter.'}
                                        className={cx('h-5 shrink-0 rounded border px-1 text-[9.5px] transition-colors', inverted ? 'border-warn/50 text-warn' : 'border-stroke-2 text-text-2 hover:text-text-0')}
                                    >
                                        {inverted ? '↓ menor' : '↑ maior'}
                                    </button>
                                    <input
                                        type="number"
                                        min={0}
                                        step={0.5}
                                        value={term.weight}
                                        title="Peso (relativo)"
                                        onChange={(e) => patchRankTerm(term.key, { weight: Math.max(0, Number(e.target.value) || 0) })}
                                        onKeyDown={(e) => e.stopPropagation()}
                                        className="tnum h-5 w-12 shrink-0 rounded border border-stroke-2 bg-bg-0 px-1 text-right text-[11px] outline-none focus:border-accent"
                                    />
                                    <IconButton icon="close" size={20} title="Tirar do ranqueamento" onClick={() => removeRankTerm(term.key)} />
                                </div>
                                <div className="flex items-center gap-1.5 pl-0.5">
                                    <span className="h-1 flex-1 overflow-hidden rounded-full bg-stroke">
                                        <span className="block h-full rounded-full bg-accent/80 transition-[width] duration-300" style={{ width: `${share * 100}%` }} />
                                    </span>
                                    <span className="tnum w-8 text-right text-[9.5px] text-text-2">{Math.round(share * 100)}%</span>
                                </div>
                            </div>
                        );
                    })}
                </div>
                {keys.length > 1 && (
                    <button type="button" onClick={() => setRanking({ terms: ranking.terms.map((t) => ({ ...t, weight: 1 })) })} className="self-start text-[10.5px] text-text-2 hover:text-text-0">
                        pesos iguais
                    </button>
                )}
            </Field>
            <MultiColumnSelect
                dataset={dataset}
                label="Adicionar ou tirar colunas"
                values={keys}
                kinds={['number']}
                onChange={(next) => setRanking({ terms: next.map((k) => ranking.terms.find((t) => t.key === k) ?? { key: k, weight: 1 }) })}
            />
            <Field label="Escala de cada coluna">
                <Segmented<RankMethod>
                    value={ranking.method}
                    onChange={(method) => setRanking({ method })}
                    options={[
                        { value: 'percentile', label: 'Percentil', title: 'Posição entre os designs filtrados (0–100): robusto a valores extremos' },
                        { value: 'minmax', label: 'Mín–máx', title: 'Distância entre o pior e o melhor valor filtrado' },
                        { value: 'zscore', label: 'z-score', title: 'Desvios-padrão da média (±3 vira 0–100)' },
                    ]}
                />
            </Field>
            <Field label="Valor ausente">
                <Segmented<'worst' | 'skip'>
                    value={ranking.missing}
                    onChange={(missing) => setRanking({ missing })}
                    options={[
                        { value: 'worst', label: 'Conta como pior', title: 'Um design sem a coluna ganha 0 nela' },
                        { value: 'skip', label: 'Ignora a coluna', title: 'A nota do design usa só as colunas que ele tem' },
                    ]}
                />
            </Field>
            <BackboneLimit dataset={dataset} />
            <Slider label="Designs no gráfico" value={spec.limit ?? 25} min={5} max={100} step={1} defaultValue={25} onChange={(limit) => patchChart(cellId, { limit })} format={(v) => v.toFixed(0)} />
            <p className="text-[10.5px] leading-snug text-text-2">
                Entram os {shown} designs que passam nos filtros; a escala de cada coluna é calculada entre eles. As escolhas valem para a sessão inteira e vão no arquivo da sessão.
            </p>
            <Field label="Usar o ranqueamento">
                <div className="flex items-center gap-1">
                    <Button icon="star" disabled={keys.length === 0} onClick={() => chooseTop(topN)} title="Marca como escolhidos os primeiros do ranking (soma aos já escolhidos)">
                        Escolher os
                    </Button>
                    <input
                        type="number"
                        min={1}
                        value={topN}
                        onChange={(e) => setTopN(Math.max(1, Math.round(Number(e.target.value) || 1)))}
                        onKeyDown={(e) => e.stopPropagation()}
                        className="tnum h-7 w-14 rounded border border-stroke-2 bg-bg-1 px-1.5 text-right text-[11.5px] outline-none focus:border-accent"
                    />
                    <span className="text-[11.5px] text-text-1">primeiros</span>
                </div>
                <Button icon="download" disabled={keys.length === 0} onClick={() => void exportRankingCsv()} title="Posição, nota e, por coluna, valor, escala e pontos; depois as demais colunas">
                    Exportar ranking (.csv)
                </Button>
            </Field>
        </>
    );
}

function ChartMenus({ dataset, cellId, spec }: { dataset: Dataset; cellId: string; spec: ChartSpec }) {
    const info = CHART_TYPES[spec.type];
    const numericKinds: ColumnKind[] = ['number'];
    const catKinds: ColumnKind[] = ['category', 'text', 'number'];
    const has = (e: string) => info.encodings.includes(e as never);
    const shownRows = useFilteredRows().length;

    return (
        <>
            <Section title="Tipo de gráfico">
                <ChartTypeGallery value={spec.type} onChange={(type) => patchChart(cellId, { type })} />
                <p className="text-[10.5px] leading-snug text-text-2">{info.hint}</p>
            </Section>

            <Section title="Dados">
                {has('x') && (
                    <ColumnSelect
                        dataset={dataset}
                        label={spec.type === 'histogram' ? 'Métrica' : spec.type === 'violin' || spec.type === 'box' || spec.type === 'bar' || spec.type === 'stacked' || spec.type === 'dumbbell' ? 'Agrupar por' : 'Eixo X'}
                        value={spec.x}
                        kinds={spec.type === 'histogram' || spec.type === 'scatter' || spec.type === 'line' ? numericKinds : catKinds}
                        allowEmpty={spec.type === 'violin' || spec.type === 'box' || spec.type === 'dumbbell'}
                        onChange={(x) => patchChart(cellId, { x })}
                    />
                )}
                {has('y') && <ColumnSelect dataset={dataset} label={spec.type === 'bar' ? 'Valor (vazio = contagem)' : 'Eixo Y'} value={spec.y} kinds={numericKinds} allowEmpty={spec.type === 'bar'} onChange={(y) => patchChart(cellId, { y })} />}
                {has('y2') && <ColumnSelect dataset={dataset} label="Segunda métrica" value={spec.y2} kinds={numericKinds} allowEmpty onChange={(y2) => patchChart(cellId, { y2 })} />}
                {has('group') && <ColumnSelect dataset={dataset} label={spec.type === 'stacked' ? 'Empilhar por' : spec.type === 'profile' || spec.type === 'radar' ? 'Comparar com as médias de' : 'Separar séries por'} value={spec.group} kinds={['category', 'text']} allowEmpty onChange={(group) => patchChart(cellId, { group })} />}
                {has('color') && <ColumnSelect dataset={dataset} label="Cor por" value={spec.color} allowEmpty onChange={(color) => patchChart(cellId, { color })} />}
                {has('size') && <ColumnSelect dataset={dataset} label="Tamanho por" value={spec.size} kinds={numericKinds} allowEmpty onChange={(size) => patchChart(cellId, { size })} />}
                {has('rowKey') && <ColumnSelect dataset={dataset} label="Linhas (vazio = um design por linha)" value={spec.rowKey} kinds={['category', 'text']} allowEmpty onChange={(rowKey) => patchChart(cellId, { rowKey })} />}
                {has('columns') && spec.type !== 'radar' && <MultiColumnSelect dataset={dataset} label="Métricas" values={spec.columns ?? []} kinds={numericKinds} onChange={(columns) => patchChart(cellId, { columns })} />}
                {spec.type === 'funnel' && <GateEditor dataset={dataset} spec={spec} cellId={cellId} />}
                {spec.type === 'ranking' && <RankingEditor dataset={dataset} cellId={cellId} spec={spec} />}
                {spec.type === 'radar' && <RadarMetricsField dataset={dataset} cellId={cellId} spec={spec} />}
                {(spec.type === 'profile' || spec.type === 'radar') && <ProfileDesignField cellId={cellId} spec={spec} />}
                {(spec.type === 'violin' || spec.type === 'box') && (
                    <Field label="Pontos (um por design)">
                        <Segmented<'on' | 'off'>
                            // Same default as the chart: off for violins and for crowded boxes.
                            value={(spec.showPoints ?? (spec.type === 'box' && shownRows <= POINTS_LIMIT)) ? 'on' : 'off'}
                            onChange={(v) => patchChart(cellId, { showPoints: v === 'on' })}
                            options={[
                                { value: 'on', label: 'Mostrar' },
                                { value: 'off', label: 'Ocultar', title: 'Só a forma da distribuição; designs selecionados continuam marcados' },
                            ]}
                        />
                    </Field>
                )}
                {(spec.type === 'bar' || spec.type === 'heatmap' || spec.type === 'dumbbell' || spec.type === 'line') && (
                    <Field label="Agregação">
                        <Select
                            value={spec.aggregate ?? 'mean'}
                            onChange={(v) => patchChart(cellId, { aggregate: v as ChartSpec['aggregate'] })}
                            options={[
                                { value: 'mean', label: 'média' },
                                { value: 'median', label: 'mediana' },
                                { value: 'max', label: 'máximo' },
                                { value: 'min', label: 'mínimo' },
                                { value: 'count', label: 'contagem' },
                                { value: 'sum', label: 'soma' },
                            ]}
                        />
                    </Field>
                )}
            </Section>

            <Section title="Títulos e eixos">
                <Field label="Título do gráfico">
                    <TextInput value={spec.title} onChange={(title) => patchChart(cellId, { title })} placeholder="sem título" />
                </Field>
                <Field label="Subtítulo">
                    <TextInput value={spec.subtitle ?? ''} onChange={(subtitle) => patchChart(cellId, { subtitle })} placeholder="opcional" />
                </Field>
                {spec.type !== 'funnel' && spec.type !== 'correlation' && spec.type !== 'heatmap' && spec.type !== 'parallel' && spec.type !== 'profile' && spec.type !== 'radar' && spec.type !== 'ranking' && (
                    <>
                        <Field label="Nome do eixo X">
                            <TextInput value={spec.xLabel ?? ''} onChange={(xLabel) => patchChart(cellId, { xLabel })} placeholder="padrão: nome da coluna" />
                        </Field>
                        <Field label="Nome do eixo Y">
                            <TextInput value={spec.yLabel ?? ''} onChange={(yLabel) => patchChart(cellId, { yLabel })} placeholder="padrão: nome da coluna" />
                        </Field>
                        <div className="flex gap-4">
                            <Toggle checked={spec.xLog ?? false} onChange={(xLog) => patchChart(cellId, { xLog })} label="X log" />
                            <Toggle checked={spec.yLog ?? false} onChange={(yLog) => patchChart(cellId, { yLog })} label="Y log" />
                        </div>
                    </>
                )}
            </Section>

            <Section title="Aparência">
                {(spec.type === 'heatmap' || spec.type === 'correlation' || (spec.type === 'scatter' && spec.color)) && <RampPicker value={spec.ramp ?? 'ocean'} onChange={(ramp) => patchChart(cellId, { ramp })} />}
                {spec.type === 'heatmap' && (
                    <Field label="Centro da escala (diverge aqui)">
                        <TextInput
                            value={spec.rampCenter === null || spec.rampCenter === undefined ? '' : String(spec.rampCenter)}
                            onChange={(v) => patchChart(cellId, { rampCenter: v.trim() === '' ? null : Number(v) })}
                            placeholder="ex.: 1 para retenção"
                            mono
                        />
                    </Field>
                )}
                {spec.type !== 'heatmap' && spec.type !== 'correlation' && <PalettePicker value={spec.palette ?? 'okabe-ito'} onChange={(palette) => patchChart(cellId, { palette })} />}
                {(spec.type === 'scatter' || spec.type === 'violin' || spec.type === 'box' || spec.type === 'line' || spec.type === 'dumbbell') && (
                    <Slider label="Tamanho dos pontos" value={spec.markerSize ?? 9} min={3} max={22} step={0.5} defaultValue={9} onChange={(markerSize) => patchChart(cellId, { markerSize })} format={(v) => v.toFixed(1)} />
                )}
                {spec.type === 'scatter' && <Slider label="Opacidade" value={spec.opacity ?? 0.9} min={0.1} max={1} step={0.05} defaultValue={0.9} onChange={(opacity) => patchChart(cellId, { opacity })} format={(v) => `${Math.round(v * 100)}%`} />}
                {spec.type === 'line' && <Slider label="Espessura da linha" value={spec.lineWidth ?? 2} min={0.5} max={6} step={0.5} defaultValue={2} onChange={(lineWidth) => patchChart(cellId, { lineWidth })} format={(v) => v.toFixed(1)} />}
                {spec.type === 'histogram' && (
                    <Slider
                        label="Número de faixas"
                        value={spec.bins ?? 0}
                        min={0}
                        max={60}
                        step={1}
                        defaultValue={0}
                        onChange={(bins) => patchChart(cellId, { bins })}
                        format={(v) => (v === 0 ? 'automático' : v.toFixed(0))}
                    />
                )}
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                    <Toggle checked={spec.showLegend !== false} onChange={(showLegend) => patchChart(cellId, { showLegend })} label="Legenda" />
                    <Toggle checked={spec.showGrid !== false} onChange={(showGrid) => patchChart(cellId, { showGrid })} label="Grade" />
                    {(spec.type === 'bar' || spec.type === 'stacked' || spec.type === 'heatmap' || spec.type === 'correlation') && (
                        <Toggle checked={spec.showValues ?? false} onChange={(showValues) => patchChart(cellId, { showValues })} label="Valores" />
                    )}
                    {spec.type === 'ranking' && <Toggle checked={spec.showValues !== false} onChange={(showValues) => patchChart(cellId, { showValues })} label="Notas" />}
                    {spec.type === 'scatter' && <Toggle checked={spec.trend ?? false} onChange={(trend) => patchChart(cellId, { trend })} label="Tendência" />}
                    {(spec.type === 'scatter' || spec.type === 'correlation') && <Toggle checked={spec.showStats ?? false} onChange={(showStats) => patchChart(cellId, { showStats })} label="Correlação" />}
                    {(spec.type === 'violin' || spec.type === 'box') && (
                        <>
                            <Toggle checked={spec.showBox ?? true} onChange={(showBox) => patchChart(cellId, { showBox })} label="Quartis" />
                        </>
                    )}
                    {spec.type === 'line' && <Toggle checked={spec.showBand ?? false} onChange={(showBand) => patchChart(cellId, { showBand })} label="Banda de erro" />}
                    {spec.type === 'stacked' && <Toggle checked={spec.normalize ?? true} onChange={(normalize) => patchChart(cellId, { normalize })} label="Porcentagem" />}
                </div>
                {spec.type === 'scatter' && (
                    <Slider label="Rotular os maiores" value={spec.labelTop ?? 0} min={0} max={25} step={1} defaultValue={0} onChange={(labelTop) => patchChart(cellId, { labelTop })} format={(v) => (v === 0 ? 'nenhum' : `${v} designs`)} />
                )}
                {(spec.type === 'bar' || spec.type === 'dumbbell' || spec.type === 'heatmap') && (
                    <>
                        <Field label="Ordenar">
                            <Select
                                value={spec.sort ?? 'value-desc'}
                                onChange={(v) => patchChart(cellId, { sort: v as ChartSpec['sort'] })}
                                options={[
                                    { value: 'value-desc', label: 'maior valor primeiro' },
                                    { value: 'value-asc', label: 'menor valor primeiro' },
                                    { value: 'label', label: 'por nome' },
                                    { value: 'natural', label: 'ordem da tabela' },
                                ]}
                            />
                        </Field>
                        <Slider label="Mostrar no máximo" value={spec.limit ?? 0} min={0} max={60} step={1} defaultValue={0} onChange={(limit) => patchChart(cellId, { limit })} format={(v) => (v === 0 ? 'tudo' : `${v}`)} />
                    </>
                )}
                {spec.type === 'correlation' && (
                    <Field label="Coeficiente">
                        <Segmented<'pearson' | 'spearman'>
                            value={spec.method ?? 'pearson'}
                            onChange={(method) => patchChart(cellId, { method })}
                            options={[
                                { value: 'pearson', label: 'Pearson' },
                                { value: 'spearman', label: 'Spearman' },
                            ]}
                        />
                    </Field>
                )}
            </Section>

            {spec.type !== 'funnel' && spec.type !== 'parallel' && (
                <Section title="Referências" defaultOpen={false}>
                    <ReferenceEditor spec={spec} cellId={cellId} />
                </Section>
            )}
        </>
    );
}

// ---------------------------------------------------------------------------
// Structure and text menus
// ---------------------------------------------------------------------------

/**
 * The design a 3D cell shows and what can be done with it right there — explore its
 * contacts as in the structure workspace, reframe, or take it there — plus its row
 * of the table, so the numbers sit next to the structure they describe.
 */
function DesignMenus({ dataset, cellId, spec }: { dataset: Dataset; cellId: string; spec: StructureCellSpec }) {
    const rowId = useData((s) => cellRowId(s, cellId, spec));
    const pointer = useData((s) => s.cellPointer[cellId] ?? 'select');
    const row = rowById(rowId);
    const path = spec.source.kind === 'file' ? spec.source.path : (row?.structurePath ?? null);
    const numeric = dataset.columns.filter((c) => c.kind === 'number' && c.key !== dataset.idKey).slice(0, 12);
    const v = structureViewers.get(cellId);
    return (
        <Section title="Design">
            <div className="mono truncate text-[12px] text-text-0" title={path ?? undefined}>
                {row?.id ?? (path ? path.split('/').pop() : 'nenhum')}
            </div>
            <Field label="Clique na estrutura">
                <Segmented<'select' | 'explore'>
                    value={pointer}
                    onChange={(m) => setCellPointer(cellId, m)}
                    options={[
                        { value: 'select', label: 'Selecionar', title: 'Clique marca o resíduo' },
                        { value: 'explore', label: 'Explorar', title: 'Clique foca o resíduo e mostra a vizinhança de 5 Å com as interações' },
                    ]}
                />
            </Field>
            <div className="flex flex-wrap gap-1">
                <Button onClick={() => v && E.resetView(v)}>Enquadrar</Button>
                {pointer === 'explore' && <Button onClick={() => v && E.clearFocus(v)}>Limpar foco</Button>}
                <Button
                    disabled={!path}
                    title="Abre este design no modo Estrutura, com todas as ferramentas"
                    onClick={() => path && void loadPaths([path]).then(() => useApp.setState({ workspace: 'structure' }))}
                >
                    Abrir no modo Estrutura
                </Button>
                <Button disabled={!row} title="Painel novo com esta estrutura e o perfil das métricas contra os protocolos" onClick={() => row && openDesignPanel(row.id)}>
                    Painel do design
                </Button>
                {row && <ChosenToggle id={row.id} />}
            </div>
            {row && numeric.length > 0 && (
                <div className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-[11px]">
                    {numeric.map((c) => {
                        const x = row.values[c.key];
                        return (
                            <div key={c.key} className="contents">
                                <span className="truncate text-text-2" title={c.label}>
                                    {c.label}
                                </span>
                                <span className="tnum text-right text-text-0">{typeof x === 'number' ? (Math.abs(x) >= 100 ? x.toFixed(0) : x.toPrecision(3)) : '—'}</span>
                            </div>
                        );
                    })}
                </div>
            )}
        </Section>
    );
}

function StructureMenus({ dataset, cellId, spec }: { dataset: Dataset; cellId: string; spec: StructureCellSpec }) {
    const rows = dataset.rows.filter((r) => r.structurePath);
    return (
        <>
            <DesignMenus dataset={dataset} cellId={cellId} spec={spec} />
            <Section title="Estrutura">
                <Field label="Mostrar">
                    <Segmented<'selected' | 'row' | 'file'>
                        value={spec.source.kind}
                        onChange={(kind) =>
                            patchStructure(cellId, {
                                source:
                                    kind === 'selected'
                                        ? { kind: 'selected' }
                                        : kind === 'row'
                                          ? { kind: 'row', rowId: rows[0]?.id ?? '' }
                                          : { kind: 'file', path: dataset.loose[0]?.path ?? '' },
                            })
                        }
                        options={[
                            { value: 'selected', label: 'Seleção', title: 'Segue o design clicado nos gráficos' },
                            { value: 'row', label: 'Fixo' },
                            { value: 'file', label: 'Arquivo' },
                        ]}
                    />
                </Field>
                {spec.source.kind === 'row' && (
                    <Select
                        value={spec.source.rowId}
                        onChange={(rowId) => patchStructure(cellId, { source: { kind: 'row', rowId } })}
                        options={rows.map((r) => ({ value: r.id, label: r.id }))}
                    />
                )}
                {spec.source.kind === 'file' && (
                    <Select
                        value={spec.source.path}
                        onChange={(path) => patchStructure(cellId, { source: { kind: 'file', path } })}
                        options={dataset.loose.map((l) => ({ value: l.path, label: `${l.group}/${l.name}` }))}
                    />
                )}
                {dataset.loose.length > 0 && (
                    <Field label="Carregar junto (alvo, referência)">
                        <div className="flex flex-col gap-1">
                            {dataset.loose.map((l) => {
                                const on = spec.withFiles.includes(l.path);
                                return (
                                    <button
                                        key={l.path}
                                        type="button"
                                        onClick={() => patchStructure(cellId, { withFiles: on ? spec.withFiles.filter((p) => p !== l.path) : [...spec.withFiles, l.path] })}
                                        className={cx('flex h-6 items-center gap-1.5 rounded px-1.5 text-left text-[11px]', on ? 'bg-accent/15 text-accent' : 'text-text-2 hover:bg-bg-3 hover:text-text-0')}
                                    >
                                        <span className={cx('h-2.5 w-2.5 shrink-0 rounded-[3px] border', on ? 'border-accent bg-accent' : 'border-stroke-2')} />
                                        <span className="mono min-w-0 flex-1 truncate">{l.name}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </Field>
                )}
                <Field label="Título da célula">
                    <TextInput value={spec.title} onChange={(title) => patchStructure(cellId, { title })} placeholder="sem título" />
                </Field>
            </Section>
            <Section title="Visual 3D">
                <Field label="Estilo">
                    <Select
                        value={spec.look}
                        onChange={(look) => patchStructure(cellId, { look })}
                        options={(Object.keys(E.LOOK_PRESETS) as E.LookPreset[]).map((p) => ({ value: p, label: E.LOOK_PRESETS[p].label }))}
                    />
                </Field>
                <Field label="Vista">
                    <Select
                        value={spec.view}
                        onChange={(view) => patchStructure(cellId, { view: view as StructureCellSpec['view'] })}
                        options={[
                            { value: 'auto', label: 'Automática' },
                            { value: 'side', label: 'Lateral' },
                            { value: 'top', label: 'Topo' },
                            { value: 'threequarter', label: '¾' },
                            { value: 'groove', label: 'Sulco' },
                            { value: 'back', label: 'Verso' },
                        ]}
                    />
                </Field>
                <Field label="Cor">
                    <Select
                        value={spec.colorBy}
                        onChange={(colorBy) => patchStructure(cellId, { colorBy: colorBy as StructureCellSpec['colorBy'] })}
                        options={[
                            { value: 'role', label: 'Papel da cadeia' },
                            { value: 'chain', label: 'Cadeia' },
                            { value: 'plddt', label: 'pLDDT' },
                            { value: 'secondary-structure', label: 'Estrutura secundária' },
                            { value: 'uniform', label: 'Cor única' },
                        ]}
                    />
                </Field>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                    <Toggle checked={spec.surface} onChange={(surface) => patchStructure(cellId, { surface })} label="Superfície no alvo" />
                    <Toggle checked={spec.interface} onChange={(v) => patchStructure(cellId, { interface: v })} label="Interações" />
                    <Toggle checked={spec.spin} onChange={(spin) => patchStructure(cellId, { spin })} label="Girar" />
                </div>
            </Section>
        </>
    );
}

// ---------------------------------------------------------------------------
// Panel menus
// ---------------------------------------------------------------------------

function PanelMenus({ panel }: { panel: Panel }) {
    const panels = useData((s) => s.panels);
    return (
        <>
            <Section title="Painel">
                <div className="flex gap-1">
                    <Select className="min-w-0 flex-1" value={panel.id} onChange={selectPanel} options={panels.map((p) => ({ value: p.id, label: p.title }))} />
                    <IconButton icon="plus" size={26} title="Novo painel" onClick={addPanel} />
                    <IconButton icon="layers" size={26} title="Duplicar painel" onClick={duplicatePanel} />
                    <IconButton icon="trash" size={26} title="Remover painel" onClick={() => removePanel(panel.id)} />
                </div>
                <Field label="Título">
                    <TextInput value={panel.title} onChange={(title) => patchPanel({ title })} />
                </Field>
                <Field label="Subtítulo">
                    <TextInput value={panel.subtitle} onChange={(subtitle) => patchPanel({ subtitle })} placeholder="opcional" />
                </Field>
                <div className="grid grid-cols-2 gap-2">
                    <Slider label="Colunas" value={panel.cols} min={1} max={6} step={1} defaultValue={2} onChange={(cols) => patchPanel({ cols })} format={(v) => v.toFixed(0)} />
                    <Slider label="Linhas" value={panel.rows} min={1} max={8} step={1} defaultValue={2} onChange={(rows) => patchPanel({ rows })} format={(v) => v.toFixed(0)} />
                </div>
                <Slider label="Espaço entre células" value={panel.gap} min={0} max={32} step={1} defaultValue={12} onChange={(gap) => patchPanel({ gap })} format={(v) => `${v.toFixed(0)} px`} />
                <Toggle checked={panel.letters} onChange={(letters) => patchPanel({ letters })} label="Letras nas células (A, B, C)" />
                <Toggle checked={panel.scope === 'chosen'} onChange={(on) => patchPanel({ scope: on ? 'chosen' : undefined })} label="Só os designs escolhidos (★)" />
            </Section>
            <Section title="Fontes">
                {(
                    [
                        ['title', 'Títulos', 8, 24],
                        ['axis', 'Nomes dos eixos', 7, 20],
                        ['tick', 'Valores dos eixos', 6, 18],
                        ['legend', 'Legenda', 6, 18],
                    ] as const
                ).map(([key, label, min, max]) => (
                    <Slider
                        key={key}
                        label={label}
                        value={panel.fonts?.[key] ?? DEFAULT_FONTS[key]}
                        min={min}
                        max={max}
                        step={0.5}
                        defaultValue={DEFAULT_FONTS[key]}
                        onChange={(v) => patchPanel({ fonts: { ...panel.fonts, [key]: v } })}
                        format={(v) => `${v.toFixed(1)} px`}
                    />
                ))}
            </Section>
            <Section title="Tema">
                <Segmented<ThemeId>
                    value={panel.theme}
                    onChange={(theme) => patchPanel({ theme })}
                    options={(Object.keys(THEMES) as ThemeId[]).map((id) => ({ value: id, label: THEMES[id].label }))}
                />
                <Field label="Fundo ao exportar">
                    <Segmented<Panel['background']>
                        value={panel.background}
                        onChange={(background) => patchPanel({ background })}
                        options={[
                            { value: 'theme', label: 'Do tema' },
                            { value: 'white', label: 'Branco' },
                            { value: 'transparent', label: 'Transparente' },
                        ]}
                    />
                </Field>
            </Section>
        </>
    );
}

function ExportSection({ panel }: { panel: Panel }) {
    const [dpi, setDpi] = useState(300);
    const [includeTitle, setIncludeTitle] = useState(true);
    const [transparent, setTransparent] = useState(panel.background === 'transparent');
    const cell = useActiveCell();
    const busy = useData((s) => s.exporting);
    return (
        <Section title="Exportar">
            <div className="grid grid-cols-2 gap-2">
                <Field label="Largura">
                    <Segmented<string>
                        value={String(panel.widthMm)}
                        onChange={(v) => patchPanel({ widthMm: Number(v) })}
                        options={[
                            { value: '85', label: '85 mm' },
                            { value: '120', label: '120' },
                            { value: '180', label: '180' },
                        ]}
                    />
                </Field>
                <Field label="Resolução">
                    <Segmented<string>
                        value={String(dpi)}
                        onChange={(v) => setDpi(Number(v))}
                        options={[
                            { value: '150', label: '150' },
                            { value: '300', label: '300 dpi' },
                            { value: '600', label: '600' },
                        ]}
                    />
                </Field>
            </div>
            <Toggle checked={transparent} onChange={setTransparent} label="Fundo transparente" />
            <Toggle checked={includeTitle} onChange={setIncludeTitle} label="Incluir título do painel" />
            <Button
                variant="primary"
                icon="camera"
                loading={busy}
                onClick={() => void exportPanelImage({ widthMm: panel.widthMm, dpi, includeTitle, background: transparent ? 'transparent' : panel.background === 'transparent' ? 'theme' : panel.background })}
            >
                Salvar painel (PNG)
            </Button>
            {cell?.content.kind === 'chart' && (
                <Button icon="chart" onClick={() => void exportCellImage(cell.id, { widthMm: Math.round(panel.widthMm / Math.max(1, panel.cols)) * 2, dpi, transparent })}>
                    Salvar só este gráfico
                </Button>
            )}
            <Button icon="download" onClick={() => void exportTableCsv()}>
                Exportar dados filtrados (CSV)
            </Button>
            <p className="text-[10.5px] leading-snug text-text-2">
                Cada gráfico é redesenhado no tamanho final (texto e linhas nítidos), e as células 3D passam pelo render com supersampling.
            </p>
        </Section>
    );
}

// ---------------------------------------------------------------------------
// Inspector
// ---------------------------------------------------------------------------

export function DataInspector() {
    const dataset = useData((s) => s.dataset);
    const panel = useActivePanel();
    const cell = useActiveCell();
    const [tab, setTab] = useState<'cell' | 'panel'>('cell');

    if (!dataset || !panel) {
        return (
            <aside className="flex w-[330px] shrink-0 items-center justify-center border-l border-stroke bg-bg-1 px-6 text-center">
                <p className="text-[12px] text-text-2">Abra uma pasta de análise para montar os painéis.</p>
            </aside>
        );
    }

    return (
        <aside className="flex w-[330px] shrink-0 flex-col border-l border-stroke bg-bg-1">
            <div className="flex h-9 shrink-0 items-center gap-1 border-b border-stroke px-2">
                <Segmented<'cell' | 'panel'>
                    className="flex-1"
                    value={tab}
                    onChange={setTab}
                    options={[
                        { value: 'cell', label: cell ? (cell.content.kind === 'chart' ? 'Gráfico' : cell.content.kind === 'structure' ? 'Estrutura 3D' : 'Texto') : 'Célula' },
                        { value: 'panel', label: 'Painel' },
                    ]}
                />
                {cell && <IconButton icon="trash" size={24} title="Remover célula" onClick={() => removeCell(cell.id)} />}
                <IconButton icon="panelRight" size={24} title="Ocultar este painel (\\ oculta todos)" onClick={() => setPanels({ right: false })} />
            </div>
            <div className="scroll-themed min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
                <div key={`${tab}-${cell?.id ?? 'none'}`} className="panel-enter stagger">
                    {tab === 'cell' ? (
                        cell ? (
                            <>
                                {cell.content.kind === 'chart' && <ChartMenus dataset={dataset} cellId={cell.id} spec={cell.content.chart} />}
                                {cell.content.kind === 'structure' && <StructureMenus dataset={dataset} cellId={cell.id} spec={cell.content.structure} />}
                                {cell.content.kind === 'text' && (
                                    <Section title="Texto">
                                        <textarea
                                            value={cell.content.text.text}
                                            onChange={(e) => patchText(cell.id, { text: e.target.value })}
                                            onKeyDown={(e) => e.stopPropagation()}
                                            rows={6}
                                            className="scroll-themed w-full resize-y rounded-md border border-stroke-2 bg-bg-1 p-2 text-[12px] text-text-0 outline-none focus:border-accent"
                                        />
                                        <Slider label="Tamanho" value={cell.content.text.size} min={9} max={28} step={1} defaultValue={12} onChange={(size) => patchText(cell.id, { size })} format={(v) => `${v.toFixed(0)} px`} />
                                        <Segmented<'left' | 'center'>
                                            value={cell.content.text.align}
                                            onChange={(align) => patchText(cell.id, { align })}
                                            options={[
                                                { value: 'left', label: 'Esquerda' },
                                                { value: 'center', label: 'Centro' },
                                            ]}
                                        />
                                        <Toggle checked={cell.content.text.caption} onChange={(caption) => patchText(cell.id, { caption })} label="Estilo de legenda" />
                                    </Section>
                                )}
                            </>
                        ) : (
                            <p className="px-4 py-8 text-center text-[12px] leading-relaxed text-text-2">
                                Clique numa célula do painel para editá-la, ou use <span className="text-text-1">Adicionar</span> para criar uma.
                            </p>
                        )
                    ) : (
                        <>
                            <PanelMenus panel={panel} />
                            <ExportSection panel={panel} />
                        </>
                    )}
                </div>
            </div>
        </aside>
    );
}
