/**
 * Ranking (2026-11-09), in a real Electron window:
 *   electron scripts/selftest10.cjs <out-dir>
 * The ranking panel opens on the designs that pass the filters; the score is checked
 * against an independent computation; weights, directions and filters change the order;
 * the panel's radar follows the columns; the table reads best-first; the first n can be
 * chosen; undo and the session file keep the ranking.
 */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { registerIpc } = require('../electron/ipc.cjs');
const { registerCore } = require('../electron/core.cjs');

app.commandLine.appendSwitch('ignore-gpu-blocklist');
if (process.env.PP_GPU === 'nvidia') app.commandLine.appendSwitch('use-angle', 'gl-egl');

const outDir = path.resolve(process.argv.slice(2).find((a) => !a.startsWith('--')));
fs.mkdirSync(outDir, { recursive: true });
const log = [];
let failed = false;
const FOLDER = process.env.PP_DATASET || path.join(__dirname, '..', 'data', 'pilot', 'pmhc_pkg');

async function main() {
    let win = null;
    registerIpc(() => win);
    registerCore(() => win);
    win = new BrowserWindow({
        x: 0, y: 0, width: 1600, height: 1000, show: true,
        webPreferences: { preload: path.join(__dirname, '..', 'electron', 'preload.cjs'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    win.webContents.on('console-message', (_e, level, message) => { if (level >= 2 && !/Security|CONTEXT_LOST/.test(message)) log.push({ console: message.slice(0, 400) }); });
    await win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { query: { selftest: '1' } });
    const js = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
    const shot = async (name, wait = 1200) => {
        await new Promise((r) => setTimeout(r, wait));
        fs.writeFileSync(path.join(outDir, `${name}.png`), (await win.webContents.capturePage()).toPNG());
        log.push({ shot: name });
    };
    const step = async (name, code, check) => {
        const t0 = Date.now();
        try {
            const value = await js(code);
            const bad = check ? check(value) : null;
            if (bad) failed = true;
            log.push({ step: name, ok: !bad, ms: Date.now() - t0, value, ...(bad ? { error: bad } : {}) });
        } catch (e) {
            failed = true;
            log.push({ step: name, ok: false, ms: Date.now() - t0, error: String(e) });
        }
        // Written as it goes, so a hang still shows where it stopped.
        fs.writeFileSync(path.join(outDir, 'log.json'), JSON.stringify(log, null, 2));
    };
    const pre = `const { useApp, data: D } = window.__pp;
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const S = () => D.useData.getState();
        const panel = () => D.activePanel();
        const chartOf = (type) => panel().cells.find((c) => c.content.kind === 'chart' && c.content.chart.type === type);
        // Independent score: mid-rank percentile per column among the shown rows, weighted mean.
        const expected = (rows, terms) => {
            const total = terms.reduce((a, t) => a + t.weight, 0);
            const scale = (t) => {
                const vals = rows.map((r) => r.values[t.key]).filter((v) => typeof v === 'number').sort((a, b) => a - b);
                return (v) => { const below = vals.filter((x) => x < v).length, atOr = vals.filter((x) => x <= v).length; const p = 100 * (below + atOr) / 2 / vals.length; return t.inv ? 100 - p : p; };
            };
            const sc = terms.map(scale);
            return rows.map((r) => ({ id: r.id, score: terms.reduce((a, t, i) => a + (typeof r.values[t.key] === 'number' ? sc[i](r.values[t.key]) : 0) * t.weight / total, 0) }))
                .sort((a, b) => b.score - a.score);
        };`;

    await step('ready', `for (let i = 0; i < 100 && !window.__pp.useApp.getState().ready; i++) await new Promise(r => setTimeout(r, 100)); return window.__pp.useApp.getState().gpu;`);
    await step('open the pilot folder', `${pre} useApp.setState({ workspace: 'data' }); await D.openDatasetPath(${JSON.stringify(FOLDER)}); await wait(600); return S().dataset.rows.length;`, (n) => (n > 10 ? null : 'dataset did not load'));

    await step('ranking panel opens with bars, 3D and radar; top design selected', `${pre}
        D.openRankingPanel(); await wait(1500);
        const cell = chartOf('ranking');
        const opt = window.__pp.charts.get(cell.id).getOption();
        const top = D.rankingOf(D.filteredRows()).ranked[0].row.id;
        return { kinds: panel().cells.map((c) => c.content.kind === 'chart' ? c.content.chart.type : c.content.kind), terms: S().ranking.terms.length, bars: opt.yAxis[0].data.length, series: opt.series.length, selected: [...S().selection][0] === top };`,
        (x) => (x.kinds.join() === 'ranking,structure,radar' && x.terms >= 3 && x.bars === 25 && x.series === x.terms + 1 && x.selected ? null : 'panel incomplete'));
    await shot('01-ranking-panel', 4000);

    const TERMS = [
        { key: 'rp_i_pTM', weight: 2 },
        { key: 'rp_i_pAE', weight: 1 },
        { key: 'rp_area', weight: 1 },
        { key: 'unbound_pLDDT', weight: 1 },
    ];
    await step('score matches an independent computation', `${pre}
        D.setRanking({ terms: ${JSON.stringify(TERMS)}, method: 'percentile', missing: 'worst' }); await wait(300);
        const rows = D.filteredRows();
        const got = D.rankingOf(rows);
        const exp = expected(rows, ${JSON.stringify(TERMS)}.map((t) => ({ ...t, inv: t.key === 'rp_i_pAE' })));
        const maxDiff = Math.max(...exp.map((e) => Math.abs(e.score - got.byId.get(e.id).score)));
        return { pAEinverted: got.terms[1].inverted, maxDiff, sameTop: exp[0].id === got.ranked[0].row.id, n: got.ranked.length };`,
        (x) => (x.pAEinverted && x.maxDiff < 1e-6 && x.sameTop ? null : 'score differs'));

    await step('at most 5 per backbone by default, the best of each; 2 and 0 too', `${pre}
        const check = (limit) => {
            const rows = D.filteredRows();
            const got = D.rankingOf(rows);
            const byBb = new Map();
            for (const r of [...got.ranked, ...got.excluded]) { const k = r.row.values.backbone; byBb.set(k, [...(byBb.get(k) || []), r]); }
            let bestKept = true, over = 0;
            for (const list of byBb.values()) {
                const best = [...list].sort((a, b) => b.score - a.score || a.row.index - b.row.index).slice(0, limit || Infinity).map((r) => r.row.id).sort().join();
                const kept = list.filter((r) => r.rank > 0).map((r) => r.row.id).sort().join();
                if (best !== kept) bestKept = false;
                over += Math.max(0, list.length - (limit || Infinity));
            }
            const counts = {}; for (const r of got.ranked) counts[r.row.values.backbone] = (counts[r.row.values.backbone] || 0) + 1;
            const ranks = got.ranked.map((r) => r.rank);
            return { key: got.backboneKey, max: Math.max(...Object.values(counts)), excluded: got.excluded.length, expectedExcluded: over, bestKept, ranksFrom1: ranks[0] === 1 && ranks.every((x, i) => i === 0 || x >= ranks[i - 1]) };
        };
        const five = check(5);
        D.setRanking({ perBackbone: 2 }); const two = check(2);
        D.setRanking({ perBackbone: 0 }); const off = check(0);
        D.setRanking({ perBackbone: undefined });
        const subtitle = window.__pp.charts.get(chartOf('ranking').id).getOption().title[0].subtext;
        return { five, two, off, subtitle };`,
        (x) => (x.five.key === 'backbone' && x.five.max === 5 && x.five.excluded === x.five.expectedExcluded && x.five.excluded > 0 && x.five.bestKept && x.five.ranksFrom1
            && x.two.max === 2 && x.two.bestKept && x.two.excluded === x.two.expectedExcluded
            && x.off.excluded === 0 && x.off.key === null && /máx. 5\/backbone/.test(x.subtitle) ? null : 'backbone limit wrong'));

    await step('only the designs that pass the filters are ranked, scaled among themselves', `${pre}
        D.addFilter({ kind: 'range', key: 'rp_i_pTM', min: 0.85, max: 1 }); await wait(300);
        const rows = D.filteredRows();
        const got = D.rankingOf(rows);
        const exp = expected(rows, ${JSON.stringify(TERMS)}.map((t) => ({ ...t, inv: t.key === 'rp_i_pAE' })));
        const allPass = got.ranked.every((r) => r.row.values.rp_i_pTM >= 0.85);
        const maxDiff = Math.max(...exp.map((e) => Math.abs(e.score - got.byId.get(e.id).score)));
        const bars = window.__pp.charts.get(chartOf('ranking').id).getOption().yAxis[0].data.length;
        return { ranked: got.ranked.length, total: S().dataset.rows.length, allPass, maxDiff, bars };`,
        (x) => (x.ranked < x.total && x.allPass && x.maxDiff < 1e-6 && x.bars === Math.min(25, x.ranked) ? null : 'filters not respected'));

    await step('weights and directions change the order', `${pre}
        const order = () => D.rankingOf(D.filteredRows()).ranked.slice(0, 5).map((r) => r.row.id).join();
        const before = order();
        D.patchRankTerm('rp_area', { weight: 6 }); await wait(100);
        const heavier = order();
        D.patchRankTerm('rp_area', { weight: 0 }); await wait(100);
        const used = D.rankingOf(D.filteredRows()).terms.map((t) => t.key);
        D.patchRankTerm('rp_area', { weight: 1, invert: true }); await wait(100);
        const flipped = D.rankingOf(D.filteredRows()).terms.find((t) => t.key === 'rp_area').inverted;
        D.patchRankTerm('rp_area', { invert: undefined });
        return { changed: before !== heavier, zeroDropsTerm: !used.includes('rp_area'), flipped };`,
        (x) => (x.changed && x.zeroDropsTerm && x.flipped ? null : 'weights/directions ignored'));

    await step('the panel radar follows the ranking columns', `${pre}
        const r = chartOf('radar').content.chart;
        return { columns: r.columns, follows: !r.rowId };`,
        (x) => (x.columns.join() === TERMS.map((t) => t.key).join() && x.follows ? null : 'radar not in step'));

    await step('the table reads best-first with # and score', `${pre}
        D.useData.setState({ tableSort: null, tableOpen: true }); await wait(400);
        const first = document.querySelector('tbody tr[class*=cursor-pointer]');
        const top = D.rankingOf(D.filteredRows()).ranked[0];
        return { firstRow: first?.textContent.slice(0, 80), hasTop: first?.textContent.includes(top.row.id), head: [...document.querySelectorAll('thead th')][0]?.textContent };`,
        (x) => (x.hasTop && /nota/.test(x.head) ? null : 'table not ranked'));

    await step('choose the first 5', `${pre}
        D.chooseTop(5); await wait(200);
        const top = D.rankingOf(D.filteredRows()).ranked.slice(0, 5).map((r) => r.row.id);
        return { chosen: S().chosen.length, same: top.every((id) => S().chosen.includes(id)) };`,
        (x) => (x.chosen === 5 && x.same ? null : 'top 5 not chosen'));

    await step('undo takes back a ranking edit; radar too', `${pre}
        await wait(800);
        D.removeRankTerm('unbound_pLDDT'); await wait(100);
        const after = [S().ranking.terms.length, chartOf('radar').content.chart.columns.length];
        window.__pp.dataHistory.dataUndo(); await wait(200);
        return { after, undone: [S().ranking.terms.length, chartOf('radar').content.chart.columns.length] };`,
        (x) => (x.after.join() === '3,3' && x.undone.join() === '4,4' ? null : 'undo wrong'));

    await step('session round trip keeps the ranking', `${pre}
        const { text } = await window.__pp.session.sessionJson();
        D.setRanking({ terms: [] });
        await window.__pp.session.restoreSessionJson(text); await wait(1000);
        return { terms: S().ranking.terms.map((t) => t.key + ':' + t.weight).join(), filters: S().filters.length };`,
        (x) => (x.terms === 'rp_i_pTM:2,rp_i_pAE:1,rp_area:1,unbound_pLDDT:1' && x.filters === 1 ? null : 'session lost the ranking'));

    await step('tooltip of the first bar', `${pre}
        const p = S().panels.find((x) => x.ranking); D.selectPanel(p.id); await wait(800);
        const inst = window.__pp.charts.get(chartOf('ranking').id);
        inst.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: 0 }); await wait(400);
        return [...document.querySelectorAll('div')].some((d) => d.innerHTML.includes('entre os designs filtrados') && d.style.position === 'absolute');`, (x) => (x ? null : 'no tooltip'));
    await shot('02-ranking-filtered-tooltip', 800);

    await step('table lists the designs over the limit last, marked "fora"', `${pre}
        D.clearFilters(); D.setSelection([]); D.useData.setState({ tableSort: null, tableHeight: 600 }); await wait(500);
        const sc = document.querySelector('tbody').closest('.overflow-auto'); sc.scrollTop = sc.scrollHeight; sc.dispatchEvent(new Event('scroll')); await wait(400);
        const rows = [...document.querySelectorAll('tbody tr[class*=cursor-pointer]')];
        const last = rows[rows.length - 1]?.querySelector('td')?.textContent ?? '';
        return { last, excluded: D.rankingOf(D.filteredRows()).excluded.length };`,
        (x) => (/^fora/.test(x.last) && x.excluded > 0 ? null : 'excluded rows not at the end'));
    await shot('03-table-fora', 800);

    fs.writeFileSync(path.join(outDir, 'log.json'), JSON.stringify(log, null, 2));
    console.log(JSON.stringify(log, null, 2));
    app.exit(failed ? 1 : 0);
}

app.whenReady().then(main).catch((e) => {
    console.error(e);
    app.exit(2);
});
