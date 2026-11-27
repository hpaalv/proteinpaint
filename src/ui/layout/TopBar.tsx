import { useState } from 'react';
import * as E from '@/engine';
import { run, setPanels, setSequenceMode, toast, toggleAllPanels, useApp, viewer, type PointerTool, type SequenceMode, type Workspace } from '@/store/app';
import { fetchId, openFiles, openFolder, setTool } from '@/store/actions';
import { currentDesign, groupView, openChosenPanel, openDatasetFolder, openDesignPanel, openRankingPanel, setGroupView, toggleChosen, useData } from '@/store/data';
import { column } from '@/dataset/types';
import { seriesColor } from '@/panels/theme';
import { DEFAULT_CHART } from '@/panels/types';
import { dataRedo, dataUndo, useDataHistory } from '@/store/dataHistory';
import { redo, undo, useHistory } from '@/store/history';
import { openSession, saveSession } from '@/store/session';
import { useFilteredRows } from '@/ui/data/hooks';
import { Icon } from '../components/Icon';
import { Button, IconButton, Segmented, TextInput, cx } from '../components/Primitives';

const TOOLS: readonly { value: PointerTool; label: React.ReactNode; title: string }[] = [
    { value: 'select', label: <><Icon name="cursor" size={13} /> Selecionar</>, title: 'Clique alterna o resíduo; Shift+clique estende pela cadeia (S)' },
    { value: 'explore', label: <><Icon name="compass" size={13} /> Explorar</>, title: 'Clique foca o resíduo e mostra a vizinhança de 5 Å com interações (E)' },
    { value: 'measure', label: <><Icon name="ruler" size={13} /> Medir</>, title: 'Clique nos átomos para medir distância/ângulo/diedro (M)' },
];

/** Dataset summary and quick actions, shown while the data workspace is open. */
function DataTopBarExtras() {
    const dataset = useData((s) => s.dataset);
    const selection = useData((s) => s.selection);
    const rows = useFilteredRows();
    const canUndo = useDataHistory((s) => s.past.length > 0);
    const canRedo = useDataHistory((s) => s.future.length > 0);
    return (
        <div className="flex min-w-0 flex-1 items-center gap-2">
            <Button icon="open" onClick={() => void openDatasetFolder()} title="Abrir pasta com estruturas + metadados">
                Pasta de análise
            </Button>
            <IconButton icon="undo" title="Desfazer (Ctrl+Z)" disabled={!canUndo} onClick={dataUndo} />
            <IconButton icon="redo" title="Refazer (Ctrl+Y)" disabled={!canRedo} onClick={dataRedo} />
            {dataset && (
                <span className="fade-in flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap text-[11.5px] text-text-2">
                    <span className="mono truncate text-text-1" title={dataset.folder}>
                        {dataset.name}
                    </span>
                    <span className="tnum">· {rows.length} designs</span>
                    {selection.size > 0 && <span className="tnum text-accent">· {selection.size} selecionados</span>}
                </span>
            )}
            {selection.size === 1 && (
                <Button icon="layers" onClick={() => openDesignPanel([...selection][0]!)} title="Painel do design: a estrutura dele e o perfil das métricas contra os protocolos">
                    Design
                </Button>
            )}
            {dataset && (
                <Button icon="chart" onClick={openRankingPanel} title="Ranquear os designs que passam nos filtros por uma nota ponderada das colunas que você escolher">
                    Ranquear
                </Button>
            )}
            <ChosenControls />
            <GroupSwitch />
        </div>
    );
}

/** Star for the design at hand, and the way to the chosen ones' panel. */
function ChosenControls() {
    const design = useData((s) => currentDesign(s));
    const chosen = useData((s) => s.chosen);
    const isChosen = design !== null && chosen.includes(design);
    return (
        <>
            {design && (
                <button
                    type="button"
                    onClick={() => toggleChosen(design)}
                    title={isChosen ? 'Tirar dos escolhidos' : `Marcar ${design} como escolhido`}
                    className={cx(
                        'press flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2 text-[12px] transition-colors',
                        isChosen ? 'border-warn/60 bg-warn/12 text-warn' : 'border-stroke-2 text-text-1 hover:text-text-0',
                    )}
                >
                    <Icon name="star" size={13} className={isChosen ? 'fill-warn' : ''} />
                    {isChosen ? 'Escolhido' : 'Escolher'}
                </button>
            )}
            {chosen.length > 0 && (
                <Button onClick={openChosenPanel} title="Painel dos escolhidos: só os designs marcados com a estrela">
                    <span className="tnum text-warn">★ {chosen.length}</span> escolhidos
                </Button>
            )}
        </>
    );
}

