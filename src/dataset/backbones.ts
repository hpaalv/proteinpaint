/**
 * Which backbone each design came from, read from the structure files themselves.
 *
 * Pipelines usually leave this in the design name, but the convention changes with the
 * tool ("mat2_03_187_generated_…", "na24_binder_31_model_3_3_af2pred_90_af2pred",
 * "HHH_hh_00067_1_5_64_af2pred"): cutting the name at the right token is a guess that
 * breaks on the next folder. The structures are already in the folder, so the grouping
 * is measured instead: designs whose design chain has the same length and superposes
 * under `threshold` Å are the same backbone.
 *
 * Only Cα atoms are read, so a folder of 500 designs costs a few MB of coordinates.
 * Nothing here imports Mol*: the parser is the handful of columns Cα needs.
 */

/** Cα coordinates of one chain, flat [x, y, z, x, y, z, …]. */
export interface ChainTrace {
    chain: string;
    coords: Float64Array;
}

/** One design: its row id and the chains of its file. */
export interface TracedDesign {
    id: string;
    chains: ChainTrace[];
}

export interface BackboneGroup {
    /** Shown in the table and the charts: the longest name prefix its designs share. */
    label: string;
    ids: string[];
}

export interface BackboneResult {
    groups: BackboneGroup[];
    /** Row id → group label. */
    byId: Map<string, string>;
    /** Chain the comparison used ('' when the files had a single chain each). */
    chain: string;
    threshold: number;
}

// ---------------------------------------------------------------------------
// Reading Cα
// ---------------------------------------------------------------------------

const decoder = new TextDecoder();

/** Cα of a PDB: fixed columns, first altLoc only, polymer records. */
function caFromPdb(text: string): ChainTrace[] {
    const byChain = new Map<string, number[]>();
    for (const line of text.split('\n')) {
        if (!line.startsWith('ATOM')) {
            // A multi-model file (NMR, trajectories): the first model is the structure.
            if (line.startsWith('ENDMDL')) break;
            continue;
        }
        if (line.slice(12, 16).trim() !== 'CA') continue;
        const alt = line[16];
        if (alt && alt !== ' ' && alt !== 'A') continue;
        const chain = line.slice(20, 22).trim() || 'A';
        const x = Number(line.slice(30, 38));
        const y = Number(line.slice(38, 46));
        const z = Number(line.slice(46, 54));
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        const list = byChain.get(chain);
        if (list) list.push(x, y, z);
        else byChain.set(chain, [x, y, z]);
    }
    return [...byChain].map(([chain, coords]) => ({ chain, coords: Float64Array.from(coords) }));
}

/** The `_atom_site` loop of an mmCIF; values are plain tokens for coordinates and names. */
function caFromCif(text: string): ChainTrace[] {
    const lines = text.split('\n');
    const fields: string[] = [];
    let start = -1;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!.trim();
        if (line.startsWith('_atom_site.')) {
            fields.push(line.slice('_atom_site.'.length).split(/\s/)[0]!);
        } else if (fields.length > 0) {
            start = i;
            break;
        }
    }
    if (start < 0 || fields.length === 0) return [];
    const at = (name: string) => fields.indexOf(name);
    const iGroup = at('group_PDB');
    const iAtom = at('label_atom_id');
    const iAlt = at('label_alt_id');
    // auth_asym_id is the chain the user sees; label_asym_id is the fallback.
    const iChain = at('auth_asym_id') >= 0 ? at('auth_asym_id') : at('label_asym_id');
    const iModel = at('pdbx_PDB_model_num');
    const iX = at('Cartn_x');
    const iY = at('Cartn_y');
    const iZ = at('Cartn_z');
    if (iAtom < 0 || iX < 0 || iY < 0 || iZ < 0) return [];
    const byChain = new Map<string, number[]>();
    let model: string | null = null;
    for (let i = start; i < lines.length; i++) {
        const line = lines[i]!;
        if (line.startsWith('#') || line.startsWith('loop_') || line.startsWith('_') || line.trim() === '') break;
        const t = line.trim().split(/\s+/);
        if (t.length < fields.length) continue;
        if (iGroup >= 0 && t[iGroup] !== 'ATOM') continue;
        if (t[iAtom] !== 'CA' && t[iAtom] !== '"CA"') continue;
        if (iAlt >= 0 && t[iAlt] !== '.' && t[iAlt] !== '?' && t[iAlt] !== 'A') continue;
        if (iModel >= 0) {
            if (model === null) model = t[iModel]!;
            else if (t[iModel] !== model) break;
        }
        const x = Number(t[iX]);
        const y = Number(t[iY]);
        const z = Number(t[iZ]);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        const chain = iChain >= 0 ? t[iChain]! : 'A';
        const list = byChain.get(chain);
        if (list) list.push(x, y, z);
        else byChain.set(chain, [x, y, z]);
    }
    return [...byChain].map(([chain, coords]) => ({ chain, coords: Float64Array.from(coords) }));
}

