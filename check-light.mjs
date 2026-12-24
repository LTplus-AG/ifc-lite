// Real-browser check: a model opened again from the browser's stored copy has the same daylight and the same Trace picture as on its first opening.
//
//   node check-light.mjs --dist <built viewer folder> --repo <folder with node_modules> --out <new or empty folder> [options]
//
// --repo is a checkout, or any folder whose node_modules has @playwright/test or playwright-core. The viewer folder is served by the script itself.
// Every step prints one line, PASS or FAIL; a step that could not be measured is a FAIL. Exit code: 0 all passed, 1 a step failed, 2 wrong use.
// Afterwards --out holds all pictures, index.html (side by side with a difference picture) and result.json.
//
//   --model house          house: ordinary shapes only, seen from outside and from inside. It is in _fixtures of every viewer build.
//                          office: ordinary and repeated (instanced) shapes, seen from above. A public test model of the repo: taken from
//                          --fixtures or from tests/models of --repo, otherwise downloaded from the repo's release; its checksum must fit.
//   --fixtures <folder>    where the test models are, laid out as in tests/models
//   --label before         a name for this build; its pictures begin with it
//   --expect different     for a build WITHOUT the fix: daylight and Trace of the reopened model must be judged different
//   --quality high         draft, standard, high or final
//   --channel chrome       browser channel of Playwright
//   --executable <path>    a browser of your own instead of a channel
//   --headless             without a window
//   --chrome-args="…"      more arguments for the browser, separated by spaces
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { serve } from './serve.mjs';

const { values: opt } = parseArgs({ options: {
  dist: { type: 'string' }, model: { type: 'string', default: 'house' }, fixtures: { type: 'string' }, label: { type: 'string', default: '' }, repo: { type: 'string' }, out: { type: 'string' }, expect: { type: 'string', default: 'same' }, quality: { type: 'string', default: 'high' },
  channel: { type: 'string', default: 'chrome' }, executable: { type: 'string' }, headless: { type: 'boolean', default: false }, 'chrome-args': { type: 'string', default: '' },
} });
const QUALITIES = { draft: 'Draft', standard: 'Standard', high: 'High', final: 'Final' };
const usage = text => { console.error(`${text}\nusage: node check-light.mjs --dist <built viewer> --repo <checkout> --out <empty folder> [--model house|office] [--fixtures <folder>] [--label <name>] [--expect same|different] [--quality high] [--channel chrome] [--executable <path>] [--headless] [--chrome-args="…"]`); process.exit(2); };
if (!opt.dist || !opt.repo || !opt.out) usage('an argument is missing');
if (!['same', 'different'].includes(opt.expect) || !/^[\w-]*$/.test(opt.label) || !Object.hasOwn(QUALITIES, opt.quality)) usage('an argument has a wrong value');
/**
 * `views`: where the camera stands and looks, as shares of the box around the model (x, height, z). `looks`: which of them are taken.
 * `repeated`: the model must be drawn with repeated AND ordinary shapes, and without the fix the light must come from the repeated ones alone.
 */
const MODELS = {
  house: {
    title: 'House, ordinary shapes only', repeated: false, file: 'AC20-FZK-Haus.ifc',
    views: { outside: { at: [1.35, 0.75, 1.6], to: [0.5, 0.4, 0.5], fov: 0.8 }, inside: { at: [0.86, 0.24, 0.36], to: [0.3, 0.2, 0.75], fov: 1.2, brighter: 3 } },
    looks: { light: ['outside', 'inside'], trace: ['outside', 'inside'] },
  },
  office: {
    title: 'Office, ordinary and repeated shapes', repeated: true, file: 'ara3d/Office_A_20110811.ifc',
    sha256: '3c8e362068a68fb54d0d170d2c12ede3b97608a7be0ad88f2edd5c7364e41b59', from: 'https://github.com/LTplus-AG/ifc-lite/releases/download/fixtures-v1/',
    views: { above: { at: [0.95, 3.2, 1.15], to: [0.55, 0.3, 0.5], fov: 0.8 } },
    looks: { light: ['above'], trace: ['above'] },
  },
};
if (!Object.hasOwn(MODELS, opt.model)) usage(`there is no model "${opt.model}"`);
const model = MODELS[opt.model], VIEWS = model.views, LOOKS = model.looks;
if (!existsSync(join(opt.dist, 'index.html')) || (!model.from && !existsSync(join(opt.dist, '_fixtures', model.file)))) usage('--dist is not a finished viewer build');
const out = resolve(opt.out);
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) usage('--out is not empty');