const ALL = '\u0000all';

/** One protocol at a time, or all: shown when the folder holds several protocols. */
function GroupSwitch() {
    const dataset = useData((s) => s.dataset);
    const current = useData((s) => groupView(s));
    const categories = dataset ? column(dataset, dataset.groupKey)?.categories : undefined;
    if (!dataset?.groupKey || !categories || categories.length < 2) return null;
    return (
        <Segmented<string>
            className="ml-auto shrink-0"
            value={current ?? ALL}
            onChange={(v) => setGroupView(v === ALL ? null : v)}
            options={[
                { value: ALL, label: 'Todos', title: 'Todos os protocolos juntos' },
                ...categories.map((c, i) => ({
                    value: c,
                    title: `Só ${c}: gráficos, tabela, filtros e 3D`,
                    label: (
                        <>
                            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: seriesColor(DEFAULT_CHART.palette, i) }} />
                            {c}
                        </>
                    ),
                })),
            ]}
        />
    );
}

/** ChimeraX-style spec box: Enter replaces the selection, Shift+Enter adds, Alt+Enter removes. */
function SpecBox() {
    const [text, setText] = useState('');
    const [error, setError] = useState<string | null>(null);
    const submit = async (modifier: E.SelectModifier) => {
        const v = viewer();
        if (!v || !text.trim()) return;
        const r = await E.selectBySpec(v, text, modifier);
        if (!r.ok) setError(r.error);
        else {
            setError(null);
            toast(`${r.value} átomos`, 'ok', 1500);
        }
    };
    return (
        <div className="relative flex min-w-0 flex-1 items-center">
            <Icon name="select" size={13} className="pointer-events-none absolute left-2 text-text-2" />
            <input
                value={text}
                spellCheck={false}
                placeholder="/B:30-45   :TYR,PHE   /A & sel :<5   #2/C@CA"
                onChange={(e) => {
                    setText(e.target.value);
                    setError(null);
                }}
                onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') void submit(e.shiftKey ? 'add' : e.altKey ? 'remove' : 'set');
                    if (e.key === 'Escape') (e.target as HTMLInputElement).blur();
                }}
                title="Seleção estilo ChimeraX. Enter: substituir · Shift+Enter: adicionar · Alt+Enter: remover"
                className={cx(
                    'mono h-7 w-full min-w-0 rounded-md border bg-bg-1 pr-2 pl-7 text-[12px] text-text-0 outline-none placeholder:text-text-2',
                    error ? 'border-err' : 'border-stroke-2 focus:border-accent',
                )}
            />
            {error && <div className="glass fade-in absolute top-8 left-0 z-30 rounded-md px-2 py-1 text-[11px] text-err">{error}</div>}
        </div>
    );
}

const SEQUENCE_MODE_LABEL: Record<SequenceMode, string> = {
    fixed: 'fixa embaixo da cena',
    auto: 'recolhida — aparece ao levar o mouse à borda de baixo',
    off: 'desligada',
};
const SEQUENCE_NEXT: Record<SequenceMode, SequenceMode> = { fixed: 'auto', auto: 'off', off: 'fixed' };

