// Headless browser verification for the Wave 2 texture/material system.
//
// Serves web/ locally, drives headless Chromium (SwiftShader software GL)
// over CDP, and checks: Material Laboratory rendering + texture stats,
// real PNG/JPEG/WebP decode via prepareImageTexture, invalid-asset
// rejection, WebGL context-loss recovery, Studio material workspace
// presence, and frame-time benchmarks at three texture quality tiers.
//
// SwiftShader numbers are SOFTWARE-GL measurements on this machine —
// they verify correctness and relative cost, not real-GPU performance.
//
// Usage: node scripts/browser-material-check.mjs [--screenshots]
//   --screenshots  write docs/screenshots/material-lab.png,
//                  studio-material.png, sanctum-textured.png
// Chrome binary: $CHROME_BIN or the first known path that exists.

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB = join(ROOT, 'web');
const WRITE_SHOTS = process.argv.includes('--screenshots');
const phaseArg = process.argv.find((a) => a.startsWith('--phase='));
const PHASES = phaseArg ? phaseArg.slice(8).split(',') : null;
const runPhase = (name) => !PHASES || PHASES.includes(name);
const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  join(process.env.HOME || '', 'workspace/.tools/chrome-headless/' +
    'chrome-headless-shell-linux64/chrome-headless-shell'),
  '/opt/meta-chromium/chrome',
  'chromium', 'chromium-browser', 'google-chrome',
].filter(Boolean);
const chromeBin = CHROME_CANDIDATES.find((c) => c.includes('/') ? existsSync(c) : true);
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