const file = name => join(out, `${opt.label && `${opt.label}-`}${name}.png`);
const LOAD_MS = 120_000, TRACE_MS = 600_000;
/** A pixel differs clearly when one of its channels does by more than this (of 255). */
const CLEAR = 16;
/** Two pictures are the same up to this share of clearly different pixels, or three times what two fresh runs differ by. */
const FLOOR = 0.003;
/** Daylight must change at least this share of a picture, or the picture does not show it. */
const LIT = 0.02;
// ---------------------------------------------------------------- steps

let failed = 0, passed = 0;
const started = Date.now(), lines = [];
const pct = share => `${(share * 100).toFixed(share < 0.001 ? 3 : 2)} %`;
function check(ok, text) { if (!ok) throw new Error(text); }
let shown = null; // the page in work, for a picture of it when a step fails
async function step(name, run) {
  const from = Date.now();
  let text, ok = false;
  try {
    text = await run();
    ok = typeof text === 'string' && text !== '';
    if (!ok) text = 'nothing was measured';
  } catch (error) { text = String(error?.message ?? error).split('\n').filter(Boolean).slice(0, 3).join(' | ').slice(0, 500); }
  if (ok) passed++; else failed++;
  if (!ok && shown && !shown.isClosed()) await shown.screenshot({ path: file(`failed-${failed}`), timeout: 10_000 }).catch(error => console.log(`note: no picture of the failure: ${String(error).split('\n')[0]}`));
  const line = `${ok ? 'PASS' : 'FAIL'}  ${name}: ${text}  [${((Date.now() - from) / 1000).toFixed(1)} s]`;
  lines.push(line);
  console.log(line);
  return ok;
}
const wait = ms => new Promise(done => setTimeout(done, ms));
async function until(read, good, ms, every = 200) {
  const end = Date.now() + ms;
  for (;;) {
    const now = await read();
    if (good(now) || Date.now() > end) return now;
    await wait(every);
  }
}

// ---------------------------------------------------------------- in the page

