/**
 * Metric blocks for the filter list: the columns of a design campaign sorted by the tool
 * that produced them (Rosetta, AF2 initial guess, BindCraft…), each block with its
 * headline metrics first. Recognised by column name, so any folder from these pipelines
 * sorts itself; what no block claims lands in "Outras".
 */

import type { Column, Dataset } from './types';

export interface BlockDef {
    id: string;
    label: string;
    /** Claims a column for this block. */
    match: RegExp;
    /** Headline metrics, in order: shown without expanding. */
    principal: RegExp[];
}

export const BLOCKS: BlockDef[] = [
    {
        id: 'triagem',
        label: 'Triagem',
        match: /^(passa|pass|accept|ok_|is_|status$|valid|score_painel$|rank|.*cluster)/i,
        // Repeated on purpose: each pass/fail flag (quality, specificity) is a headline.
        principal: [/^passa|^pass|accept/i, /^passa|^pass|accept/i, /score_painel|rank/i],
    },
    {
        id: 'af2ig',
        label: 'AlphaFold initial guess',
        match: /^af2ig_|^(pae_interaction|pae_binder|pae_target|plddt_binder|plddt_target|plddt_total|binder_aligned_rmsd|target_aligned_rmsd)$/i,
        principal: [/iptm/i, /pae_interaction|pae_interface/i, /plddt_binder/i, /binder_aligned_rmsd|rmsd_binder/i],
    },
    {
        // Separate from the block above: the oracle_ columns are whichever predictor scored
        // the designs (`oracle_modelo` says which), so the block must not name AlphaFold.
        id: 'oraculo',
        label: 'Oráculo (predição)',
        match: /^oracle_/i,
        principal: [/iptm/i, /pae_interface|pae_interaction/i, /plddt_binder/i, /rmsd/i],
    },
    {
        id: 'bindcraft',
        label: 'BindCraft',
        match: /^(Average_|\d+_)|ShapeComplementarity|Binder_Energy|Hotspot_RMSD|Surface_Hydrophobicity|MPNN|Interface_SASA|Binder_pLDDT|^i_pTM$|^i_pAE$/i,
        principal: [/i_pTM/i, /i_pAE/i, /dG(?!_)/i, /ShapeComplementarity/i],
    },
    {
        id: 'camp',
        label: 'Campanha (camp_)',
        match: /^camp_/i,
        principal: [/i_?ptm/i, /i_?pae/i],
    },
    {
        id: 'rp',
        label: 'Reprevisto (rp_)',
        match: /^rp_/i,
        principal: [/i_?ptm/i, /i_?pae/i, /plddt/i, /rmsd/i],
    },
    {
        id: 'rosetta',
        label: 'Rosetta',
        match: /^(dG|ddG|dSASA|nres_int|packstat|hbond|BUNS|Sc_|sc_value|shape_comp|total_score|interface_|delta_unsat|binder_score|fa_|ref2015|CMS_binder)/i,
        principal: [/^dG_separated$|^dG$|^ddG/i, /dG_dSASA/i, /^Sc_|sc_value|shape_comp/i, /BUNS_interface|delta_unsat/i],
    },
    {
        id: 'especificidade',
        label: 'Especificidade e contatos',
        match: /^(CMS_res|toca|frac_pep|peptide_contacts|ret_|ctrl_|off_?target|epitope)/i,
        principal: [/frac_pep/i, /toca/i, /ret_max/i],
    },
    {
        id: 'sequencia',
        label: 'Sequência',
        match: /^(n_binder|length|len$|helix|net_charge|pI$|braco|arm$|backbone|n_res|charge)/i,
        principal: [/n_binder|length/i],
    },
];

export interface MetricBlock {
    id: string;
    label: string;
    principal: Column[];
    rest: Column[];
}

/** The filterable columns of a dataset (numbers and categories), in blocks. */
export function metricBlocks(d: Dataset): MetricBlock[] {
    // File paths (the structure column) are not something to filter on.
    const usable = d.columns.filter((c) => (c.kind === 'number' || c.kind === 'category') && c.key !== d.idKey && c.key !== d.groupKey && !/^(estrutura|structure|path|file|pdb_?path)$/i.test(c.key));
    const claimed = new Set<Column>();
    const out: MetricBlock[] = [];
    for (const def of BLOCKS) {
        const columns = usable.filter((c) => !claimed.has(c) && def.match.test(c.key));
        if (columns.length === 0) continue;
        for (const c of columns) claimed.add(c);
        const principal: Column[] = [];
        for (const p of def.principal) {
            const hit = columns.find((c) => !principal.includes(c) && p.test(c.key));
            if (hit) principal.push(hit);
        }
        // A block with no named headline still shows something: its first columns.
        if (principal.length === 0) principal.push(...columns.slice(0, 2));
        out.push({ id: def.id, label: def.label, principal, rest: columns.filter((c) => !principal.includes(c)) });
    }
    const others = usable.filter((c) => !claimed.has(c));
    if (others.length) out.push({ id: 'outras', label: 'Outras', principal: others.slice(0, 2), rest: others.slice(2) });
    return out;
}
