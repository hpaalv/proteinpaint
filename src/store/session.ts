/**
 * Sessions: everything on screen saved to one .ppsession file and put back exactly.
 *
 * Whole stores are saved, minus a short list of what is transient (busy flags, toasts,
 * hover) or derived from something else that is saved — a field added to a store later
 * is saved without anyone remembering to list it here.
 *
 * - Structure mode: the 3D scene (engine/session.ts — molecules with their data, styles,
 *   colours, paint, selection, measurements, camera, look) and the whole app store:
 *   inspector tab, pointer tool, clipping, hydrogens, interaction kinds, library, reports.
 * - Calculations: the results in the dock and the protocol runs (not live jobs).
 * - Data mode: the folder (re-read from disk), then the whole data store: panels, filters,
 *   selection, chosen designs, the design in each 3D cell, filter blocks, table state.
 * - Saved styles, merged into the ones this machine already has.
 *
 * JSON, with Sets, Maps and typed arrays tagged so they come back as themselves. The
 * undo history is not saved: it holds live Mol* state, and a reopened session starts a
 * fresh history from where it was saved.
 */

import * as E from '@/engine';
import { platform } from '@/platform/bridge';
import { useCompute, type ComputeState } from '@/compute/store';
import { useProtocol } from '@/compute/protocol';
import { run, setSequenceMode, toast, useApp, viewer, type AppState } from './app';
import { setTool, syncSelection, syncStructures } from './actions';
import { openDatasetPath, useData, type DataState } from './data';
import { useDataHistory } from './dataHistory';
import { resetHistory } from './history';
import { useStyles, type SavedStyle } from './styles';

const FORMAT = 'proteinpaint-session';
const VERSION = 1;

/** App fields that are transient, or rebuilt from the scene. */
const APP_SKIP = new Set<keyof AppState>(['ready', 'initError', 'gpu', 'structures', 'measurements', 'selection', 'selectedResidues', 'hover', 'measureProgress', 'busy', 'movieProgress', 'toasts', 'lookRev']);
/** Data fields that are transient, or come from reading the folder again. */
const DATA_SKIP = new Set<keyof DataState>(['dataset', 'scan', 'otherTables', 'loading', 'error', 'hovered', 'exporting']);
const COMPUTE_KEYS = ['results', 'activeResult', 'dockOpen', 'dockHeight'] as const satisfies readonly (keyof ComputeState)[];

interface SessionFile {
    format: typeof FORMAT;
    version: number;
    saved: string;
    app: Partial<AppState>;
    scene: E.SavedScene | null;
    data: { folder: string; tablePath: string | null; state: Partial<DataState> } | null;
    compute: Partial<ComputeState>;
    protocol: { runs: Record<string, unknown> };
    styles: SavedStyle[];
}

function replacer(_key: string, value: unknown): unknown {
    if (value instanceof Set) return { __set: [...value] };
    if (value instanceof Map) return { __map: [...value.entries()] };
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) return { __typed: value.constructor.name, values: Array.from(value as unknown as ArrayLike<number>) };
    return value;
}

const TYPED: Record<string, new (values: number[]) => unknown> = {
    Int8Array,
    Uint8Array,
    Uint8ClampedArray,
    Int16Array,
    Uint16Array,
    Int32Array,
    Uint32Array,
    Float32Array,
    Float64Array,
};

function reviver(_key: string, value: unknown): unknown {
    if (value && typeof value === 'object') {
        const v = value as Record<string, unknown>;
        if (Array.isArray(v.__set)) return new Set(v.__set);
        if (Array.isArray(v.__map)) return new Map(v.__map as [unknown, unknown][]);
        if (typeof v.__typed === 'string' && Array.isArray(v.values)) {
            const Ctor = TYPED[v.__typed];
            return Ctor ? new Ctor(v.values as number[]) : v.values;
        }
    }
    return value;
}

/** A store's state without the skipped keys and without functions. */
function pick<T extends object>(state: T, skip: Set<keyof T>): Partial<T> {
    return Object.fromEntries(Object.entries(state).filter(([k, v]) => !skip.has(k as keyof T) && typeof v !== 'function')) as Partial<T>;
}

const stamp = () => new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', 'h');