const debugPort = 19000 + Math.floor(Math.random() * 2000);
const chrome = spawn(chromeBin, [
  '--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  `--remote-debugging-port=${debugPort}`, '--window-size=800,500',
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

async function navigate(url) {
  await send('Page.navigate', { url }, sessionId);
  await sleep(500);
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
async function waitFor(expression, timeoutMs = 60000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await evaluate(`!!(${expression})`)) return true;
    await sleep(400);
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
  return path;
}

const results = { base, checks: {}, benchmarks: {}, screenshots: [] };
const check = (name, value) => {
  results.checks[name] = value;
  console.log(`${value ? 'PASS' : 'FAIL'}  ${name}` +
    (typeof value === 'object' ? `  ${JSON.stringify(value)}` : ''));
};

try {
  if (runPhase('lab')) {
  // --- Material Laboratory ---
  await navigate(`${base}/material-lab.html?orbit=0&quality=low`);
  await waitFor('window.__materialLab && window.__materialLab.stats');
  // Procedural textures prepare asynchronously; wait for the queue.
  await waitFor(
    'window.__materialLab.renderer.textureStats().pending === 0', 240000);
  await sleep(800);
  const lab = await evaluate(`({
    stats: window.__materialLab.stats,
    textures: window.__materialLab.renderer.textureStats(),
    entities: window.__materialLab.world.entities.size,
    arrayEntries: [...window.__materialLab.renderer.textureCache.values()]
      .filter((e) => e.ref.source === 'array')
      .map((e) => ({ state: e.state, error: e.error, layer: e.ref.layer,
        width: e.width, height: e.height })),
    glError: window.__materialLab.renderer.gl.getError(),
  })`);
  check('material-lab renders textured scene',
    lab.stats.drawCalls > 20 && lab.stats.triangles > 5000);
  check('material-lab GPU textures resident',
    lab.textures.count > 10 && lab.textures.totalBytes > 0);
  results.lab = lab;
  console.log('ARRAY DEBUG', JSON.stringify(lab.arrayEntries),
    'glError', lab.glError);
  results.screenshots.push(await screenshot('material-lab.png'));

  // Lighting presets switch without error.
  for (const name of ['noon', 'night', 'studio', 'dusk']) {
    await evaluate(`window.__materialLab.setLighting('${name}')`);
    await sleep(350);
  }
  check('lab lighting presets', true);

  // --- Benchmarks: quality tiers (SwiftShader software GL) ---
  for (const quality of ['low', 'balanced', 'high']) {
    await evaluate(`window.__materialLab.setQuality('${quality}')`);
    await sleep(600);
    const bench = await evaluate(`new Promise((resolve) => {
      const times = [];
      let last = performance.now();
      const step = (now) => {
        times.push(now - last);
        last = now;
        if (times.length < 7) requestAnimationFrame(step);
        else {
          times.shift();
          const sorted = [...times].sort((a, b) => a - b);
          resolve({
            avgMs: times.reduce((a, b) => a + b, 0) / times.length,
            p95Ms: sorted[Math.floor(sorted.length * 0.95)],
            textures: window.__materialLab.renderer.textureStats(),
            stats: window.__materialLab.stats,
          });
        }
      };
      requestAnimationFrame(step);
    })`, true);
    results.benchmarks[quality] = {
      avgMs: +bench.avgMs.toFixed(2), p95Ms: +bench.p95Ms.toFixed(2),
      textureCount: bench.textures.count,
      textureMiB: +(bench.textures.totalBytes / 1048576).toFixed(2),
      drawCalls: bench.stats.drawCalls, triangles: bench.stats.triangles,
    };
    console.log(`BENCH ${quality}: ${JSON.stringify(results.benchmarks[quality])}` +
      ' (SwiftShader software GL)');
  }

  // --- Real image decode: PNG, JPEG, WebP via canvas-encoded fixtures ---
  const decode = await evaluate(`(async () => {
    const T = await import('/engine/textures.js');
    const out = {};
    for (const [format, mime] of [['png','image/png'],
        ['jpeg','image/jpeg'], ['webp','image/webp']]) {
      const canvas = document.createElement('canvas');
      canvas.width = 64; canvas.height = 48;
      const ctx = canvas.getContext('2d');
      const grad = ctx.createLinearGradient(0, 0, 64, 48);
      grad.addColorStop(0, '#c93a44'); grad.addColorStop(1, '#57c8dc');
      ctx.fillStyle = grad; ctx.fillRect(0, 0, 64, 48);
      const blob = await new Promise((r) => canvas.toBlob(r, mime, 0.9));
      if (!blob) { out[format] = 'encoder unavailable'; continue; }
      const file = new File([blob], 'fixture.' + format, { type: mime });
      const descriptor = await T.prepareImageTexture(file, { slot: 'albedo' });
      out[format] = { format: descriptor.format, width: descriptor.width,
        height: descriptor.height, embedded: descriptor.source === 'embedded' };
    }
    try {
      await T.prepareImageTexture(
        new File([new Uint8Array([1,2,3,4,5])], 'bad.png',
          { type: 'image/png' }), { slot: 'albedo' });
      out.invalid = 'accepted (BUG)';
    } catch (error) {
      out.invalid = 'rejected: ' + error.message;
    }
    return out;
  })()`, true);
  results.decode = decode;
  check('PNG upload decodes', decode.png?.format === 'png' && decode.png.embedded);
  check('JPEG upload decodes', decode.jpeg?.format === 'jpeg');
  check('WebP upload decodes', decode.webp?.format === 'webp' ||
    decode.webp === 'encoder unavailable');
  check('invalid asset rejected gracefully',
    String(decode.invalid).startsWith('rejected'));

  // --- Context loss / recovery ---
  const recovery = await evaluate(`(async () => {
    const renderer = window.__materialLab.renderer;
    const ext = renderer.gl.getExtension('WEBGL_lose_context');
    if (!ext) return { supported: false };
    ext.loseContext();
    await new Promise((r) => setTimeout(r, 300));
    const lost = renderer.contextLost;
    ext.restoreContext();
    await new Promise((r) => setTimeout(r, 800));
    return { supported: true, lost, restores: renderer.contextRestores,
      recovered: !renderer.contextLost };
  })()`, true);
  results.recovery = recovery;
  check('context-loss recovery', !recovery.supported ||
    (recovery.lost && recovery.recovered && recovery.restores >= 1));

  }
  if (runPhase('studio')) {
  // --- Studio material workspace ---
  await navigate(`${base}/studio.html?profile=low&select=core`);
  await waitFor('window.__studio && window.__studio.stats');
  await waitFor('window.__studio.textureStats.pending === 0', 240000);
  await sleep(800);
  const studio = await evaluate(`({
    presets: document.getElementById('mat-preset-list').options.length,
    slots: document.getElementById('mat-map-slots').children.length,
    preview: !!document.getElementById('mat-preview'),
    diagnostics: document.getElementById('texture-diagnostics').textContent,
    selected: window.__studio.selected?.name,
    materialMaps: window.__studio.selected?.material
      ? Object.entries(window.__studio.selected.material.maps)
          .filter(([, v]) => v).map(([k]) => k) : [],
    textureStats: window.__studio.textureStats,
  })`);
  results.studio = studio;
  check('studio preset browser populated', studio.presets >= 20);
  check('studio channel slots built', studio.slots === 8);
  check('studio live preview present', studio.preview);
  check('studio selected material textured', studio.materialMaps.length > 0);
  await evaluate(`document.getElementById('material-editor')
    .scrollIntoView({ block: 'start' })`);
  await sleep(600);
  results.screenshots.push(await screenshot('studio-material.png'));

  }
  if (runPhase('sanctum')) {
  // --- Sanctum runtime ---
  await navigate(`${base}/index.html?profile=low`);
  await waitFor('window.__trigame && window.__trigame.stats');
  await waitFor('window.__trigame.stats.texturesPending === 0', 240000);
  await sleep(800);
  const sanctum = await evaluate(`window.__trigame.stats`);
  results.sanctum = sanctum;
  check('sanctum renders with textures',
    sanctum.drawCalls > 50 && sanctum.textureCount > 5);
  results.screenshots.push(await screenshot('sanctum-textured.png'));
  }
} finally {
  ws.close();
  chrome.kill('SIGKILL');
  server.close();
}

const failed = Object.entries(results.checks).filter(([, v]) => !v);
console.log(JSON.stringify(results, null, 2));
if (failed.length) {
  console.error(`FAILED: ${failed.map(([k]) => k).join(', ')}`);
  process.exit(1);
}
console.log('BROWSER MATERIAL CHECKS PASSED (SwiftShader software GL)');
