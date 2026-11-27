/**
 * Reading a dataset folder: parse the table, infer what each column is, and attach
 * each row to its structure file.
 *
 * The pilot layout (pmhc_pkg) is the shape this targets — a table beside
 * `structures/<group>/<design>.cif` — but nothing here requires those names: the
 * table is whichever CSV/TSV has the most rows, and rows find structures by
 * matching the file stem against the id column.
 */

import { platform, type DatasetScan } from '@/platform/bridge';
import type { Column, ColumnKind, Dataset, DatasetRow, LooseStructure } from './types';

// ---------------------------------------------------------------------------
// Delimited text
// ---------------------------------------------------------------------------

/** RFC 4180 rows: quoted fields may hold the delimiter, newlines and "" escapes. */
export function parseDelimited(text: string, delimiter: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let quoted = false;
    let i = 0;
    const push = () => {
        row.push(field);
        field = '';
    };
    const endRow = () => {
        push();
        // A trailing newline must not produce a phantom row.
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
    };
    while (i < text.length) {
        const c = text[i]!;
        if (quoted) {
            if (c === '"') {
                if (text[i + 1] === '"') {
                    field += '"';
                    i += 2;
                    continue;
                }
                quoted = false;
                i++;
                continue;
            }
            field += c;
            i++;
            continue;
        }
        if (c === '"' && field === '') {
            quoted = true;
            i++;
            continue;
        }
        if (c === delimiter) {
            push();
            i++;
            continue;
        }
        if (c === '\r') {
            i++;
            continue;
        }
        if (c === '\n') {
            endRow();
            i++;
            continue;
        }
        field += c;
        i++;
    }
    if (field !== '' || row.length) endRow();
    return rows;
}

/** Delimiter that splits the header into the most fields. */
export function sniffDelimiter(firstLine: string): string {
    let best = ',';
    let bestCount = 0;
    for (const d of [',', '\t', ';']) {
        const n = parseDelimited(firstLine, d)[0]?.length ?? 0;
        if (n > bestCount) {
            best = d;
            bestCount = n;
        }
    }
    return best;
}

// ---------------------------------------------------------------------------
// Column inference
// ---------------------------------------------------------------------------

/**
 * How many values of a category column are listed (and so offered as filter chips).
 * Well above the useful grouping columns — a backbone column holds one value per design
 * family, 101 of them in the IRAK4 package — because the values left out become
 * invisible to the filters. `applyBackbones` caps the derived grouping the same way.
 */
export const MAX_CATEGORIES = 256;

const MISSING = new Set(['', 'na', 'nan', 'null', 'none', '-', '--', 'n/a']);

const isMissing = (v: string) => MISSING.has(v.trim().toLowerCase());

/** Accepts 1.5, -2, 1e-3 and the comma decimals of a pt-BR export. */
function toNumber(raw: string): number | null {
    const t = raw.trim();
    if (!t || isMissing(t)) return null;
    const normalized = /^-?\d{1,3}(\.\d{3})+,\d+$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : /^-?\d+,\d+$/.test(t) ? t.replace(',', '.') : t;
    const n = Number(normalized);
    return Number.isFinite(n) ? n : null;
}

const AMINO = /^[ACDEFGHIKLMNPQRSTVWY]+$/i;

function inferKind(key: string, raw: string[]): ColumnKind {
    const present = raw.filter((v) => !isMissing(v));
    if (present.length === 0) return 'text';
    if (present.every((v) => toNumber(v) !== null)) return 'number';
    // A sequence column: long single-letter amino-acid strings.
    if (present.every((v) => v.length > 20 && AMINO.test(v))) return 'sequence';
    const distinct = new Set(present.map((v) => v.trim()));
    // Comma-separated residue lists ("T4,A5,G6") — shown as chips, not as categories.
    if (present.every((v) => v.includes(',')) && present.some((v) => v.split(',').length > 2)) return 'list';
    if (distinct.size <= Math.max(2, Math.min(64, present.length * 0.5)) && distinct.size <= 64) return 'category';
    return /name|id|design|file|path|seq/i.test(key) ? 'text' : 'category';
}

