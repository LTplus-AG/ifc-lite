/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compares two finished viewer builds for #14934: pictures of the same model from the same camera, load time,
 * and whole-frame time while orbiting. Serves the builds itself; builds and downloads nothing. Run from a
 * checkout whose node_modules holds @playwright/test, on a machine with Chrome.
 *
 *   node order.mjs --main <build folder> --change <build folder> --out <new folder> --pictures <a.ifc,b.ifc>
 *     --timed <c.ifc> [--pairs 5] [--frames 200] [--channel chrome] [--dry]
 *
 * --dry: software rendering, for a machine without a graphics card. Its times never count.
 *
 * Exit 0 only if WebGPU was there, every picture and every frame was measured, and no page, console or graphics
 * error came. A real run must also have run the new shader on the card (never in the old build), and fails
 * when the medians are further apart than runs of one build are among themselves.
 */

import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { loadavg } from 'node:os';
import { basename, extname, join, normalize, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values: arg } = parseArgs({ options: { main: { type: 'string' }, change: { type: 'string' }, out: { type: 'string' }, pictures: { type: 'string' }, timed: { type: 'string' },
  pairs: { type: 'string', default: '5' }, frames: { type: 'string', default: '200' }, channel: { type: 'string', default: 'chrome' }, dry: { type: 'boolean', default: false } } });
for (const name of ['main', 'change', 'out', 'pictures', 'timed']) if (!arg[name]) throw new Error(`--${name} is missing`);
const PAIRS = Number(arg.pairs), FRAMES = Number(arg.frames), OUT = resolve(arg.out), PICTURES = arg.pictures.split(',').map((file) => resolve(file)), TIMED = resolve(arg.timed);
if (!Number.isInteger(PAIRS) || PAIRS < 1 || !Number.isInteger(FRAMES) || FRAMES < 1) throw new Error('--pairs and --frames are whole numbers from 1');
for (const file of [...PICTURES, TIMED]) if (!existsSync(file)) throw new Error(`no model at ${file}`);
if (existsSync(OUT) && readdirSync(OUT).length > 0) throw new Error(`${OUT} is not empty`);
mkdirSync(OUT, { recursive: true });
const { chromium } = createRequire(join(process.cwd(), 'package.json'))('@playwright/test');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const serve = (folder) => new Promise((done) => {
  const dist = resolve(folder);
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`no index.html in ${dist}`);
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    let file = join(dist, path);
    if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) { if (extname(path)) { res.writeHead(404).end(); return; } file = join(dist, 'index.html'); }
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless', 'Cache-Control': 'no-store' });
    createReadStream(file).pipe(res);
  }).listen(0, '127.0.0.1', () => done({ url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() }));
});

/** Runs before the app: counts the new shader's passes, notes when the card is done with what was submitted, records what the device reports. */
const watch = () => {
  const seen = (globalThis.__order_watch__ = { passes: 0, dispatches: 0, errors: [], timing: false, burst: null });
  if (!('gpu' in navigator) || typeof GPUAdapter === 'undefined') return;
  const begin = GPUCommandEncoder.prototype.beginComputePass;
  GPUCommandEncoder.prototype.beginComputePass = function (desc) {
    const pass = begin.call(this, desc);
    if (desc?.label === 'index-order-pass') { seen.passes++; const run = pass.dispatchWorkgroups; pass.dispatchWorkgroups = function (...size) { seen.dispatches++; return run.apply(this, size); }; }
    return pass;
  };
  const submit = GPUQueue.prototype.submit;
  GPUQueue.prototype.submit = function (commands) {
    submit.call(this, commands);
    if (!seen.timing || seen.burst?.open) return;
    // One frame may submit more than once: waited for together, after the last.
    const burst = (seen.burst = { open: true, ms: null }), start = performance.now();
    queueMicrotask(() => { burst.open = false; this.onSubmittedWorkDone().then(() => { burst.ms = performance.now() - start; }, (e) => seen.errors.push(String(e))); });
  };
  const request = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (desc) {
    const device = await request.call(this, desc);
    device.addEventListener('uncapturederror', (e) => seen.errors.push(String(e.error?.message ?? e.error)));
    device.lost.then((info) => { if (info.reason !== 'destroyed') seen.errors.push(`device lost: ${info.message}`); });
    return device;
  };
};