/** Cα traces of one structure file; the format follows the name, then the content. */
export function caTrace(bytes: Uint8Array, name: string): ChainTrace[] {
    const text = decoder.decode(bytes);
    const isCif = /\.(cif|mmcif)(\.gz)?$/i.test(name) || text.startsWith('data_');
    const chains = isCif ? caFromCif(text) : caFromPdb(text);
    return chains.filter((c) => c.coords.length >= 3 * 4);
}

// ---------------------------------------------------------------------------
// Superposition
// ---------------------------------------------------------------------------

/**
 * RMSD after optimal superposition, without building the rotation: the quaternion key
 * matrix of the two centred traces has largest eigenvalue λ, and rmsd² = (E0 − 2λ)/n
 * (Coutsias 2004). λ comes from power iteration on the shifted 4×4 matrix, which for
 * four dimensions converges in a few dozen cheap steps.
 */
export function rmsd(a: Float64Array, b: Float64Array): number {
    const n = a.length / 3;
    if (b.length !== a.length || n === 0) return Infinity;
    let ax = 0;
    let ay = 0;
    let az = 0;
    let bx = 0;
    let by = 0;
    let bz = 0;
    for (let i = 0; i < a.length; i += 3) {
        ax += a[i]!;
        ay += a[i + 1]!;
        az += a[i + 2]!;
        bx += b[i]!;
        by += b[i + 1]!;
        bz += b[i + 2]!;
    }
    ax /= n;
    ay /= n;
    az /= n;
    bx /= n;
    by /= n;
    bz /= n;

    // Correlation matrix of the centred traces and the sum of squared radii (E0).
    let sxx = 0, sxy = 0, sxz = 0, syx = 0, syy = 0, syz = 0, szx = 0, szy = 0, szz = 0;
    let e0 = 0;
    for (let i = 0; i < a.length; i += 3) {
        const x1 = a[i]! - ax;
        const y1 = a[i + 1]! - ay;
        const z1 = a[i + 2]! - az;
        const x2 = b[i]! - bx;
        const y2 = b[i + 1]! - by;
        const z2 = b[i + 2]! - bz;
        e0 += (x1 * x1 + y1 * y1 + z1 * z1 + x2 * x2 + y2 * y2 + z2 * z2) / 2;
        sxx += x1 * x2;
        sxy += x1 * y2;
        sxz += x1 * z2;
        syx += y1 * x2;
        syy += y1 * y2;
        syz += y1 * z2;
        szx += z1 * x2;
        szy += z1 * y2;
        szz += z1 * z2;
    }
    const k = [
        [sxx + syy + szz, syz - szy, szx - sxz, sxy - syx],
        [syz - szy, sxx - syy - szz, sxy + syx, szx + sxz],
        [szx - sxz, sxy + syx, -sxx + syy - szz, syz + szy],
        [sxy - syx, szx + sxz, syz + szy, -sxx - syy + szz],
    ];
    // Gershgorin shift makes the matrix positive definite, so the dominant eigenvalue
    // of K + sI is λmax + s and power iteration cannot land on a negative eigenvalue.
    let shift = 0;
    for (const row of k) shift = Math.max(shift, row.reduce((acc, v) => acc + Math.abs(v), 0));
    for (let i = 0; i < 4; i++) k[i]![i]! += shift;

    let v = [1, 1, 1, 1];
    let lambda = 0;
    for (let step = 0; step < 100; step++) {
        const w = [0, 0, 0, 0];
        for (let i = 0; i < 4; i++) {
            let acc = 0;
            for (let j = 0; j < 4; j++) acc += k[i]![j]! * v[j]!;
            w[i] = acc;
        }
        const norm = Math.hypot(w[0]!, w[1]!, w[2]!, w[3]!);
        if (norm === 0) break;
        for (let i = 0; i < 4; i++) w[i] = w[i]! / norm;
        const next = norm;
        if (Math.abs(next - lambda) < 1e-11 * Math.max(1, next)) {
            v = w;
            lambda = next;
            break;
        }
        v = w;
        lambda = next;
    }
    const eigen = lambda - shift;
    return Math.sqrt(Math.max(0, (e0 - eigen) * 2) / n);
}

