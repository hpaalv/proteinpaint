/**
 * The 3D scene as a saved session: Mol*'s state tree with the data (the structure text
 * itself, so a session reopens even if the files moved), the per-structure bookkeeping
 * the engine keeps beside the tree, the measurements, the camera and the look.
 *
 * Unlike the undo snapshots (history.ts) this one is written to disk: selectors become
 * refs and are rebuilt on load, against the refs the restored tree keeps.
 */

import { StateObjectSelector } from 'molstar/lib/mol-state';
import type { PluginState } from 'molstar/lib/mol-plugin/state';
import type { Camera } from 'molstar/lib/mol-canvas3d/camera';
import type { ChainPaletteId } from '@/data/palettes';
import { setClip } from './camera';
import { applyLook, getLook } from './look';
import type { Look, MeasurementInfo, StructureId } from './types';
import { ok, err, errorMessage, type Result } from './types';
import type { HydrogenDisplay, StructureEntry, Viewer } from './viewer';

const SESSION_PARAMS = {
    data: true,
    behavior: false,
    structureSelection: true,
    componentManager: true,
    animation: false,
    startAnimation: false,
    canvas3d: false,
    canvas3dContext: false,
    interactivity: false,
    camera: false,
    image: false,
    durationInMs: 0,
} as const;

type SavedEntry = Omit<StructureEntry, 'trajectory' | 'model' | 'structure' | 'datasets'> & {
    refs: { trajectory: string; model: string; structure: string };
    datasets: [string, unknown][];
};

export interface SavedScene {
    state: PluginState.Snapshot;
    entries: { id: string; entry: SavedEntry }[];
    measurements: MeasurementInfo[];
    camera: Camera.Snapshot | null;
    look: Look;
    hydrogens: HydrogenDisplay;
    chainPalette?: ChainPaletteId;
    clip?: number;
}

export function exportScene(viewer: Viewer): Result<SavedScene> {
    try {
        return ok({
            state: viewer.plugin.state.getSnapshot(SESSION_PARAMS as unknown as PluginState.SnapshotParams),
            entries: [...viewer.entries.entries()].map(([id, e]) => ({
                id,
                entry: {
                    info: e.info,
                    color: e.color,
                    chainColors: e.chainColors,
                    paint: e.paint,
                    refs: { trajectory: e.trajectory.ref, model: e.model.ref, structure: e.structure.ref },
                    datasets: [...e.datasets.entries()],
                },
            })),
            measurements: viewer.measurements,
            camera: viewer.canvas3d?.camera.getSnapshot() ?? null,
            look: getLook(viewer),
            hydrogens: viewer.hydrogens,
            chainPalette: viewer.chainPalette,
            clip: viewer.clip,
        });
    } catch (e) {
        return err(`Não foi possível salvar a cena: ${errorMessage(e)}`);
    }
}

export async function importScene(viewer: Viewer, scene: SavedScene): Promise<Result<StructureId[]>> {
    try {
        const plugin = viewer.plugin;
        await plugin.state.setSnapshot(scene.state);
        viewer.entries.clear();
        for (const { id, entry } of scene.entries) {
            const { refs, datasets, ...rest } = entry;
            viewer.entries.set(id as StructureId, {
                ...rest,
                trajectory: new StateObjectSelector(refs.trajectory, plugin.state.data),
                model: new StateObjectSelector(refs.model, plugin.state.data),
                structure: new StateObjectSelector(refs.structure, plugin.state.data),
                datasets: new Map(datasets as [string, never][]),
            } as StructureEntry);
        }
        viewer.measurements = scene.measurements ?? [];
        viewer.hydrogens = scene.hydrogens ?? viewer.hydrogens;
        // The palette only names the colours; the colours themselves are in the restored tree.
        if (scene.chainPalette) viewer.chainPalette = scene.chainPalette;
        viewer.notify();
        await applyLook(viewer, scene.look, 0);
        if (scene.camera) {
            // Mol* frames a scene whose geometry just arrived, some frames after the tree
            // is restored, and that reset would win over a camera set once. Set it, wait
            // for the geometry to settle, and set it again.
            const set = () => plugin.managers.camera.setSnapshot(scene.camera!, 0);
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            set();
            await new Promise((r) => setTimeout(r, 600));
            set();
        }
        if (typeof scene.clip === 'number') setClip(viewer, scene.clip);
        return ok(scene.entries.map((e) => e.id as StructureId));
    } catch (e) {
        return err(`Não foi possível restaurar a cena: ${errorMessage(e)}`);
    }
}