/** The session as text, and the name to suggest for it. */
export async function sessionJson(): Promise<{ text: string; name: string }> {
    const app = useApp.getState();
    const v = viewer();
    const scene = v && v.entries.size > 0 ? await run(Promise.resolve(E.exportScene(v))) : null;
    const d = useData.getState();
    const compute = useCompute.getState();
    const file: SessionFile = {
        format: FORMAT,
        version: VERSION,
        saved: new Date().toISOString(),
        app: pick(app, APP_SKIP),
        scene: scene ?? null,
        data: d.dataset
            ? {
                  folder: d.dataset.folder,
                  // A merged folder of groups reopens as the folder; a single table by its path.
                  tablePath: d.dataset.tablePath === d.dataset.folder.replace(/\/$/, '') ? null : d.dataset.tablePath,
                  state: pick(d, DATA_SKIP),
              }
            : null,
        compute: Object.fromEntries(COMPUTE_KEYS.map((k) => [k, compute[k]])),
        // Finished runs only: a run in progress belongs to a job that will not exist on reopening.
        protocol: { runs: Object.fromEntries(Object.entries(useProtocol.getState().runs).filter(([, r]) => r.stage === 'done' || r.stage === 'cached' || r.stage === 'error')) },
        styles: useStyles.getState().styles,
    };
    const name = `${d.dataset?.name ?? app.structures[0]?.alias ?? app.structures[0]?.name ?? 'sessao'}_${stamp()}.ppsession`.replace(/[^A-Za-z0-9._-]+/g, '_');
    return { text: JSON.stringify(file, replacer), name };
}

export async function saveSession(): Promise<void> {
    const { text, name } = await sessionJson();
    const saved = await platform.saveText(text, name, [{ name: 'Sessão do ProteinPaint', extensions: ['ppsession'] }]);
    if (saved.ok) toast(`Sessão salva${saved.path ? ` em ${saved.path}` : ''}.`, 'ok', 5000);
}

export async function openSession(): Promise<void> {
    let picked: { path: string; text: string } | null;
    try {
        picked = await platform.openSession();
    } catch (e) {
        return toast(e instanceof Error ? e.message : String(e), 'error');
    }
    if (picked) await restoreSessionJson(picked.text);
}

export async function restoreSessionJson(text: string): Promise<void> {
    let file: SessionFile;
    try {
        file = JSON.parse(text, reviver) as SessionFile;
    } catch {
        return toast('Este arquivo não é uma sessão do ProteinPaint.', 'error');
    }
    if (file.format !== FORMAT) return toast('Este arquivo não é uma sessão do ProteinPaint.', 'error');
    if (file.version > VERSION) return toast('Sessão salva por uma versão mais nova do ProteinPaint.', 'error');
    await restore(file);
}

async function restore(file: SessionFile): Promise<void> {
    useApp.setState({ busy: 'Abrindo sessão…' });
    try {
        // Data first: the folder is re-read, then the saved state replaces the starter panel.
        if (file.data) {
            await openDatasetPath(file.data.folder, file.data.tablePath ?? undefined);
            if (useData.getState().dataset) {
                useData.setState(file.data.state);
                // Undo starts from the restored state, not from the starter panel.
                useDataHistory.setState({ past: [], future: [] });
            } else toast(`A pasta ${file.data.folder} não pôde ser aberta; o resto da sessão foi restaurado.`, 'error');
        }

        const v = viewer();
        if (v) {
            if (file.scene) {
                const ids = await run(E.importScene(v, file.scene));
                if (ids) {
                    syncStructures();
                    syncSelection();
                }
            } else {
                // The session had no structures: the scene is emptied to match.
                for (const id of [...v.entries.keys()]) await run(E.removeStructure(v, id));
                syncStructures();
            }
            resetHistory();
        }

        const { sequenceMode, tool, clip, ...app } = file.app;
        // The look itself came back with the scene; this restores the preset's name in the studio.
        useApp.setState((s) => ({ ...app, lookRev: s.lookRev + 1 }));
        // These act on the viewer too, not only on the store.
        if (sequenceMode) setSequenceMode(sequenceMode);
        if (tool) setTool(tool);
        if (v && typeof clip === 'number') {
            E.setClip(v, clip);
            useApp.setState({ clip });
        }

        useCompute.setState(file.compute ?? {});
        useProtocol.setState({ runs: (file.protocol?.runs ?? {}) as never });
        // Saved styles are merged: the session adds its styles without dropping this machine's.
        const mine = useStyles.getState().styles;
        const extra = (file.styles ?? []).filter((s) => !mine.some((m) => m.name === s.name));
        if (extra.length) useStyles.setState({ styles: [...mine, ...extra] });

        toast(`Sessão de ${new Date(file.saved).toLocaleString('pt-BR')} restaurada.`, 'ok', 4000);
    } finally {
        useApp.setState({ busy: null });
    }
}