// ---------------------------------------------------------------------------
// Grouping
// ---------------------------------------------------------------------------

/**
 * The chain the designs differ in: the one whose length changes from design to design
 * (a binder beside a fixed target). All chains constant — a fixed-length binder, or a
 * single-chain file — falls back to the first chain of the file, the usual binder slot.
 */
export function designChain(designs: TracedDesign[]): string {
    const lengths = new Map<string, Set<number>>();
    const order = new Map<string, number>();
    const files = new Map<string, number>();
    for (const d of designs) {
        d.chains.forEach((c, i) => {
            if (!lengths.has(c.chain)) {
                lengths.set(c.chain, new Set());
                order.set(c.chain, i);
            }
            lengths.get(c.chain)!.add(c.coords.length);
            files.set(c.chain, (files.get(c.chain) ?? 0) + 1);
            order.set(c.chain, Math.min(order.get(c.chain)!, i));
        });
    }
    const common = [...lengths.keys()].filter((c) => (files.get(c) ?? 0) >= designs.length * 0.8);
    const candidates = common.length ? common : [...lengths.keys()];
    candidates.sort((a, b) => lengths.get(b)!.size - lengths.get(a)!.size || order.get(a)! - order.get(b)! || a.localeCompare(b));
    return candidates[0] ?? '';
}

/** Longest prefix of underscore-separated tokens shared by every name. */
function commonPrefix(names: string[]): string {
    if (names.length === 0) return '';
    const parts = names.map((n) => n.split('_'));
    const out: string[] = [];
    const shortest = Math.min(...parts.map((p) => p.length));
    for (let i = 0; i < shortest; i++) {
        const token = parts[0]![i]!;
        if (parts.every((p) => p[i] === token)) out.push(token);
        else break;
    }
    // A single design keeps its whole name; a prefix of one token is too vague to show.
    if (names.length === 1) return names[0]!;
    return out.length ? out.join('_') : '';
}

/**
 * Groups the designs by backbone: same chain length, then a greedy pass where each
 * design joins the first group whose representative it superposes onto under
 * `threshold` Å. Greedy (rather than complete linkage) keeps it linear in the number of
 * groups, which is what a design campaign has — a few dozen scaffolds at most.
 */
export function groupBackbones(designs: TracedDesign[], threshold = 2): BackboneResult {
    const chain = designChain(designs);
    const traces = designs
        .map((d) => ({ id: d.id, coords: (d.chains.find((c) => c.chain === chain) ?? d.chains[0])?.coords }))
        .filter((t): t is { id: string; coords: Float64Array } => Boolean(t.coords));

    const clusters: { rep: Float64Array; ids: string[] }[] = [];
    for (const t of traces) {
        const hit = clusters.find((c) => c.rep.length === t.coords.length && rmsd(c.rep, t.coords) < threshold);
        if (hit) hit.ids.push(t.id);
        else clusters.push({ rep: t.coords, ids: [t.id] });
    }
    clusters.sort((a, b) => b.ids.length - a.ids.length);

    const used = new Map<string, number>();
    const groups: BackboneGroup[] = clusters.map((c, i) => {
        const base = commonPrefix(c.ids) || `grupo ${i + 1}`;
        // Two backbones can share a name prefix (same parent, different diffusion run):
        // the label still has to tell them apart.
        const n = (used.get(base) ?? 0) + 1;
        used.set(base, n);
        return { label: n > 1 ? `${base} (${n})` : base, ids: c.ids };
    });
    const byId = new Map<string, string>();
    for (const g of groups) for (const id of g.ids) byId.set(id, g.label);
    return { groups, byId, chain, threshold };
}