/** Runs before the viewer. Notes what the daylight's worker gets and gives, and can hold the result back, so that the same frame can be taken without it. */
function watchDaylight() {
  try { localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'acknowledged'); } catch { /* about:blank has no storage */ }
  const light = globalThis.__light_check__ = { hold: true, held: [], jobs: [], changed: performance.now() };
  // Since when Trace has been finished without a break. Right after the view changed it still says so of the view before.
  let since = null;
  setInterval(() => {
    const stats = globalThis.__ifcLitePhotoreal?.stats();
    since = stats?.status === 'finished' && stats.presented && stats.presentedSceneRevision === stats.sceneRevision ? since ?? performance.now() : null;
    light.finishedFor = since === null ? 0 : performance.now() - since;
  }, 50);
  const Native = globalThis.Worker;
  globalThis.Worker = class Worker extends Native {
    #job;
    constructor(url, options) {
      super(url, options);
      if (/daylight\.worker/.test(String(url))) { this.#job = { triangles: null, pieces: null, state: 'working', cells: 0 }; light.jobs.push(this.#job); light.changed = performance.now(); }
    }
    postMessage(message, ...rest) {
      if (this.#job) Object.assign(this.#job, { triangles: message.triangles, pieces: message.pieces });
      super.postMessage(message, ...rest);
    }
    set onmessage(handler) {
      const job = this.#job;
      if (!job) { super.onmessage = handler; return; }
      super.onmessage = event => {
        job.state = event.data ? 'done' : 'gave nothing';
        for (const value of event.data?.light ?? []) if (value) job.cells++;
        light.changed = performance.now();
        const run = () => handler.call(this, event);
        if (light.hold) light.held.push(run); else run();
      };
    }
    get onmessage() { return super.onmessage; }
    terminate() { if (this.#job?.state === 'working') this.#job.state = 'cancelled'; super.terminate(); }
  };
}

/** The stored copies as they are on disk, read past the viewer. */
const readCopies = page => page.evaluate(async () => {
  let base;
  try { base = await (await navigator.storage.getDirectory()).getDirectoryHandle('ifc-lite-opfs'); } catch (error) { if (error.name === 'NotFoundError') return []; throw error; }
  let manifest = null;
  try { manifest = JSON.parse(await (await (await base.getFileHandle('manifest.json')).getFile()).text()); } catch { /* being written: not there yet */ }
  const found = [];
  for (const entry of Object.values(manifest?.entries ?? {})) {
    const files = {};
    try { for await (const file of (await base.getDirectoryHandle(entry.dirName)).values()) files[file.name] = (await file.getFile()).size; } catch (error) { if (error.name !== 'NotFoundError') throw error; }
    found.push({ name: entry.fileName, size: entry.fileSize, expected: entry.totalBytes, bytes: Object.values(files).reduce((a, b) => a + b, 0), files });
  }
  return found;
});

const whole = copies => copies.length === 1 && copies[0].bytes === copies[0].expected && ['gpu.bin', 'meta.bin', 'source.bin', 'cpu.bin'].every(file => copies[0].files[file] > 0);

/** The model's file on this machine. */
async function find(work) {
  if (!model.from) return { path: join(resolve(opt.dist), '_fixtures', model.file), how: 'from the viewer build' };
  const fits = bytes => createHash('sha256').update(bytes).digest('hex') === model.sha256;
  for (const folder of [opt.fixtures, join(opt.repo, 'tests', 'models')].filter(Boolean)) {
    const path = join(resolve(folder), model.file);
    if (!existsSync(path)) continue;
    check(fits(readFileSync(path)), `${model.file} is not the file it should be (checksum)`);
    return { path, how: 'from the test models' };
  }
  const answer = await fetch(model.from + model.sha256);
  check(answer.ok, `${model.file} could not be downloaded: ${answer.status}`);
  const bytes = Buffer.from(await answer.arrayBuffer()), path = join(work, basename(model.file));
  check(fits(bytes), `the download of ${model.file} is not the file it should be (checksum)`);
  writeFileSync(path, bytes);
  return { path, how: 'downloaded' };
}

async function openModel(page) {
  await page.waitForFunction(() => globalThis.__ifc_lite_viewer_store__ && document.querySelector('#file-input-open'), null, { timeout: LOAD_MS });
  await until(() => page.evaluate(() => Boolean(globalThis.__ifc_lite_render_frame__)), Boolean, 20_000); // the 3D view is up: a copy cannot be drawn before
  await page.locator('#file-input-open').setInputFiles(modelFile);
  await page.waitForFunction(() => {
    const load = globalThis.__IFC_LITE_LOAD_TRACE__?.latest(), state = globalThis.__ifc_lite_viewer_store__.getState(), frame = globalThis.__ifc_lite_render_frame__?.();
    return state.error || (load && load.end !== null && !state.loading && !state.geometryStreamingActive && state.models.size === 1 && frame
      && frame.timestamp >= load.start && globalThis.__ifc_lite_scene_settled__?.());
  }, null, { timeout: LOAD_MS, polling: 100 });
  const opened = await page.evaluate(() => {
    const { attrs } = globalThis.__IFC_LITE_LOAD_TRACE__.latest() ?? {}, state = globalThis.__ifc_lite_viewer_store__.getState();
    const { geometryResult } = [...state.models.values()][0] ?? {};
    return { error: state.error, path: attrs?.loadPath, tier: attrs?.cacheTier, meshes: geometryResult?.meshes.length, triangles: geometryResult?.totalTriangles,
      repeated: globalThis.__ifc_lite_render_stats__?.()?.instancing?.occurrences, kinds: globalThis.__ifc_lite_render_stats__?.()?.instancing?.templates,
      batches: globalThis.__ifc_lite_render_frame__().batchesDrawn, frame: JSON.stringify(geometryResult?.coordinateInfo), box: boxOf(geometryResult?.meshes ?? []) };
    /** Around every shape in memory, in the frame it is drawn in; none for a reopened model. */
    function boxOf(meshes) {
      const min = { x: Infinity, y: Infinity, z: Infinity }, max = { x: -Infinity, y: -Infinity, z: -Infinity };
      for (const { positions, origin = [0, 0, 0], expressId } of meshes) {
        if (/IfcSite|IfcSpace|IfcOpeningElement/i.test(state.ifcDataStore.entities.getTypeName(expressId))) continue; // not shown, or the ground around the building
        for (let i = 0; i < positions.length; i++) { const axis = 'xyz'[i % 3], value = positions[i] + origin[i % 3]; min[axis] = Math.min(min[axis], value); max[axis] = Math.max(max[axis], value); }
      }
      return { min, max };
    }
  });
  check(!opened.error, `the viewer reports: ${opened.error}`);
  return opened;
}
/** How many shapes are drawn as repeated ones and how many as ordinary ones. A reopened model has its ordinary shapes on the graphics card only, so there it is what is drawn of them. */
function shapes({ meshes, repeated, kinds, batches }) {
  check(Number.isInteger(repeated) && Number.isInteger(batches), 'the viewer does not say how many shapes it repeats');
  const text = `${repeated} repeated shapes (of ${kinds} kinds) and ${meshes ? `${meshes} ordinary ones` : `ordinary ones in ${batches} draws`}`;
  if (model.repeated) check(repeated > 0 && batches > 0, `the model must be drawn with repeated and with ordinary shapes, but has ${text}`);
  return text;
}

/** Open the Render panel, choose the quality, and wait until Live is ready. */
async function openRenderPanel(page) {
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByRole('dialog', { name: 'Command palette', exact: true });
  await palette.getByRole('combobox').fill('Render');
  await palette.getByRole('option', { name: /^Render(?!\w)/ }).first().click();
  await choose(page, QUALITIES[opt.quality]);
  await choose(page, 'Live');
}
/** The panel's switches are radio buttons behind their labels. */
async function choose(page, name) {
  const radio = page.getByRole('radio', { name, exact: true });
  await radio.waitFor({ state: 'attached', timeout: 60_000 });
  if (!await radio.isChecked()) await page.locator('label').filter({ has: radio }).click();
  check(await until(() => radio.isChecked(), on => on, 10_000), `"${name}" could not be chosen in the Render panel`);
}
/** The room is dark in Trace at the exposure that suits the outside, so its picture is taken brighter. Exposure changes only how the finished image is shown. */
async function expose(page, stops) {
  const slider = page.getByRole('slider', { name: 'Exposure', exact: true });
  await slider.fill(String(stops));
  await wait(1000);
  check(Number(await slider.inputValue()) === stops, `the exposure could not be set to ${stops}`);
}
/** Everything that decides how the picture is lit, except the model. */
const settingsOf = page => page.evaluate(() => {
  const state = globalThis.__ifc_lite_viewer_store__.getState();
  const env = Object.fromEntries(Object.entries(state).filter(([key, value]) => /^(env|solar|theme|contactShading|separationLines|visualEnhancements)/.test(key) && typeof value !== 'function'));
  const render = Object.entries(localStorage).filter(([key]) => key.startsWith('ifc-lite:photoreal:')).map(([key, value]) => [key, value.replace(/"background":"\w+"/, '')]); // only Trace uses the background, and trace() sets it
  return JSON.stringify({ env, render });
});

async function look(page, box, name) {
  const point = shares => Object.fromEntries(['x', 'y', 'z'].map((axis, i) => [axis, box.min[axis] + shares[i] * (box.max[axis] - box.min[axis])]));
  const wanted = { position: point(VIEWS[name].at), target: point(VIEWS[name].to), up: { x: 0, y: 1, z: 0 }, fov: VIEWS[name].fov, projectionMode: 'perspective' };
  await page.evaluate(view => globalThis.__ifc_lite_viewer_store__.getState().cameraCallbacks.applyViewpoint(view, false), wanted);
  const seen = await until(() => page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().cameraCallbacks.getViewpoint()),
    now => now && ['position', 'target'].every(part => ['x', 'y', 'z'].every(axis => Math.abs(now[part][axis] - wanted[part][axis]) < 1e-3)), 5_000);
  const matrix = await page.evaluate(() => globalThis.__ifc_lite_view_projection__().map(value => Number(value.toFixed(4))));
  check(seen && Math.abs(seen.position.x - wanted.position.x) < 1e-3, `the camera did not go ${name}`);
  return matrix.join();
}

/** The picture alone, without the viewer's controls over it, once two in a row are the same. */
async function photograph(page, name) {
  const style = await page.addStyleTag({ content: '*{visibility:hidden!important} canvas[data-viewport="main"],canvas[data-photoreal]{visibility:visible!important}' });
  try {
    const clip = await page.locator('canvas[data-viewport="main"]').boundingBox();
    check(clip, 'no canvas');
    let last = null, moving = 1;
    for (let i = 0; i < 20 && moving > 0.0005; i++) {
      await wait(500);
      const now = await page.screenshot({ clip, path: file(name) });
      moving = last ? (last.equals(now) ? 0 : (await compare(last, now)).share) : 1;
      last = now;
    }
    check(moving <= 0.0005, `the picture ${name} does not come to rest: ${pct(moving)} still changes`);
    const { distinct, spread, mean } = await compare(last, last);
    check(distinct > 200 && spread > 8 && mean > 12 && mean < 246, `the picture ${name} is empty or unlit: ${distinct} colours, brightness ${mean.toFixed(0)} ± ${spread.toFixed(1)}`);
    return last;
  } finally { await style.evaluate(node => node.remove()); }
}

/** Compared in the browser, which can read PNG: share of clearly different pixels, a picture of them, and what the second one holds. */
let desk;
async function compare(a, b, save) {
  const { picture, ...numbers } = await desk.evaluate(async ({ a, b, clear, draw }) => {
    const read = async text => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${text}`)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(bitmap, 0, 0);
      return { canvas, context, image: context.getImageData(0, 0, bitmap.width, bitmap.height) };
    };
    const one = await read(a), two = await read(b), { width, height } = two.image, p = one.image.data, q = two.image.data;
    if (one.image.width !== width || one.image.height !== height) return { share: 1, mean: 0, spread: 0, distinct: 0, size: `${one.image.width}x${one.image.height} against ${width}x${height}` };
    let differ = 0, sum = 0, squares = 0;
    const colours = new Set(), shown = new ImageData(width, height);
    for (let i = 0; i < q.length; i += 4) {
      const most = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]));
      const grey = 0.3 * q[i] + 0.59 * q[i + 1] + 0.11 * q[i + 2];
      if (most > clear) differ++;
      sum += grey; squares += grey * grey;
      if (colours.size < 5000) colours.add(q[i] << 16 | q[i + 1] << 8 | q[i + 2]);
      shown.data.set(most > clear ? [255, Math.max(0, 200 - most * 2), 0, 255] : [grey / 3, grey / 3, grey / 3, 255], i);
    }
    let picture = null;
    if (draw) {
      two.context.putImageData(shown, 0, 0);
      const bytes = new Uint8Array(await (await two.canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
      picture = '';
      for (let i = 0; i < bytes.length; i += 0x8000) picture += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      picture = btoa(picture);
    }
    const n = q.length / 4, mean = sum / n;
    return { share: differ / n, mean, spread: Math.sqrt(Math.max(0, squares / n - mean * mean)), distinct: colours.size, picture };
  }, { a: a.toString('base64'), b: b.toString('base64'), clear: CLEAR, draw: Boolean(save) });
  if (save && picture) writeFileSync(file(save), Buffer.from(picture, 'base64'));
  return numbers;
}

const lightOf = page => page.evaluate(() => { const { jobs, changed, held } = globalThis.__light_check__; return { jobs, held: held.length, quiet: performance.now() - changed }; });
/** Wait until the daylight is worked out, or until it is clear that nobody works on it; then the last finished job. */
async function daylightDone(page) {
  const now = await until(() => lightOf(page), ({ jobs, quiet }) => !jobs.some(({ state }) => state === 'working') && quiet > (jobs.length ? 3_000 : 20_000), 90_000);
  check(!now.jobs.some(({ state }) => state === 'working'), 'the daylight is still being worked out after 90 s');
  return now.jobs.findLast(({ state }) => state === 'done' || state === 'gave nothing') ?? null;
}

/** Trace the current view until it has settled, or until the viewer goes back to Live by itself, because it has nothing to trace; then `refused` is what it says. */
async function trace(page) {
  // Not choose(): a refusal can put the switch back before anybody sees it pressed.
  const radio = page.getByRole('radio', { name: 'Trace', exact: true });
  await page.locator('label').filter({ has: radio }).click();
  // With the viewer's colour as background, what is seen through glass is black, and so are the rooms.
  const background = page.getByRole('combobox', { name: 'Background', exact: true });
  let message = null, off = 0;
  const read = async () => {
    const now = await page.evaluate(() => {
      const overlay = document.querySelector('canvas[data-photoreal]');
      return { stats: globalThis.__ifcLitePhotoreal?.stats() ?? null, finishedFor: globalThis.__light_check__.finishedFor ?? 0, opacity: overlay && getComputedStyle(overlay).opacity, toast: [...document.querySelectorAll('[data-toast-seq]')].at(-1)?.textContent ?? null };
    });
    message = now.toast ?? message;
    off = await radio.isChecked() ? 0 : off + 1;
    return now;
  };
  const stopped = () => off >= 10;
  await until(async () => { await read(); return stopped() || await background.isVisible(); }, Boolean, 30_000, 300);
  if (!stopped() && !/^Sky$/.test((await background.textContent({ timeout: 5_000 })).trim())) {
    await background.click();
    await page.getByRole('option', { name: 'Sky', exact: true }).click();
    await wait(1000);
  }
  const now = await until(read, ({ finishedFor }) => stopped() || finishedFor > 3_000, TRACE_MS, 300);
  if (stopped()) {
    check(message, 'Trace did not start, and the viewer does not say why');
    return { triangles: 0, samples: 0, refused: message };
  }
  check(now.finishedFor > 3_000 && now.opacity === '1', `Trace did not settle: ${JSON.stringify({ status: now.stats?.status, samples: now.stats?.samples, opacity: now.opacity, message })}`);
  check(/Sky/.test(await background.textContent()), 'the background of Trace is not the sky');
  return now.stats;
}
async function live(page) {
  await choose(page, 'Live');
  await until(() => page.evaluate(() => globalThis.__ifcLitePhotoreal?.stats()?.presented ?? false), shown => !shown, 10_000);
}

// ---------------------------------------------------------------- one opening of the model, with its pictures

/** `run.light` and `run.trace` get the pictures by view. Later steps read them: what is missing there was not measured. */
async function pictures(page, run, label, box, wantLight) {
  Object.assign(run, { light: {}, dark: {}, trace: {}, matrix: {} });
  await step(`${label}: daylight`, async () => {
    await page.evaluate(() => { globalThis.__light_check__.hold = true; });
    await openRenderPanel(page);
    await daylightDone(page);
    run.settings = await settingsOf(page);
    for (const view of LOOKS.light) { run.matrix[view] = await look(page, box, view); run.dark[view] = await photograph(page, `${run.id}-without-daylight-${view}`); }
    await page.evaluate(() => { const light = globalThis.__light_check__; light.hold = false; for (const give of light.held.splice(0)) give(); });
    // The viewer may work the daylight out anew while the pictures are taken. Then they are taken again, so that they belong to its last answer.
    let shares, begun, rounds = 0;
    do {
      check(++rounds <= 4, `the daylight never comes to rest: ${JSON.stringify((await lightOf(page)).jobs)}`);
      run.job = await daylightDone(page);
      begun = (await lightOf(page)).jobs.length;
      await wait(1000);
      shares = [];
      for (const view of LOOKS.light) {
        await look(page, box, view);
        run.light[view] = await photograph(page, `${run.id}-daylight-${view}`);
        shares.push([view, (await compare(run.dark[view], run.light[view])).share]);
      }
    } while ((await lightOf(page)).jobs.length !== begun);
    run.jobs = (await lightOf(page)).jobs;
    const text = `${run.job ? `${run.job.triangles} triangles in, ${run.job.cells} lit values out` : 'no daylight was worked out'}; it changes ${shares.map(([view, share]) => `${view} ${pct(share)}`).join(', ')}; calculations: ${run.jobs.map(job => `${job.state} ${job.triangles}/${job.cells}`).join(', ') || 'none'}`;
    run.lightText = text;
    if (wantLight) check(run.job?.state === 'done' && run.job.cells > 0 && shares.every(([, share]) => share >= LIT), `not lit: ${text}; needed ${pct(LIT)}`);
    return text;
  });
  await step(`${label}: Trace`, async () => {
    const seen = [];
    for (const view of LOOKS.trace) {
      check(await look(page, box, view) === run.matrix[view], `the camera is not where it was ${view}`);
      const stats = await trace(page), stops = stats.refused ? 0 : VIEWS[view].brighter ?? 0;
      if (stops) await expose(page, stops);
      run.traced = stats.triangles;
      try {
        // The picture counts only if Trace was finished from before it until after it.
        let from, rounds = 0;
        do {
          check(++rounds <= 4, `Trace never stays finished ${view}`);
          if (!stats.refused) check(await until(() => page.evaluate(() => globalThis.__light_check__.finishedFor), ms => ms > 3_000, TRACE_MS) > 3_000, `Trace did not settle ${view}`);
          from = Date.now();
          run.trace[view] = await photograph(page, `${run.id}-trace-${view}`);
        } while (!stats.refused && await page.evaluate(() => globalThis.__light_check__.finishedFor) < Date.now() - from);
      } finally { if (stops) await expose(page, 0); }
      if (stats.refused) {
        run.refused = stats.refused;
        check(!wantLight, `Trace did not start ${view}, the viewer says: ${stats.refused}`);
        seen.push(`${view}: Trace did not start and the viewer went back to Live; it says "${stats.refused}"`);
        continue;
      }
      seen.push(`${view} ${stats.triangles} triangles, ${stats.samples} samples${stops ? `, shown ${stops} stops brighter` : ''}`);
      const { share } = await compare(run.light[view] ?? run.dark[view], run.trace[view]);
      check(share > 0.05, `the Trace picture ${view} is the Live one: only ${pct(share)} differs`);
      await live(page);
    }
    return seen.join('; ');
  });
}

async function fresh(context, run, label) {
  const page = shown = await context.newPage();
  run.errors = [];
  page.on('pageerror', error => run.errors.push(String(error).slice(0, 200)));
  page.on('console', message => { if (/daylight|photoreal/i.test(message.text())) run.errors.push(message.text().slice(0, 200)); });
  await step(`${label}: opened, and stored in the browser`, async () => {
    await page.goto(`${origin}/?perfTrace=1`);
    check((await readCopies(page)).length === 0, 'the profile is not empty');
    run.opened = await openModel(page);
    check(run.opened.path === 'wasm' && run.opened.meshes > 0, `not a fresh opening: ${JSON.stringify(run.opened)}`);
    const copies = await until(() => readCopies(page), whole, 60_000);
    check(whole(copies), `no whole stored copy: ${JSON.stringify(copies)}`);
    return `read from the file (${run.opened.path}), ${shapes(run.opened)}, ${run.opened.triangles} triangles; on disk ${Object.entries(copies[0].files).map(([file, size]) => `${file} ${size}`).join(', ')}, as many bytes as its list says`;
  });
  if (run.opened) { run.box = run.opened.box; await pictures(page, run, label, run.box, true); }
  return page;
}

// ---------------------------------------------------------------- the run

const need = createRequire(join(resolve(opt.repo), 'package.json'));
const { chromium } = (() => { try { return need('@playwright/test'); } catch { return need('playwright-core'); } })();
const { origin, close } = await serve(resolve(opt.dist));
const work = mkdtempSync(join(tmpdir(), 'light-check-'));
const contexts = [];
let modelFile = null;
async function browser(name) {
  const context = await chromium.launchPersistentContext(join(work, name), {
    ...(opt.executable ? { executablePath: opt.executable } : { channel: opt.channel }), headless: opt.headless, viewport: { width: 1500, height: 900 }, deviceScaleFactor: 1,
    locale: 'en-US', colorScheme: 'light',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', ...opt['chrome-args'].split(' ').filter(Boolean)],
  });
  contexts.push(context);
  await context.addInitScript(watchDaylight);
  return context;
}

const one = { id: 'fresh' }, two = { id: 'fresh-again' }, again = { id: 'reopened' };
const verdicts = [];
try {
  let context;
  await step('browser', async () => {
    context = await browser('one');
    desk = context.pages()[0] ?? await context.newPage();
    await desk.goto(`${origin}/laz-probe.html`);
    const info = await until(() => desk.evaluate(async () => { const found = (await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }))?.info; return found && { vendor: found.vendor, architecture: found.architecture, software: found.isFallbackAdapter }; }), Boolean, 20_000, 1_000);
    check(info && !info.software && !/swiftshader/i.test(info.architecture), `no real GPU: ${JSON.stringify(info)}`);
    return `Chrome ${context.browser()?.version() ?? (await desk.evaluate(() => navigator.userAgent)).match(/Chrome\/([\d.]+)/)?.[1]}, GPU ${info.vendor} ${info.architecture}, ${opt.headless ? 'headless' : 'with window'}`;
  });
  await step('model', async () => {
    const { path, how } = await find(work);
    modelFile = path;
    return `${opt.model}: ${basename(path)}, ${how}`;
  });
  if (context && desk && modelFile) {
    const page = await fresh(context, one, '1 fresh');
    await step('2 reopened from the stored copy', async () => {
      check(one.opened, 'not measured: there was no first opening');
      // The viewer may read the file anew instead (a page that comes up slowly, for one). That is allowed, but it is not what is looked at here.
      for (again.attempts = 1; ; again.attempts++) {
        await page.reload();
        const opened = await openModel(page);
        if (opened.path === 'cache' || again.attempts === 5) { again.opened = opened; break; }
        await until(() => readCopies(page), whole, 60_000);
      }
      const { path, tier, meshes, triangles, repeated } = again.opened;
      check(path === 'cache' && tier === 'opfs' && meshes === 0, `not reopened from the stored copy: ${JSON.stringify(again.opened)}`);
      check(triangles === one.opened.triangles, `${triangles} triangles instead of ${one.opened.triangles}`);
      check(repeated === one.opened.repeated, `${repeated} repeated shapes instead of ${one.opened.repeated}`);
      return `the viewer's load record says "${path}"/"${tier}"; ${meshes} ordinary shapes in memory (fresh ${one.opened.meshes}); drawn: ${shapes(again.opened)}; the same ${triangles} triangles${again.attempts > 1 ? `; only at attempt ${again.attempts}, before that it read the file anew` : ''}`;
    });
    if (again.opened?.path === 'cache') await pictures(page, again, '2 reopened', one.opened.box, opt.expect === 'same');
    await page.close();
    shown = null;
    const second = await fresh(await browser('two'), two, '3 fresh again');
    await second.close();
    shown = null;

    for (const [kind, what] of [['light', 'daylight'], ['trace', 'Trace']]) for (const view of LOOKS[kind]) {
      await step(`4 ${what} ${view}, reopened against fresh`, async () => {
        const [a, b, c] = [one, again, two].map(run => run[kind]?.[view]);
        check(a && c, 'not measured: a fresh picture is missing');
        check(b, 'not measured: the reopened picture is missing');
        check(one.settings === again.settings && one.settings === two.settings, 'the light settings are not the same');
        check(one.matrix[view] === again.matrix[view] && one.matrix[view] === two.matrix[view], 'the camera is not the same');
        const name = `${kind === 'light' ? 'daylight' : 'trace'}-${view}`;
        const noise = await compare(a, c, `noise-${name}`), found = await compare(a, b, `difference-${name}`);
        const limit = Math.max(FLOOR, 3 * noise.share), same = found.share <= limit;
        const input = kind === 'light' ? run => run.job?.triangles ?? 0 : run => run.traced;
        const text = `${kind === 'trace' && again.refused ? `reopened, Trace did not start ("${again.refused}") and Live stays; ` : ''}${pct(found.share)} of the pixels differ clearly (two fresh runs ${pct(noise.share)}, limit ${pct(limit)}); triangles ${input(again)} against ${input(one)}`;
        verdicts.push({ what, view, name, refused: (kind === 'trace' && again.refused) || undefined, same, share: found.share, noise: noise.share, limit, triangles: [input(one), input(again)] });
        check(noise.share < 0.01, `two fresh runs differ too much to judge: ${text}`);
        const right = opt.expect === 'same' ? same && input(one) === input(again) : !same || input(one) !== input(again);
        check(right, `${same ? 'the same' : 'DIFFERENT'}: ${text}`);
        return `${same ? 'the same' : 'DIFFERENT'}: ${text}`;
      });
    }
    if (opt.expect === 'different') await step('5 the check can fail', async () => {
      const seen = verdicts.filter(({ same }) => !same).map(({ what, view }) => `${what} ${view}`);
      check(seen.length, 'no picture of this build was judged different');
      return `judged different by its pixels: ${seen.join(', ')}`;
    });
    // The other form of the fault. Without this the office could be different for any reason.
    if (opt.expect === 'different' && model.repeated) await step('6 only the repeated shapes are in the light', async () => {
      const text = `reopened, ${again.job?.triangles ?? 0} triangles went into the daylight and ${again.traced ?? 0} into Trace, fresh ${one.job?.triangles ?? 0} and ${one.traced ?? 0}; ${shapes(again.opened)} are drawn`;
      check(again.job?.triangles > 0 && again.job.triangles < one.job?.triangles && again.traced > 0 && again.traced < one.traced, `not seen: ${text}`);
      return text;
    });
  }
} finally {
  report();
  for (const context of contexts) await context.close().catch(error => console.log(`note: the browser did not close: ${String(error).slice(0, 200)}`));
  close();
  rmSync(work, { recursive: true, force: true });
}
const ending = `${failed ? 'FAIL' : 'PASS'}  ${passed} passed, ${failed} failed, model ${opt.model}, expected ${opt.expect}, quality ${opt.quality}, ${((Date.now() - started) / 1000).toFixed(0)} s`;
console.log(`\n${ending}`);
process.exitCode = failed || !passed ? 1 : 0;

function report() {
  const have = name => existsSync(file(name)), link = name => basename(file(name));
  const cell = (name, text) => `<figure>${have(name) ? `<a href="${link(name)}"><img src="${link(name)}" alt=""></a>` : '<p class="none">not measured</p>'}<figcaption>${text}</figcaption></figure>`;
  const rows = [['daylight', 'light', 'Daylight'], ['trace', 'trace', 'Trace']].flatMap(([kind, key, title]) => LOOKS[key].map(view => {
    const verdict = verdicts.find(({ name }) => name === `${kind}-${view}`);
    return `<h2>${title}, ${view}: ${verdict ? (verdict.same ? 'the same' : 'different') : 'not measured'}</h2><div class="row">${cell(`fresh-${kind}-${view}`, 'Fresh')}${cell(`reopened-${kind}-${view}`, `Reopened from the stored copy${verdict?.refused ? `: Trace did not start, Live stays (${verdict.refused})` : ''}`)}`
      + `${cell(`difference-${kind}-${view}`, verdict ? `Difference: ${pct(verdict.share)} of the pixels, limit ${pct(verdict.limit)}. Triangles ${verdict.triangles.join(' and ')}` : 'Difference')}${cell(`noise-${kind}-${view}`, verdict ? `Two fresh runs: ${pct(verdict.noise)}` : 'Two fresh runs')}</div>`;
  })).join('\n');
  const text = lines.map(line => line.replace(/[&<]/g, sign => (sign === '&' ? '&amp;' : '&lt;'))).join('\n');
  writeFileSync(join(out, 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><title>Fresh and reopened: ${model.title}</title><style>body{font:14px system-ui;margin:24px;background:#fff;color:#222}.row{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}figure{margin:0}img{width:100%;border:1px solid #ccc}figcaption{margin-top:4px}.none{border:1px solid #c00;color:#c00;padding:40px 8px;margin:0}pre{white-space:pre-wrap;background:#f4f4f4;padding:12px}</style>`
    + `<h1>Fresh and reopened from the stored copy: ${model.title}</h1>\n${rows}\n<h2>Steps</h2><pre>${text}</pre></html>\n`);
  writeFileSync(join(out, 'result.json'), `${JSON.stringify({ model: opt.model, title: model.title, looks: LOOKS, shapes: one.opened && { ordinary: one.opened.meshes, repeated: one.opened.repeated }, label: opt.label, expect: opt.expect, camera: one.matrix, settings: one.settings, quality: opt.quality, lines, verdicts }, null, 2)}\n`);
}
