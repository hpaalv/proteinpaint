/**
 * Design radar (2026-11-08), in a real Electron window:
 *   electron scripts/selftest9.cjs <out-dir>
 * The design panel opens with a radar beside the structure; metrics, directions and
 * scale chosen in one design panel are applied to the open ones and to the next design
 * opened, in one undo step; they go in the session file and come back from it.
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
    };
    const pre = `const { useApp, data: D } = window.__pp;
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const S = () => D.useData.getState();
        const panel = () => D.activePanel();
        const radarOf = (p) => p.cells.find((c) => c.content.kind === 'chart' && c.content.chart.type === 'radar');`;

    await step('ready', `for (let i = 0; i < 100 && !window.__pp.useApp.getState().ready; i++) await new Promise(r => setTimeout(r, 100)); return window.__pp.useApp.getState().gpu;`);
    await step('open the pilot folder', `${pre} useApp.setState({ workspace: 'data' }); await D.openDatasetPath(${JSON.stringify(FOLDER)}); await wait(600); return S().dataset.rows.length;`, (n) => (n > 10 ? null : 'dataset did not load'));

    await step('design panel opens with a radar', `${pre}
        const rows = S().dataset.rows.filter((r) => r.structurePath);
        window.__rows = [rows[0].id, rows[5].id];
        D.openDesignPanel(rows[0].id); await wait(1200);
        const cell = radarOf(panel());
        const inst = window.__pp.charts.get(cell.id);
        const opt = inst.getOption();
        return { kinds: panel().cells.map((c) => c.content.kind), columns: cell.content.chart.columns, spokes: opt.radar[0].indicator.length, series: opt.series.map((s) => s.name), current: D.currentDesign() === rows[0].id };`,
        (x) => (x.spokes >= 3 && x.series.includes('este design') && x.current && x.kinds.includes('structure') ? null : 'no radar / wrong design'));
    await shot('01-design-radar', 3500);

    const CHOSEN = ['rp_i_pTM', 'rp_i_pAE', 'rp_area', 'rp_ires', 'rp_rmsd', 'unbound_pLDDT', 'helix'];
    await step('choose metrics, flip one, minmax scale', `${pre}
        const cell = radarOf(panel());
        const before = window.__pp.dataHistory.useDataHistory.getState().past.length;
        D.patchChart(cell.id, { columns: ${JSON.stringify(CHOSEN)} });
        D.patchChart(cell.id, { invert: { helix: true } });
        D.patchChart(cell.id, { radarScale: 'minmax' });
        await wait(600);
        const opt = window.__pp.charts.get(cell.id).getOption();
        return { prefs: S().designRadar, spokes: opt.radar[0].indicator.map((i) => i.name), undoSteps: window.__pp.dataHistory.useDataHistory.getState().past.length - before };`,
        (x) => (x.prefs?.columns?.length === 7 && x.prefs.invert?.helix === true && x.prefs.radarScale === 'minmax' && x.undoSteps === 1 ? null : 'prefs not stored, or the burst was not one undo step'));

    await step('the next design opens with the same radar', `${pre}
        D.openDesignPanel(window.__rows[1]); await wait(1200);
        const c = radarOf(panel()).content.chart;
        return { rowId: c.rowId === window.__rows[1], columns: c.columns, invert: c.invert, scale: c.radarScale };`,
        (x) => (x.rowId && x.columns.join() === CHOSEN.join() && x.invert?.helix && x.scale === 'minmax' ? null : 'second design panel did not inherit'));
    await shot('02-second-design', 3500);

    await step('editing the second updates the first, one undo reverts both', `${pre}
        const second = radarOf(panel());
        D.patchChart(second.id, { columns: ${JSON.stringify(CHOSEN.slice(0, 5))} });
        const first = () => radarOf(S().panels.find((p) => p.cells.some((c) => c.content.kind === 'chart' && c.content.chart.rowId === window.__rows[0]))).content.chart.columns.length;
        const synced = first();
        window.__pp.dataHistory.dataUndo(); await wait(200);
        return { synced, afterUndo: first(), secondAfterUndo: radarOf(panel()).content.chart.columns.length, prefsAfterUndo: S().designRadar.columns.length };`,
        (x) => (x.synced === 5 && x.afterUndo === 7 && x.secondAfterUndo === 7 && x.prefsAfterUndo === 7 ? null : 'sync or undo wrong'));

    await step('a radar outside a design panel does not change the session choice', `${pre}
        D.selectPanel(S().panels[0].id);
        D.addChartCell({ type: 'radar', columns: ['rp_i_pTM', 'rp_area', 'rp_ires'] }); await wait(300);
        D.patchChart(S().activeCellId, { columns: ['rp_i_pTM', 'rp_area', 'rp_ires', 'helix'] });
        return S().designRadar.columns.length;`,
        (n) => (n === 7 ? null : 'free radar leaked into the session choice'));

    await step('session round trip keeps the choice', `${pre}
        const { text } = await window.__pp.session.sessionJson();
        const saved = JSON.parse(text).data.state.designRadar;
        D.useData.setState({ designRadar: null });
        await window.__pp.session.restoreSessionJson(text); await wait(800);
        return { saved: saved.columns.length, restored: S().designRadar?.columns?.length, scale: S().designRadar?.radarScale };`,
        (x) => (x.saved === 7 && x.restored === 7 && x.scale === 'minmax' ? null : 'session lost the radar choice'));

    await step('light theme, percentile, compared by arm', `${pre}
        const p = S().panels.find((x) => x.cells.some((c) => c.content.kind === 'chart' && c.content.chart.rowId === window.__rows[0]));
        D.selectPanel(p.id); D.patchPanel({ theme: 'light' });
        D.patchChart(radarOf(D.activePanel()).id, { radarScale: 'percentile', group: 'arm' }); await wait(600);
        return D.activePanel().theme;`);
    await shot('03-light', 3500);

    await step('tooltip of the design', `${pre}
        const cell = radarOf(D.activePanel());
        const inst = window.__pp.charts.get(cell.id);
        const last = inst.getOption().series.length - 1;
        inst.dispatchAction({ type: 'showTip', seriesIndex: last, dataIndex: 0 }); await wait(400);
        const tip = [...document.querySelectorAll('div')].find((d) => d.innerHTML.includes('escala: percentil') && d.style.position === 'absolute');
        return Boolean(tip);`, (x) => (x ? null : 'no tooltip'));
    await shot('04-tooltip', 600);

    fs.writeFileSync(path.join(outDir, 'log.json'), JSON.stringify(log, null, 2));
    console.log(JSON.stringify(log, null, 2));
    app.exit(failed ? 1 : 0);
}

app.whenReady().then(main).catch((e) => {
    console.error(e);
    app.exit(2);
});
