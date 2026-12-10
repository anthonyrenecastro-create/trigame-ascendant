// Headless browser verification for the Wave 4 Studio redesign.
//
// Serves web/ locally, drives headless Chromium (SwiftShader software GL)
// over CDP, and checks the redesigned Ascendant Studio: graphite layout
// with resizable/dockable panels, collapsible + filterable hierarchy,
// asset thumbnails, context menus, transform gizmos, shortcuts dialog,
// project management (save/recent), animation timeline, rig editor,
// telemetry + error surfaces. Screenshots go to docs/screenshots/ with
// --screenshots, else /tmp. --phase=before captures only the baseline.
//
// SwiftShader verifies correctness, not real-GPU performance.
//
// Usage: node scripts/browser-studio-check.mjs [--screenshots]
//        node scripts/browser-studio-check.mjs --screenshots --phase=before

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB = join(ROOT, 'web');
const WRITE_SHOTS = process.argv.includes('--screenshots');
const phaseArg = process.argv.find((a) => a.startsWith('--phase='));
const PHASE = phaseArg ? phaseArg.slice(8) : 'after';
const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  join(process.env.HOME || '', 'workspace/.tools/chrome-headless/' +
    'chrome-headless-shell-linux64/chrome-headless-shell'),
  '/opt/meta-chromium/chrome',
  'chromium', 'chromium-browser', 'google-chrome',
].filter(Boolean);
const chromeBin = CHROME_CANDIDATES.find(
  (c) => c.includes('/') ? existsSync(c) : true);
if (!chromeBin) {
  console.error('No Chromium binary found; set CHROME_BIN.');
  process.exit(2);
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript',
  '.json': 'application/json', '.png': 'image/png', '.css': 'text/css' };
const server = createServer((req, res) => {
  const path = normalize(join(WEB, decodeURIComponent(
    new URL(req.url, 'http://x').pathname)));
  if (!path.startsWith(WEB) || !existsSync(path)) {
    res.writeHead(404); res.end('not found'); return;
  }
  res.writeHead(200, { 'content-type': MIME[extname(path)] || 'text/plain' });
  res.end(readFileSync(path));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const debugPort = 23000 + Math.floor(Math.random() * 2000);
const chrome = spawn(chromeBin, [
  '--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  `--remote-debugging-port=${debugPort}`, '--window-size=1440,900',
  'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });
let chromeLog = '';
chrome.stderr.on('data', (d) => { chromeLog += d; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForVersion() {
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
      if (res.ok) return res.json();
    } catch { /* not up yet */ }
    await sleep(200);
  }
  throw new Error(`Chromium did not start.\n${chromeLog.slice(-2000)}`);
}
const version = await waitForVersion();
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});
let nextId = 1;
const pending = new Map();
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  }
});
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = nextId++;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params, sessionId }));
});
const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget',
  { targetId, flatten: true });
await send('Page.enable', {}, sessionId);
await send('Runtime.enable', {}, sessionId);
await send('Emulation.setDeviceMetricsOverride',
  { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
  sessionId);

async function navigate(url) {
  await send('Page.navigate', { url }, sessionId);
  await sleep(600);
}
async function evaluate(expression, awaitPromise = false) {
  const result = await send('Runtime.evaluate', {
    expression, awaitPromise, returnByValue: true,
  }, sessionId);
  if (result.exceptionDetails) {
    throw new Error('page exception: ' +
      (result.exceptionDetails.exception?.description ||
       result.exceptionDetails.text));
  }
  return result.result.value;
}
async function waitFor(expression, timeoutMs = 120000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await evaluate(`!!(${expression})`)) return true;
    await sleep(500);
  }
  throw new Error(`timeout waiting for: ${expression}`);
}
async function screenshot(name) {
  const { data } = await send('Page.captureScreenshot',
    { format: 'png' }, sessionId);
  const dir = WRITE_SHOTS ? join(ROOT, 'docs/screenshots') : '/tmp';
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, Buffer.from(data, 'base64'));
  console.log(`screenshot ${path} (${Math.round(data.length * 0.75 / 1024)} KiB)`);
  return path;
}
let failures = 0;
const check = (name, value) => {
  if (!value) failures++;
  console.log(`${value ? 'PASS' : 'FAIL'}  ${name}` +
    (typeof value === 'object' ? `  ${JSON.stringify(value)}` : ''));
};