/** "rp_i_pTM" → group "rp", label "i pTM". Prefix groups are how these tables are organised. */
const GROUP_LABELS: Record<string, string> = {
    rp: 'Reprevisto',
    camp: 'Campanha',
    ret: 'Retenção',
    ctrl: 'Controle',
};

function describe(key: string): { group: string; label: string; unit?: string } {
    const m = /^([a-z]{2,5})_(.+)$/.exec(key);
    const prefix = m?.[1] ?? '';
    const group = GROUP_LABELS[prefix] ?? (m ? prefix : 'Geral');
    const rest = m && GROUP_LABELS[prefix] ? m[2]! : key;
    // The oracle_ columns are not renamed: which predictor produced them changes from one
    // package to the next (ESMFold2, AF2 initial guess), it is recorded in `oracle_modelo`,
    // and the scales differ with it — ESM's pLDDT is 0–1 where AF2's is 0–100.
    const label = rest.replace(/_/g, ' ');
    const unit = /area/i.test(key) ? 'Å²' : /rmsd|dist/i.test(key) ? 'Å' : /angle/i.test(key) ? '°' : undefined;
    return { group, label, unit };
}

function buildColumn(key: string, raw: string[]): Column {
    const kind = inferKind(key, raw);
    const { group, label, unit } = describe(key);
    const present = raw.filter((v) => !isMissing(v));
    const col: Column = {
        key,
        label,
        kind,
        count: present.length,
        missing: raw.length ? 1 - present.length / raw.length : 1,
        group,
        ...(kind === 'number' && unit ? { unit } : {}),
    };
    if (kind === 'number') {
        const nums = present.map(toNumber).filter((n): n is number => n !== null);
        if (nums.length) col.range = [Math.min(...nums), Math.max(...nums)];
    }
    if (kind === 'category') {
        const counts = new Map<string, number>();
        for (const v of present) counts.set(v.trim(), (counts.get(v.trim()) ?? 0) + 1);
        // Most frequent first, capped: a category missing from this list cannot be
        // filtered on at all.
        col.categories = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, MAX_CATEGORIES).map(([v]) => v);
    }
    return col;
}

// ---------------------------------------------------------------------------
// Matching rows to structure files
// ---------------------------------------------------------------------------

const stem = (p: string) => p.split('/').pop()!.replace(/\.(pdb|ent|cif|mmcif|bcif|pdbqt)(\.gz)?$/i, '');

/**
 * The id column: the text column whose values match the most structure file names,
 * falling back to the first column with unique values.
 */
