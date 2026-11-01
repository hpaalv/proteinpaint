/**
 * Packs a selection of a dataset into a .tar.gz: files copied from the input folder
 * (structures, in their original layout), texts written on the fly (metadata CSVs) and
 * images (charts, as PNG data URLs).
 *
 * Staged in a temporary folder and handed to the system `tar`, so a large set of
 * structures streams through tar/gzip instead of being held in memory here.
 */

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pngBytes } = require('./files.cjs');

/** One path segment, safe as a folder name. */
const safeName = (s) => String(s || 'proteinpaint').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '') || 'proteinpaint';

function run(cmd, args) {
    return new Promise((resolve, reject) => {
        const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        p.stderr.on('data', (d) => (stderr += d));
        p.on('error', reject);
        p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(stderr.trim() || `${cmd} saiu com código ${code}`))));
    });
}

/**
 * spec: { name, entries: [{ dest, src } | { dest, text } | { dest, png }] }, every `dest`
 * relative to the archive's top folder. `resolveSrc` lets the caller confine sources.
 */
async function buildArchive(spec, outPath, resolveSrc = (p) => p) {
    const name = safeName(spec.name);
    const stage = await fs.mkdtemp(path.join(os.tmpdir(), 'pp-archive-'));
    const top = path.join(stage, name);
    try {
        let copied = 0;
        for (const e of spec.entries || []) {
            const dest = path.resolve(top, String(e.dest));
            // A dest with ".." must not write outside the archive folder.
            if (!dest.startsWith(top + path.sep)) throw new Error(`Destino inválido: ${e.dest}`);
            await fs.mkdir(path.dirname(dest), { recursive: true });
            if (typeof e.src === 'string') {
                await fs.copyFile(resolveSrc(e.src), dest);
                copied++;
            } else if (typeof e.text === 'string') await fs.writeFile(dest, e.text, 'utf8');
            else if (typeof e.png === 'string') await fs.writeFile(dest, pngBytes(e.png));
        }
        await fs.mkdir(path.dirname(outPath), { recursive: true });
        await run('tar', ['-czf', outPath, '-C', stage, name]);
        const stat = await fs.stat(outPath);
        return { ok: true, path: outPath, size: stat.size, files: copied };
    } finally {
        await fs.rm(stage, { recursive: true, force: true });
    }
}

module.exports = { buildArchive, safeName };
