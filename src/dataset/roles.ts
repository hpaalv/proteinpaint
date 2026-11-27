/**
 * Chain roles taken from the table instead of guessed from the structure.
 *
 * The engine's fallback heuristic (`assignRoles` in `src/engine/describe.ts`) calls the
 * shortest polymer chain the binder, which is wrong whenever a designed binder is longer
 * than its target: in the IRAK4 package the binders are 62–120 residues against a target
 * of 107, so the roles come out swapped for most designs — and they feed the interface
 * analysis, the role colouring and the surface of the target.
 *
 * When the table states the two lengths, that is evidence, not a guess, so it wins.
 */

import type { Dataset, DatasetRow } from './types';
import { numberOf } from './types';

const BINDER_KEYS = /^(n_binder|binder_len(gth)?|len_binder|binder_size|binder_n(res)?)$/i;
const TARGET_KEYS = /^(n_target|n_alvo|target_len(gth)?|len_target|target_size|target_n(res)?)$/i;

/** The binder and target lengths this row states, when the table carries both. */
export function statedLengths(dataset: Dataset, row: DatasetRow): { binder: number; target: number } | null {
    const keyFor = (p: RegExp) => dataset.columns.find((c) => c.kind === 'number' && p.test(c.key))?.key;
    const binderKey = keyFor(BINDER_KEYS);
    const targetKey = keyFor(TARGET_KEYS);
    if (!binderKey || !targetKey) return null;
    const binder = numberOf(row, binderKey);
    const target = numberOf(row, targetKey);
    if (binder === null || target === null || binder <= 0 || target <= 0) return null;
    return { binder, target };
}

/** The part of the engine's `ChainInfo` this needs, so a `ChainInfo[]` can be passed as is. */
export interface ChainLength {
    authAsymId: string;
    isPolymer: boolean;
    residueCount: number;
}

/**
 * Which chain is the binder and which the target, by matching each stated length against
 * the polymer chains. Returns null unless exactly one chain matches each length and they
 * are different chains: a residue count that disagrees with the table (missing residues,
 * a trimmed target) is a reason to leave the heuristic alone, not to overrule it blindly.
 * With both lengths equal nothing can be told apart, so that is null too.
 */
export function rolesFromLengths(chains: ChainLength[], stated: { binder: number; target: number }): { binder: string; target: string } | null {
    if (stated.binder === stated.target) return null;
    const polymers = chains.filter((c) => c.isPolymer);
    const matching = (n: number) => polymers.filter((c) => c.residueCount === n);
    const binders = matching(stated.binder);
    const targets = matching(stated.target);
    if (binders.length !== 1 || targets.length !== 1) return null;
    if (binders[0]!.authAsymId === targets[0]!.authAsymId) return null;
    return { binder: binders[0]!.authAsymId, target: targets[0]!.authAsymId };
}