function pickIdKey(header: string[], columns: Column[], rows: string[][], stems: Set<string>): string {
    let best = header[0]!;
    let bestScore = -1;
    for (let c = 0; c < header.length; c++) {
        const col = columns[c]!;
        if (col.kind === 'number' || col.kind === 'sequence') continue;
        let matches = 0;
        const seen = new Set<string>();
        for (const r of rows) {
            const v = (r[c] ?? '').trim();
            if (!v) continue;
            seen.add(v);
            if (stems.has(v)) matches++;
        }
        // Uniqueness breaks ties when no file matches at all.
        const score = matches * 1000 + (seen.size === rows.length ? 100 : 0) + seen.size;
        if (score > bestScore) {
            bestScore = score;
            best = header[c]!;
        }
    }
    return best;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

export interface LoadResult {
    dataset: Dataset;
    /** Other tables found in the folder, for the "trocar tabela" menu. */
    otherTables: string[];
}

interface RawTable {
    path: string;
    header: string[];
    body: string[][];
}

async function readTable(path: string): Promise<RawTable> {
    const text = await platform.readText(path);
    const firstLine = text.slice(0, text.indexOf('\n') === -1 ? text.length : text.indexOf('\n'));
    const table = parseDelimited(text, sniffDelimiter(firstLine));
    if (table.length < 2) throw new Error(`"${path.split('/').pop()}" não tem linhas de dados.`);
    const header = table[0]!.map((h, i) => h.trim() || `coluna_${i + 1}`);
    const body = table.slice(1).filter((r) => r.some((v) => v.trim() !== ''));
    return { path, header, body };
}

const preferredTable = (tables: { path: string; size: number }[]) =>
    tables.find((t) => /metric|metadata|designs?|summary|table/i.test(t.path.split('/').pop()!)) ?? [...tables].sort((a, b) => b.size - a.size)[0]!;

/**
 * The table that describes a group folder: the shallowest ones first, since chunked
 * intermediate outputs (`af2ig/chunks/*.tsv`) sit deeper than the folder's own table,
 * then the one named like a metadata table, the plainest name winning
 * (`metadata.csv` over `metadata_origem.csv`).
 */
function folderTable(root: string, tables: { path: string; size: number }[]) {
    const depth = (p: string) => p.slice(root.length).split('/').length;
    const top = Math.min(...tables.map((t) => depth(t.path)));
    const shallow = tables.filter((t) => depth(t.path) === top);
    const named = shallow.filter((t) => /metric|metadata|designs?|summary|table/i.test(t.path.split('/').pop()!));
    if (named.length) return [...named].sort((a, b) => a.path.length - b.path.length)[0]!;
    return preferredTable(shallow);
}

/** Top-level subfolder of `root` that holds `path`, or null for a file in the root itself. */
function topFolder(root: string, path: string): string | null {
    if (!path.startsWith(`${root}/`)) return null;
    const parts = path.slice(root.length + 1).split('/');
    return parts.length > 1 ? parts[0]! : null;
}

/**
 * One table per subfolder with (nearly) the same columns — `results/<protocol>/metadata.csv`
 * beside `<protocol>/structures/` — is one comparison, not a choice of tables: the rows
 * are merged and each one remembers which subfolder (protocol) it came from.
 */
async function findGroupTables(scan: DatasetScan, root: string): Promise<{ group: string; table: RawTable }[] | null> {
    const byFolder = new Map<string, { path: string; size: number }[]>();
    for (const t of scan.tables) {
        const folder = topFolder(root, t.path);
        if (!folder) continue;
        const list = byFolder.get(folder);
        if (list) list.push(t);
        else byFolder.set(folder, [t]);
    }
    if (byFolder.size < 2) return null;
    const read: { group: string; table: RawTable }[] = [];
    for (const [group, tables] of [...byFolder.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))) {
        // An unreadable or empty table only drops its own folder.
        const table = await readTable(folderTable(root, tables).path).catch(() => null);
        if (table) read.push({ group, table });
    }
    // Same schema: most columns shared. A stray subfolder with some other table (an
    // extracted package, scripts) is left out instead of cancelling the comparison, so
    // the groups are the largest set of folders that agree with one another.
    const similar = (a: string[], b: string[]) => {
        const set = new Set(a);
        return b.filter((h) => set.has(h)).length / Math.max(a.length, b.length) >= 0.8;
    };
    let groups: { group: string; table: RawTable }[] = [];
    for (const seed of read) {
        const cluster = read.filter((g) => similar(seed.table.header, g.table.header));
        if (cluster.length > groups.length) groups = cluster;
    }
    return groups.length >= 2 ? groups : null;
}