try {
  await navigate(`${base}/studio.html?simTime=2&profile=low`);
  await waitFor('window.__studio && window.__studio.stats');
  await sleep(2500);
  const stats = await evaluate('window.__studio.stats');
  check('studio renders', stats.drawCalls > 20);
  console.log('stats', JSON.stringify({
    drawCalls: stats.drawCalls, triangles: stats.triangles,
    textureBytes: stats.textureBytes,
  }));

  if (PHASE === 'before') {
    await screenshot('studio-before-wave4.png');
  } else {
    const ui = await evaluate(`(() => {
      const q = (s) => document.querySelector(s);
      const qa = (s) => [...document.querySelectorAll(s)];
      return {
        graphite: getComputedStyle(document.body)
          .getPropertyValue('--bg').trim(),
        splitters: qa('.splitter').length,
        dockTabs: qa('[data-dock-tab]').map((b) => b.dataset.dockTab),
        hierarchyRows: qa('#hierarchy .hrow').length,
        twisties: qa('#hierarchy .twisty').length,
        assetThumbs: qa('#prefabs canvas.thumb').length,
        statusBar: !!q('#status-bar'),
        rigSliders: qa('#rig-editor input[type=range]').length,
        clipOptions: qa('#anim-clip option').length,
        shortcutsButton: !!q('#btn-shortcuts'),
        layout: window.__studio.layout,
      };
    })()`);
    console.log('ui', JSON.stringify(ui));
    check('graphite theme applied', ui.graphite === '#17181c');
    check('resizable splitters present', ui.splitters >= 3);
    check('bottom dock tabs', ui.dockTabs.length >= 4);
    check('hierarchy rows + twisties',
      ui.hierarchyRows > 20 && ui.twisties > 5);
    check('asset thumbnails drawn', ui.assetThumbs >= 14);
    check('status bar present', ui.statusBar);
    check('rig editor sliders', ui.rigSliders >= 8);
    check('timeline clip options', ui.clipOptions >= 5);
    await screenshot('studio-wave4.png');

    // Hierarchy collapse + category filter actually change the row set.
    const hier = await evaluate(`(() => {
      const before = document.querySelectorAll('#hierarchy .hrow').length;
      document.querySelector('#btn-collapse-all').click();
      const collapsed =
        document.querySelectorAll('#hierarchy .hrow').length;
      document.querySelector('#btn-expand-all').click();
      const expanded =
        document.querySelectorAll('#hierarchy .hrow').length;
      const filter = document.querySelector('#hierarchy-filter');
      filter.value = 'character';
      filter.dispatchEvent(new Event('change', { bubbles: true }));
      const filtered =
        document.querySelectorAll('#hierarchy .hrow').length;
      filter.value = 'all';
      filter.dispatchEvent(new Event('change', { bubbles: true }));
      return { before, collapsed, expanded, filtered };
    })()`);
    console.log('hierarchy', JSON.stringify(hier));
    check('collapse-all shrinks hierarchy',
      hier.collapsed < hier.before && hier.expanded >= hier.before);
    check('category filter narrows hierarchy',
      hier.filtered > 0 && hier.filtered < hier.before);

    // Context menu opens with wired actions; shortcuts dialog lists keys.
    const menus = await evaluate(`(() => {
      const row = document.querySelector('#hierarchy .hrow');
      row.dispatchEvent(new MouseEvent('contextmenu',
        { bubbles: true, clientX: 120, clientY: 200 }));
      const menu = document.querySelector('#context-menu');
      const items = [...menu.querySelectorAll('button')]
        .map((b) => b.textContent.trim());
      const menuVisible = !menu.hidden && items.length >= 5;
      document.body.dispatchEvent(new MouseEvent('pointerdown',
        { bubbles: true }));
      document.querySelector('#btn-shortcuts').click();
      const dialog = document.querySelector('#shortcuts-dialog');
      const shortcutRows = dialog.querySelectorAll('tr').length;
      const dialogVisible = !dialog.hidden;
      document.querySelector('#btn-shortcuts-close').click();
      return { items, menuVisible, shortcutRows, dialogVisible,
        dialogClosed: dialog.hidden };
    })()`);
    console.log('menus', JSON.stringify(menus));
    check('context menu with actions', menus.menuVisible);
    check('shortcuts dialog documented',
      menus.dialogVisible && menus.shortcutRows >= 12 && menus.dialogClosed);

    // Gizmo: select an entity, handles exist for each tool; drag X handle.
    const gizmo = await evaluate(`(() => {
      window.__studio.selectByName('core');
      const tools = {};
      for (const tool of ['translate', 'rotate', 'scale']) {
        window.__studio.setTool(tool);
        tools[tool] = window.__studio.gizmoHandles().length;
      }
      window.__studio.setTool('translate');
      return { tools, selected: window.__studio.selected?.name };
    })()`);
    console.log('gizmo', JSON.stringify(gizmo));
    check('gizmo handles per tool',
      gizmo.tools.translate >= 4 && gizmo.tools.rotate >= 3 &&
      gizmo.tools.scale >= 4);
    await screenshot('studio-wave4-gizmo.png');

    // Rig editor: changing a proportion rebuilds the figure live.
    const rig = await evaluate(`(() => {
      const before = window.__studio.rigState();
      window.__studio.setRigField('bulk', 1.45);
      const after = window.__studio.rigState();
      window.__studio.undo();
      const undone = window.__studio.rigState();
      return { before, after, undone };
    })()`);
    console.log('rig', JSON.stringify(rig));
    check('rig edit applies + undo restores',
      rig.after.rig.bulk === 1.45 && rig.undone.rig.bulk === rig.before.rig.bulk);

    // Timeline: scrub a character clip, play advances time.
    const timeline = await evaluate(`(async () => {
      window.__studio.setClip('attack');
      window.__studio.scrubTimeline(0.5);
      const scrubbed = window.__studio.timelineState();
      window.__studio.playTimeline(true);
      for (let i = 0; i < 60 &&
           window.__studio.timelineState().time ===
             scrubbed.time; i++) {
        await new Promise((r) => setTimeout(r, 500));
      }
      const played = window.__studio.timelineState();
      window.__studio.playTimeline(false);
      return { scrubbed, played };
    })()`, true);
    console.log('timeline', JSON.stringify(timeline));
    check('timeline scrub + play',
      Math.abs(timeline.scrubbed.time - 0.31) < 0.05 &&
      timeline.played.time !== timeline.scrubbed.time);

    // Project management: save registers a recent; error surface works.
    const project = await evaluate(`(() => {
      window.__studio.saveProject('Wave4 Check');
      const recents = window.__studio.recents();
      window.__studio.reportError('wave4 probe error');
      const problems = window.__studio.problems();
      return { recents: recents.map((r) => r.name),
        problems: problems.map((p) => p.message),
        dirty: window.__studio.dirty };
    })()`);
    console.log('project', JSON.stringify(project));
    check('save registers recent + clears dirty',
      project.recents.includes('Wave4 Check') && project.dirty === false);
    check('error surface records problems',
      project.problems.includes('wave4 probe error'));

    // Layout persistence: resize left panel, reload state from storage.
    const layout = await evaluate(`(() => {
      window.__studio.setLayout({ leftWidth: 340, bottomHeight: 240,
        bottomTab: 'telemetry' });
      const stored = JSON.parse(
        localStorage.getItem('trigame-studio-layout-v1'));
      return { stored, applied: window.__studio.layout };
    })()`);
    console.log('layout', JSON.stringify(layout));
    check('layout persists to localStorage',
      layout.stored.leftWidth === 340 && layout.applied.bottomTab === 'telemetry');
    await sleep(4000);
    const telemetry = await evaluate(`({
      gridText: document.querySelector('#telemetry-grid').textContent,
      status: document.querySelector('#status-telemetry').textContent,
    })`);
    console.log('telemetry', JSON.stringify(telemetry));
    check('telemetry pane + status populated',
      /Draw calls/.test(telemetry.gridText) &&
      /fps/.test(telemetry.status));
    await screenshot('studio-wave4-telemetry.png');

    // Responsive: narrow viewport keeps viewport + toolbar usable.
    await send('Emulation.setDeviceMetricsOverride',
      { width: 760, height: 900, deviceScaleFactor: 1, mobile: false },
      sessionId);
    await sleep(1500);
    const narrow = await evaluate(`(() => {
      const gl = document.querySelector('#gl').getBoundingClientRect();
      return { glWidth: gl.width, glHeight: gl.height,
        toolbar: !!document.querySelector('#toolbar') };
    })()`);
    console.log('narrow', JSON.stringify(narrow));
    check('responsive viewport survives narrow width',
      narrow.glWidth > 200 && narrow.glHeight > 200);
    await screenshot('studio-wave4-narrow.png');
  }
} finally {
  ws.close();
  chrome.kill();
  server.close();
}
console.log(failures ? `${failures} FAILURE(S)` : 'ALL BROWSER CHECKS PASSED');
process.exit(failures ? 1 : 0);