const SOFTWARE = ['--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--disable-vulkan-surface'];
const WAIT = arg.dry ? 900_000 : 300_000;
const errors = [], rows = [], taken = { main: 0, change: 0 };
const servers = { main: await serve(arg.main), change: await serve(arg.change) };
const browser = await chromium.launch({ channel: arg.channel, headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-gpu', ...(arg.dry ? SOFTWARE : [])] });

const frames = (page, n) => page.evaluate((count) => new Promise((done) => { let i = 0; const tick = () => (++i >= count ? done() : requestAnimationFrame(tick)); requestAnimationFrame(tick); }), n);
const pose = (page, set) => page.evaluate((p) => globalThis.__ifc_lite_geometry_backing__({ action: 'camera-for-test', ...(p ? { pose: p } : {}) }), set);

/** Load `file` in a fresh profile, so nothing is read from a stored copy. */
const open = async (label, file) => {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: 'en-US' })).newPage(), name = basename(file);
  page.on('pageerror', (e) => errors.push(`${label} ${name} PAGE ${String(e).slice(0, 300)}`));
  page.on('console', (m) => { if (m.type() === 'error' || (m.type() === 'warning' && /wgsl|webgpu|GPU(Device|Buffer|Texture|Validation)|invalid/i.test(m.text()))) errors.push(`${label} ${name} CONSOLE ${m.type()} ${m.text().slice(0, 300)}`); });
  await page.addInitScript(watch);
  await page.goto(servers[label].url);
  const adapter = await page.evaluate(async () => { const a = await navigator.gpu?.requestAdapter(); return a ? { vendor: a.info?.vendor, architecture: a.info?.architecture, description: a.info?.description } : null; });
  if (!adapter) throw new Error('WebGPU is missing: the browser gives no adapter');
  await page.waitForFunction(() => Boolean(globalThis.__ifc_lite_viewer_store__), null, { timeout: 60_000 });
  await page.evaluate(() => { const t = (globalThis.__order_time__ = {}); document.querySelector('#file-input-open').addEventListener('change', () => { t.start = performance.now();
    const tick = () => { const s = globalThis.__ifc_lite_viewer_store__.getState(); if (!s.loading && !s.geometryStreamingActive && s.models.size === 1 && globalThis.__ifc_lite_scene_settled__?.()) t.end = performance.now(); else setTimeout(tick, 5); }; tick(); }, { capture: true, once: true }); });
  await page.locator('#file-input-open').setInputFiles(file);
  await page.waitForFunction(() => globalThis.__order_time__.end !== undefined, null, { timeout: WAIT, polling: 200 });
  const ms = await page.evaluate(() => globalThis.__order_time__.end - globalThis.__order_time__.start);
  await frames(page, 60);
  return { page, ms, adapter };
};

const report = async (page, label, name) => {
  const { passes, dispatches, errors: gpu } = await page.evaluate(() => { const { passes, dispatches, errors } = globalThis.__order_watch__; return { passes, dispatches, errors }; });
  for (const text of gpu) errors.push(`${label} ${name} DEVICE ${text.slice(0, 300)}`);
  taken[label] += dispatches;
  return { passes, dispatches };
};

/** The button that orbits: found by whether the camera moves, not assumed. Leaves it held down. */
const grab = async (page) => {
  const box = await page.locator('canvas').first().boundingBox();
  if (!box) throw new Error('no canvas to orbit in');
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  for (const button of ['left', 'middle', 'right']) {
    const before = JSON.stringify(await pose(page));
    await page.mouse.move(x, y); await page.mouse.down({ button });
    await page.mouse.move(x + 40, y + 5, { steps: 4 }); await frames(page, 10);
    if (JSON.stringify(await pose(page)) !== before) return { x, y, button };
    await page.mouse.up({ button });
  }
  throw new Error('no frame was measured: no mouse button orbits the camera');
};

/** `FRAMES` frames drawn while the mouse orbits: the page's own work for each plus the time until the card is done. */
const orbit = async (page) => {
  const { x, y, button } = await grab(page);
  await page.evaluate((count) => {
    const seen = globalThis.__order_watch__, out = (globalThis.__order_frames__ = []); let last = globalThis.__ifc_lite_render_frame__()?.timestamp;
    seen.burst = null; seen.timing = true;
    const tick = () => { // on every screen refresh, after or before the app's own; each drawn frame is taken once
      const stats = globalThis.__ifc_lite_render_frame__();
      if (stats && stats.timestamp !== last && seen.burst) { last = stats.timestamp; out.push({ cpu: stats.cpuMs, draws: stats.drawCalls, burst: seen.burst }); seen.burst = null; }
      if (out.length < count) requestAnimationFrame(tick); else seen.timing = false;
    };
    requestAnimationFrame(tick);
  }, FRAMES);
  const until = Date.now() + WAIT;
  for (let i = 1; ; i++) { // a full turn of the mouse every 120 steps
    await page.mouse.move(x + 40 * Math.cos(i * Math.PI / 60) + i % 2, y + 25 * Math.sin(i * Math.PI / 60));
    if (i % 10 === 0 && await page.evaluate((n) => { const f = globalThis.__order_frames__; return f.length >= n && f.every((one) => one.burst.ms !== null); }, FRAMES)) break;
    if (Date.now() > until) break;
    await page.waitForTimeout(16);
  }
  await page.mouse.up({ button });
  const list = await page.evaluate(() => globalThis.__order_frames__.map(({ cpu, draws, burst }) => ({ cpu, draws, card: burst.ms })));
  const good = list.filter((f) => f.draws > 0 && Number.isFinite(f.cpu) && f.cpu >= 0 && Number.isFinite(f.card) && f.card > 0);
  if (good.length !== FRAMES) throw new Error(`measured ${good.length} of ${FRAMES} frames (${list.length} seen)`);
  return good.map((f) => ({ ...f, whole: f.cpu + f.card }));
};

