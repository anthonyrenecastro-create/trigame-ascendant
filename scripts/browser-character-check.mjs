// Headless browser verification for the Wave 3 character system.
//
// Serves web/ locally, drives headless Chromium (SwiftShader software GL)
// over CDP, and checks: Material Laboratory character showcase renders
// (including GPU-skinned draws), Sanctum characters render in dialogue
// and orbit views, Studio renders and can spawn a GPU-skinned character
// live. Screenshots go to docs/screenshots/ with --screenshots, else /tmp.
//
// SwiftShader verifies correctness, not real-GPU performance.
//
// Usage: node scripts/browser-character-check.mjs [--screenshots]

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

const debugPort = 21000 + Math.floor(Math.random() * 2000);
const chrome = spawn(chromeBin, [
  '--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  `--remote-debugging-port=${debugPort}`, '--window-size=1280,800',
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
  if (runPhase('lab')) {
  // Material Laboratory character showcase.
  await navigate(`${base}/material-lab.html?orbit=0&quality=low`);
  await waitFor('window.__materialLab && window.__materialLab.stats');
  await waitFor(
    'window.__materialLab.renderer.textureStats().pending === 0', 240000);
  await sleep(2500);
  const lab = await evaluate(`({
    stats: window.__materialLab.stats,
    entities: window.__materialLab.world.entities.size,
    glError: window.__materialLab.renderer.gl.getError(),
  })`);
  check('material-lab characters render', lab.stats.drawCalls > 20 &&
    lab.stats.triangles > 5000);
  check('material-lab GPU-skinned draws present', lab.stats.skinnedDraws > 0);
  check('material-lab no GL error', lab.glError === 0);
  console.log('lab stats', JSON.stringify(lab.stats));
  await screenshot('material-lab-characters.png');
  }

  if (runPhase('sanctum')) {
  // Sanctum dialogue view (Warden talk + avatar interact).
  await navigate(`${base}/index.html?mode=tp&scene=dialogue&simTime=3&profile=low`);
  await waitFor('window.__trigame && window.__trigame.stats');
  await sleep(3000);
  const sanctum = await evaluate(`({
    stats: window.__trigame.stats,
    entities: window.__trigame.entityCount,
    wardenTalking: !!window.__trigame.sim.wardenTalking,
    figures: window.__trigame.sim.figures.map((f) => f.name),
    glError: window.__trigame.renderer.gl.getError(),
  })`);
  check('sanctum characters render', sanctum.stats.drawCalls > 20 &&
    sanctum.entities > 800);
  check('warden dialogue talk active', sanctum.wardenTalking === true);
  check('sanctum no GL error', sanctum.glError === 0);
  console.log('sanctum', JSON.stringify(sanctum));
  await screenshot('sanctum-characters.png');
  }

  if (runPhase('orbit')) {
  // Sanctum orbit view.
  await navigate(`${base}/index.html?mode=orbit&simTime=4&profile=low`);
  await waitFor('window.__trigame && window.__trigame.stats');
  await sleep(2500);
  await screenshot('sanctum-orbit-characters.png');
  }

  if (runPhase('studio')) {
  // Studio: render + live-spawn a GPU-skinned character.
  await navigate(`${base}/studio.html?simTime=2`);
  await waitFor('window.__studio && window.__studio.stats');
  await sleep(2000);
  await evaluate(`(async () => {
    const chars = await import('/engine/characters.js');
    const controller = chars.buildSkinnedCharacter(window.__studio.world, {
      name: 'browser-check-skinned',
      rig: chars.characterRigPreset('sentinel'),
      position: [0, 1, 2], yaw: Math.PI,
    });
    controller.update(0.4, { speed: 3.5 });
    window.__browserCheckSkinned = controller;
    return true;
  })()`, true);
  // SwiftShader frames are slow; wait for a frame that includes the spawn.
  await waitFor('window.__studio.stats.skinnedDraws > 0', 60000);
  const studio = await evaluate(`({
    stats: window.__studio.stats,
    entities: window.__studio.entityCount,
  })`);
  const debug = await evaluate(`(() => {
    const root = [...window.__studio.world.entities.values()]
      .find((e) => e.name === 'browser-check-skinned');
    if (!root) return { found: false };
    const mesh = root.children[0];
    return { found: true, position: root.position, visible: root.visible,
      meshVisible: mesh?.visible, hasSkin: !!mesh?.skin,
      jointMatrices: mesh?.skin?.jointMatrices?.length ?? null,
      geometryJoints: mesh?.geometry?.joints?.length ?? null,
      worldPosition: mesh?.worldPosition ?? null,
      bounds: mesh?.geometry?.bounds ?? null };
  })()`);
  console.log('studio skinned debug', JSON.stringify(debug));
  check('studio renders with characters', studio.stats.drawCalls > 20);
  check('studio GPU-skinned character draws', studio.stats.skinnedDraws > 0);
  console.log('studio', JSON.stringify(studio));
  await screenshot('studio-characters.png');
  }
} finally {
  ws.close();
  chrome.kill();
  server.close();
}
console.log(failures ? `${failures} FAILURES` : 'ALL BROWSER CHECKS PASSED');
process.exit(failures ? 1 : 0);