/** Reads the dataset of a scanned folder; `tablePath` picks a table other than the default. */
export async function loadDataset(scan: DatasetScan, tablePath?: string): Promise<LoadResult> {
    if (!scan.folder) throw new Error('Nenhuma pasta aberta.');
    if (scan.tables.length === 0) throw new Error('A pasta não tem nenhuma tabela (.csv/.tsv) com os metadados.');
    const root = scan.folder.replace(/\/$/, '');

    // The folder itself as "table" means the merged groups.
    const grouped = !tablePath || tablePath === root ? await findGroupTables(scan, root) : null;
    const chosen = grouped ? root : (tablePath ?? preferredTable(scan.tables).path);
    const parts: { group: string | null; table: RawTable }[] = grouped ?? [{ group: null, table: await readTable(chosen) }];

    // Union of the headers, in first-seen order.
    const header: string[] = [];
    for (const part of parts) for (const h of part.table.header) if (!header.includes(h)) header.push(h);

    // The group column: one the tables already carry with the folder name as its value
    // ("protocolo"), or a new "grupo" column.
    let groupKey: string | null = null;
    if (grouped) {
        groupKey =
            header.find((h) =>
                parts.every((part) => {
                    const c = part.table.header.indexOf(h);
                    return c >= 0 && part.table.body.every((r) => (r[c] ?? '').trim().toLowerCase() === part.group!.toLowerCase());
                }),
            ) ?? null;
        if (!groupKey) {
            groupKey = 'grupo';
            header.unshift(groupKey);
        }
    }

    const body: string[][] = [];
    const groupOf: (string | null)[] = [];
    for (const part of parts) {
        for (const r of part.table.body) {
            body.push(header.map((h) => (h === groupKey && !part.table.header.includes(h) ? part.group! : (r[part.table.header.indexOf(h)] ?? ''))));
            groupOf.push(part.group);
        }
    }
    const columns = header.map((key, c) => buildColumn(key, body.map((r) => r[c] ?? '')));
    if (groupKey) {
        const g = columns.find((c) => c.key === groupKey)!;
        g.kind = 'category';
        g.group = 'Geral';
        // Folder order, so every chart gives each protocol the same colour.
        g.categories = parts.map((part) => body[groupOf.indexOf(part.group)]?.[header.indexOf(groupKey!)]?.trim() ?? part.group!);
        columns.splice(columns.indexOf(g), 1);
        columns.unshift(g);
    }

    // Structures match by file stem, inside their own group's folder when grouped
    // (two protocols may reuse a design name).
    const stemsIn = (group: string | null) => {
        const map = new Map<string, string>();
        for (const p of scan.structures) if (group === null || topFolder(root, p) === group) map.set(stem(p), p);
        return map;
    };
    const stemMaps = new Map<string | null, Map<string, string>>();
    for (const part of parts) stemMaps.set(part.group, stemsIn(part.group));
    const allStems = new Set<string>();
    for (const m of stemMaps.values()) for (const k of m.keys()) allStems.add(k);
    const idKey = pickIdKey(header, columns, body, allStems);
    const idIndex = header.indexOf(idKey);

    const seen = new Map<string, number>();
    for (const r of body) {
        const id = (r[idIndex] ?? '').trim();
        seen.set(id, (seen.get(id) ?? 0) + 1);
    }
    const rows: DatasetRow[] = body.map((r, index) => {
        const values: Record<string, string | number | null> = {};
        for (let c = 0; c < header.length; c++) {
            const col = columns.find((x) => x.key === header[c])!;
            const raw = (r[c] ?? '').trim();
            values[col.key] = col.kind === 'number' ? toNumber(raw) : isMissing(raw) ? null : raw;
        }
        const raw = (r[idIndex] ?? '').trim() || `linha ${index + 1}`;
        const group = groupOf[index] ?? null;
        // Ids stay unique across groups: a name repeated in two protocols gets its prefix.
        const id = group && (seen.get(raw) ?? 0) > 1 ? `${group}/${raw}` : raw;
        return { id, values, structurePath: stemMaps.get(group)?.get(raw) ?? null, index };
    });

    const claimed = new Set(rows.map((r) => r.structurePath).filter((p): p is string => p !== null));
    const loose: LooseStructure[] = scan.structures
        .filter((p) => !claimed.has(p))
        .map((path) => {
            const relative = path.startsWith(root) ? path.slice(root.length + 1) : path;
            const segs = relative.split('/');
            return { path, name: stem(path), group: segs.length > 1 ? segs[segs.length - 2]! : 'raiz' };
        });

    const notesPath = scan.docs.find((p) => /notes|readme/i.test(p)) ?? scan.docs[0];
    const notes = notesPath ? await platform.readText(notesPath).catch(() => null) : null;
    const groupable = new Set(scan.tables.map((t) => topFolder(root, t.path)).filter(Boolean)).size >= 2;

    return {
        dataset: {
            folder: scan.folder,
            name: scan.folder.split('/').filter(Boolean).pop() ?? 'dados',
            tablePath: chosen,
            columns,
            rows,
            idKey,
            groupKey,
            groupTables: groupKey
                ? Object.fromEntries(
                      parts.map((part) => [body[groupOf.indexOf(part.group)]?.[header.indexOf(groupKey)]?.trim() ?? part.group!, { folder: part.group!, table: part.table.path }]),
                  )
                : undefined,
            loose,
            matched: claimed.size,
            notes,
            pages: scan.pages ?? [],
        },
        // A folder of groups offers each group's table alone, and the folder (all merged) back.
        otherTables: [...(groupable ? [root] : []), ...scan.tables.map((t) => t.path)].filter((p) => p !== chosen),
    };
}