const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
let apart = false;
try {
  console.log(arg.dry ? 'DRY RUN with software rendering: its times do not count' : 'real run', '| load average', loadavg().map((v) => v.toFixed(1)).join(' '));
  for (const file of PICTURES) {
    let camera;
    for (const [label, tag] of [['main', 'main'], ['main', 'main-again'], ['change', 'change'], ['change', 'change-again']]) {
      const { page, adapter } = await open(label, file);
      if (camera) await pose(page, camera); else { [camera] = await pose(page); console.log('adapter', JSON.stringify(adapter)); }
      const url = await page.evaluate(() => globalThis.__ifc_lite_capture_color_frame__());
      if (typeof url !== 'string' && !url) throw new Error(`no picture of ${basename(file)}`);
      const bytes = typeof url === 'string' ? Buffer.from(url.split(',').pop(), 'base64') : Buffer.from(Object.values(url));
      if (bytes.length < 1000) throw new Error(`the picture of ${basename(file)} is empty (${bytes.length} bytes)`);
      writeFileSync(join(OUT, `${basename(file, '.ifc')}-${tag}.png`), bytes);
      console.log('picture', basename(file), tag, bytes.length, 'bytes, new shader', JSON.stringify(await report(page, label, basename(file))));
      await page.context().close();
    }
  }
  for (let pair = 0; pair < PAIRS; pair++) for (const label of pair % 2 ? ['change', 'main'] : ['main', 'change']) {
    const load = loadavg()[0], { page, ms } = await open(label, TIMED), list = await orbit(page), of = (key) => list.map((f) => f[key]);
    rows.push({ label, pair, load, ms, whole: median(of('whole')), cpu: median(of('cpu')), card: median(of('card')), draws: median(of('draws')), frames: list.length, ...await report(page, label, basename(TIMED)) });
    console.log(JSON.stringify(rows.at(-1))); await page.context().close();
  }
  for (const key of ['ms', 'whole', 'cpu', 'card']) {
    const of = (label) => rows.filter((r) => r.label === label).map((r) => r[key]), a = of('main'), b = of('change'), spread = Math.max(...[a, b].map((l) => Math.max(...l) - Math.min(...l)));
    const text = (l) => `${median(l).toFixed(2)} (${Math.min(...l).toFixed(2)}..${Math.max(...l).toFixed(2)})`, inside = Math.abs(median(a) - median(b)) <= spread;
    if (!inside && (key === 'ms' || key === 'whole')) apart = true;
    console.log(`${key === 'ms' ? 'load' : key} ms: main ${text(a)}, change ${text(b)}${PAIRS > 1 ? inside ? ', apart no more than runs of one build' : ', FURTHER APART than runs of one build' : ''}`);
  }
} catch (error) {
  errors.push(`STOPPED ${error?.stack ?? error}`);
} finally {
  writeFileSync(join(OUT, 'rows.json'), JSON.stringify({ dry: arg.dry, rows, taken, errors }, null, 1));
  await browser.close();
  for (const server of Object.values(servers)) server.close();
}
const unique = [...new Set(errors)];
console.log(unique.length ? `ERRORS ${errors.length}\n${unique.join('\n')}` : 'no page, console or graphics error');
console.log(taken.change > 0 ? `the new shader ran: ${taken.change} dispatches` : 'the new shader never ran: this run proves nothing about it', '| main:', taken.main, '(must be 0)');
const failed = errors.length > 0 || taken.main > 0 || (!arg.dry && (taken.change === 0 || (PAIRS > 1 && apart)));
console.log(failed ? 'FAILED' : 'OK');
process.exit(failed ? 1 : 0);