export function TopBar() {
    const workspace = useApp((s) => s.workspace);
    const past = useHistory((s) => s.past);
    const future = useHistory((s) => s.future);
    const tool = useApp((s) => s.tool);
    const sequenceMode = useApp((s) => s.sequenceMode);
    const [id, setId] = useState('');

    return (
        <header className="flex h-11 shrink-0 items-center gap-2 border-b border-stroke bg-bg-1 px-2">
            <div className="flex items-center gap-1.5 pr-2 pl-1">
                <div className="brand-glow h-4 w-4 rounded-[5px] shadow-[0_0_12px_-2px_color-mix(in_srgb,var(--accent)_70%,transparent)]" />
                <span className="text-[13px] font-semibold tracking-tight">ProteinPaint</span>
            </div>
            <Segmented<Workspace>
                className="w-[182px] shrink-0"
                value={workspace}
                onChange={(w) => useApp.setState({ workspace: w })}
                options={[
                    { value: 'structure', label: <><Icon name="target" size={12} /> Estrutura</>, title: 'Visualização e cálculos (Alt+1…9)' },
                    { value: 'data', label: <><Icon name="chart" size={12} /> Dados</>, title: 'Tabela de designs, gráficos e painéis' },
                ]}
            />
            <div className="mx-1 h-5 w-px bg-stroke" />
            <Button icon="file" onClick={() => void openFiles()} title="Abrir arquivos (Ctrl+O)">
                Abrir
            </Button>
            <Button icon="open" onClick={() => void openFolder()} title="Abrir pasta de designs na biblioteca (Ctrl+Shift+O)">
                Pasta
            </Button>
            <IconButton icon="download" title="Salvar sessão (Ctrl+S): cena 3D, modo Dados, painéis, filtros, escolhidos — tudo como está" onClick={() => void saveSession()} />
            <IconButton icon="upload" title="Abrir sessão salva (.ppsession)" onClick={() => void openSession()} />
            {workspace === 'structure' ? (
                <>
                    <TextInput
                        value={id}
                        onChange={setId}
                        onSubmit={(v) => {
                            void fetchId(v);
                            setId('');
                        }}
                        placeholder="PDB / UniProt"
                        className="mono w-28"
                    />
                    <div className="mx-1 h-5 w-px bg-stroke" />
                    <Segmented value={tool} options={TOOLS} onChange={setTool} className="w-[312px] shrink-0" />
                    <div className="mx-1 h-5 w-px bg-stroke" />
                    <SpecBox />
                    <div className="mx-1 h-5 w-px bg-stroke" />
                    <IconButton icon="undo" title="Desfazer (Ctrl+Z)" disabled={past.length === 0} onClick={() => void undo()} />
                    <IconButton icon="redo" title="Refazer (Ctrl+Y)" disabled={future.length === 0} onClick={() => void redo()} />
                    <div className="mx-1 h-5 w-px bg-stroke" />
                    <IconButton icon="focus" title="Focar na seleção (F)" onClick={() => { const v = viewer(); if (v) void run(E.focusSelection(v)); }} />
                    <IconButton icon="reset" title="Resetar vista (R)" onClick={() => { const v = viewer(); if (v) E.resetView(v); }} />
                    <IconButton
                        icon="seq"
                        title={`Trilha de sequência: ${SEQUENCE_MODE_LABEL[sequenceMode]} (clique para alternar: fixa → recolhida → desligada)`}
                        active={sequenceMode !== 'off'}
                        onClick={() => {
                            const next = SEQUENCE_NEXT[sequenceMode];
                            setSequenceMode(next);
                            toast(`Trilha de sequência: ${SEQUENCE_MODE_LABEL[next]}`, 'info', 1800);
                        }}
                    />
                    <IconButton icon="camera" title="Figura: vistas, exportar imagem e animação (Alt+8)" onClick={() => useApp.setState({ tab: 'figure' })} />
                </>
            ) : (
                <DataTopBarExtras />
            )}
            <PanelToggles />
        </header>
    );
}

/** Show/hide the side panels; all three off leaves only the scene (or the figure). */
function PanelToggles() {
    const panels = useApp((s) => s.panels);
    const workspace = useApp((s) => s.workspace);
    const bottom = workspace === 'data' ? 'tabela de designs' : 'sequência e resultados';
    return (
        <div className="ml-auto flex shrink-0 items-center gap-0.5 pl-1">
            <div className="mx-1 h-5 w-px bg-stroke" />
            <IconButton icon="panelLeft" title={`${panels.left ? 'Ocultar' : 'Mostrar'} o painel da esquerda`} active={panels.left} onClick={() => setPanels({ left: !panels.left })} />
            <IconButton icon="panelBottom" title={`${panels.bottom ? 'Ocultar' : 'Mostrar'} o painel de baixo (${bottom})`} active={panels.bottom} onClick={() => setPanels({ bottom: !panels.bottom })} />
            <IconButton icon="panelRight" title={`${panels.right ? 'Ocultar' : 'Mostrar'} o painel da direita`} active={panels.right} onClick={() => setPanels({ right: !panels.right })} />
            <IconButton icon="maximize" title="Só a visualização: oculta/mostra todos os painéis (\\)" active={!panels.left && !panels.right && !panels.bottom} onClick={toggleAllPanels} />
        </div>
    );
}
