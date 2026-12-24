// Real-browser check of "Clear stored models" (Settings → Privacy): real OPFS, real IndexedDB, one profile, two tabs.
//
//   node check-stored-models.mjs --repo <checkout> --url <viewer address> --work <empty or new folder> [options]
//
// The viewer must be built and served already. All models are generated. Every step prints one line, PASS or FAIL.
// A step that could not be measured is a FAIL. Exit code: 0 all passed, 1 a step failed, 2 wrong use.
//
//   --kinds a,b            only these of: opfs, reopened, idb, idb-reopened, streamed
//   --channel chrome       browser channel of Playwright; "chromium" for its own
//   --executable <path>    a browser of your own instead of a channel
//   --headless             without a window
//   --chrome-args="…"      more arguments for the browser, separated by spaces
//   --self-check           expect the WRONG outcome in step 2 (the open model's copy is cleared). Must end with FAIL and exit code 1.
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values: opt } = parseArgs({ options: {
  repo: { type: 'string' }, url: { type: 'string' }, work: { type: 'string' }, kinds: { type: 'string' },
  channel: { type: 'string', default: 'chrome' }, headless: { type: 'boolean', default: false },
  executable: { type: 'string' }, 'chrome-args': { type: 'string', default: '' }, 'self-check': { type: 'boolean', default: false },
} });
if (!opt.repo || !opt.url || !opt.work) {
  console.error('usage: node check-stored-models.mjs --repo <checkout> --url <viewer address> --work <folder> [--kinds …] [--channel …] [--headless] [--chrome-args="…"] [--self-check]');
  process.exit(2);
}

const MIB = 1024 ** 2;
const LOAD_MS = 120_000;
/** Which store a kind uses, how it is forced, and what the viewer's own load record must say about the opening. */
const KINDS = {
  opfs: { store: 'ifc-lite-opfs', query: '', reopen: false, path: 'wasm' },
  reopened: { store: 'ifc-lite-opfs', query: '', reopen: true, path: 'cache' },
  idb: { store: 'ifc-lite-cache', query: '&perf.opfsCache=0', reopen: false, path: 'wasm' },
  'idb-reopened': { store: 'ifc-lite-cache', query: '&perf.opfsCache=0', reopen: true, path: 'cache' },
  streamed: { store: 'ifc-lite-unbounded-v1', query: '&perf.unbounded=1', reopen: false, path: 'wasm' },
};
const kinds = opt.kinds ? opt.kinds.split(',') : Object.keys(KINDS);
for (const kind of kinds) if (!Object.hasOwn(KINDS, kind)) { console.error(`unknown kind: ${kind}`); process.exit(2); }

// ---------------------------------------------------------------- generated models

const GUID_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';
/**
 * `count` × `count` boxes side by side, no two of the same height. Each wall has the property Check_Id with its own value.
 * They stand on one ground slab wider than 64 m. Without it every shape would be on the viewer's compact pages, and of such a
 * scene it keeps no copy for fast reopening.
 */
function model(name, count, notes) {
  const lines = [];
  const add = text => { lines.push(`#${lines.length + 1}=${text};`); return `#${lines.length}`; };
  let ids = 0;
  const guid = () => { let n = ++ids, text = ''; for (let i = 0; i < 6; i++) { text = GUID_CHARS[n % 64] + text; n = Math.floor(n / 64); } return `0${name.padEnd(15, '0').slice(0, 15)}${text}`; };
  const up = add('IFCDIRECTION((0.,0.,1.))'), east = add('IFCDIRECTION((1.,0.,0.))');
  const at = (x, y, z) => add(`IFCAXIS2PLACEMENT3D(${add(`IFCCARTESIANPOINT((${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}))`)},${up},${east})`);
  const world = at(0, 0, 0), flat = add(`IFCAXIS2PLACEMENT2D(${add('IFCCARTESIANPOINT((0.,0.))')},$)`);
  const context = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${world},$)`);
  const units = add(`IFCUNITASSIGNMENT((${add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)')}))`);
  const project = add(`IFCPROJECT('${guid()}',$,'${name}',$,$,$,$,(${context}),${units})`);
  const place = add(`IFCLOCALPLACEMENT($,${world})`);
  const site = add(`IFCSITE('${guid()}',$,'Site',$,$,${place},$,$,.ELEMENT.,$,$,$,$,$)`);
  const building = add(`IFCBUILDING('${guid()}',$,'Building',$,$,${place},$,$,.ELEMENT.,$,$,$)`);
  const storey = add(`IFCBUILDINGSTOREY('${guid()}',$,'Ground',$,$,${place},$,$,.ELEMENT.,0.)`);
  add(`IFCRELAGGREGATES('${guid()}',$,$,$,${project},(${site}))`);
  add(`IFCRELAGGREGATES('${guid()}',$,$,$,${site},(${building}))`);
  add(`IFCRELAGGREGATES('${guid()}',$,$,$,${building},(${storey}))`);
  const body = (width, height) => {
    const solid = add(`IFCEXTRUDEDAREASOLID(${add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${flat},${width},${width})`)},${world},${up},${height})`);
    return add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${add(`IFCSHAPEREPRESENTATION(${context},'Body','SweptSolid',(${solid}))`)}))`);
  };
  const walls = [];
  if (notes) walls.push(add(`IFCSLAB('${guid()}',$,'Ground',$,$,${add(`IFCLOCALPLACEMENT(${place},${at(count / 2, count / 2, -0.5)})`)},${body('80.', '0.5')},$,.BASESLAB.)`));
  for (let i = 0; i < count * count; i++) {
    const shape = body('0.98', (3 + i / 10000).toFixed(4));
    const where = add(`IFCLOCALPLACEMENT(${place},${at(i % count, Math.floor(i / count), 0)})`);
    const wall = add(`IFCWALL('${guid()}',$,'Wall ${i}',$,$,${where},${shape},$,.STANDARD.)`);
    walls.push(wall);
    if (!notes) continue;
    const values = [add(`IFCPROPERTYSINGLEVALUE('Check_Id',$,IFCLABEL('${checkId(name, i)}'),$)`)];
    for (let n = 0; n < notes; n++) values.push(add(`IFCPROPERTYSINGLEVALUE('Note_${n}',$,IFCTEXT('${`${name} ${i} ${n} `.repeat(16)}'),$)`));
    const set = add(`IFCPROPERTYSET('${guid()}',$,'Pset_Check',$,(${values.join(',')}))`);
    add(`IFCRELDEFINESBYPROPERTIES('${guid()}',$,$,$,(${wall}),${set})`);
  }
  add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid()}',$,$,$,(${walls.join(',')}),${storey})`);
  return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('${name}.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
}
function checkId(name, i) { return `CHECK-${name}-${i}`; }

const work = resolve(opt.work);
mkdirSync(work, { recursive: true });
const files = {};
/** `target` and `other` are over the 10 MiB from which IndexedDB keeps a copy. `tiny` is below the 4,096 bytes from which anything is kept. */
for (const [name, count, notes] of [['target', 46, 17], ['other', 46, 17], ['tiny', 1, 0]]) {
  files[name] = join(work, `${name}.ifc`);
  writeFileSync(files[name], model(name, count, notes));
}
const sizes = Object.fromEntries(Object.entries(files).map(([name, path]) => [name, statSync(path).size]));

// ---------------------------------------------------------------- steps

let failed = 0, passed = 0;
const started = Date.now();
const mib = bytes => `${(bytes / MIB).toFixed(2)} MiB`;
/** A failed expectation, with what was measured. */
function check(ok, text) { if (!ok) throw new Error(text); }
/** `work` returns the measured numbers. Whatever it throws makes the step FAIL. */
async function step(name, run) {
  const from = Date.now();
  let line, ok = false;
  try {
    const measured = await run();
    ok = typeof measured === 'string' && measured !== '';
    line = ok ? measured : 'nothing was measured';
  } catch (error) {
    line = String(error?.message ?? error).split('\n').filter(Boolean).slice(0, 3).join(' | ').slice(0, 1200);
  }
  if (ok) passed++; else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${line}  [${((Date.now() - from) / 1000).toFixed(1)} s]`);
  return ok;
}

/** What is really on disk, read past the viewer: folders of both OPFS stores and entries of the IndexedDB one. */
function readDisk(page) {
  return page.evaluate(async () => {
    const found = [];
    const root = await navigator.storage.getDirectory();
    for (const store of ['ifc-lite-opfs', 'ifc-lite-unbounded-v1']) {
      let base;
      try { base = await root.getDirectoryHandle(store); } catch (error) { if (error.name === 'NotFoundError') continue; throw error; }
      for await (const folder of base.values()) {
        if (folder.kind !== 'directory') continue;
        let bytes = 0, count = 0;
        for await (const file of folder.values()) if (file.kind === 'file') { bytes += (await file.getFile()).size; count++; }
        found.push({ store, name: folder.name, bytes, files: count });
      }
    }
    // Opening a database that does not exist would create it.
    if ((await indexedDB.databases()).some(({ name }) => name === 'ifc-lite-cache')) {
      const db = await new Promise((done, fail) => { const open = indexedDB.open('ifc-lite-cache'); open.onsuccess = () => done(open.result); open.onerror = () => fail(open.error); });
      try {
        await new Promise((done, fail) => {
          const tx = db.transaction('models', 'readonly'), cursor = tx.objectStore('models').openCursor();
          const size = part => part?.size ?? part?.byteLength ?? 0;
          cursor.onsuccess = () => {
            if (!cursor.result) return;
            const { key, buffer, sourceBuffer, sceneSnapshot } = cursor.result.value;
            found.push({ store: 'ifc-lite-cache', name: key, bytes: size(buffer) + size(sourceBuffer) + size(sceneSnapshot), files: 1 });
            cursor.result.continue();
          };
          tx.oncomplete = done; tx.onerror = tx.onabort = () => fail(tx.error);
        });
      } finally { db.close(); }
    }
    return found;
  });
}
const total = entries => entries.reduce((sum, { bytes }) => sum + bytes, 0);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const wait = ms => new Promise(done => setTimeout(done, ms));
/** Read until `good`, or until the time is up; then the last reading. */
async function until(read, good, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const now = await read();
    if (good(now) || Date.now() > end) return now;
    await wait(250);
  }
}

// ---------------------------------------------------------------- tab A

/** Open a file through the page's own file input once the 3D view has started, and wait until it is drawn. */
async function openFile(page, path) {
  await page.bringToFront();
  await page.waitForFunction(() => globalThis.__ifc_lite_viewer_store__ && typeof globalThis.__ifc_lite_render_frame__ === 'function' && document.querySelector('#file-input-open'), null, { timeout: LOAD_MS });
  const before = await page.evaluate(() => globalThis.__IFC_LITE_LOAD_TRACE__?.latest()?.loadId ?? null);
  await page.locator('#file-input-open').setInputFiles(path);
  await page.waitForFunction(previous => {
    const load = globalThis.__IFC_LITE_LOAD_TRACE__?.latest(), state = globalThis.__ifc_lite_viewer_store__.getState();
    const frame = globalThis.__ifc_lite_render_frame__?.();
    if (state.error) return true;
    return Boolean(load && load.loadId !== previous && load.end !== null && !state.loading && !state.geometryStreamingActive && state.models.size === 1
      && frame && frame.timestamp >= load.start && globalThis.__ifc_lite_scene_settled__?.());
  }, before, { timeout: LOAD_MS, polling: 100 });
  const loaded = await page.evaluate(() => {
    const load = globalThis.__IFC_LITE_LOAD_TRACE__.latest(), state = globalThis.__ifc_lite_viewer_store__.getState();
    return { error: state.error, name: [...state.models.values()][0]?.name, path: load?.attrs?.loadPath, tier: load?.attrs?.cacheTier, ms: Math.round((load?.end ?? 0) - (load?.start ?? 0)) };
  });
  check(!loaded.error, `the viewer reports: ${loaded.error}`);
  return loaded;
}

const viewOf = page => page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().cameraCallbacks.getViewpoint?.() ?? null);
const canvasOf = page => page.locator('canvas[data-viewport="main"]');

/** The 3D picture alone. The view cube turns with the camera, so with it an empty view would look changed as well. */
async function photograph(page, path) {
  const style = await page.addStyleTag({ content: '*{visibility:hidden!important} canvas[data-viewport="main"]{visibility:visible!important}' });
  try { return await page.screenshot({ clip: await canvasOf(page).boundingBox(), path }); } finally { await style.evaluate(node => node.remove()); }
}
/** Share of `b` that is not its most frequent colour (0 for an empty view), and share of `b` that differs from `a`. */
function comparePictures(page, a, b) {
  return page.evaluate(async texts => {
    const [one, two] = await Promise.all(texts.map(async text => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(text), char => char.charCodeAt(0))], { type: 'image/png' }));
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    }));
    const colours = new Map(), pixels = two.length / 4;
    let changed = 0;
    for (let i = 0; i < two.length; i += 4) {
      const colour = two[i] << 16 | two[i + 1] << 8 | two[i + 2];
      colours.set(colour, (colours.get(colour) ?? 0) + 1);
      if (Math.max(Math.abs(one[i] - two[i]), Math.abs(one[i + 1] - two[i + 1]), Math.abs(one[i + 2] - two[i + 2])) > 8) changed++;
    }
    return { filled: 1 - Math.max(...colours.values()) / pixels, changed: changed / pixels };
  }, [a, b].map(picture => picture.toString('base64')));
}

/** Click an element, read its property in the panel, and turn the view by dragging. Throws when one of them does not work. */
async function useModel(page, name, label) {
  await page.bringToFront();
  const box = await canvasOf(page).boundingBox();
  check(box, 'no canvas');
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSelectedEntityId(null));
  let picked = null;
  for (const [dx, dy] of [[0, 0], [40, 20], [-40, 20], [0, 60]]) {
    await page.mouse.click(x + dx, y + dy);
    picked = await until(() => page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().selectedEntityId), id => id !== null, 5_000);
    if (picked !== null) break;
  }
  check(picked !== null, 'no element could be selected');
  const shown = page.getByText(new RegExp(`^CHECK-${name}-\\d+$`)).first();
  await shown.waitFor({ state: 'visible', timeout: 15_000 });
  const property = await shown.innerText();
  const from = await viewOf(page), image = await photograph(page);
  check(from, 'no camera');
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(x + i * 12, y + i * 3);
  await page.mouse.up();
  const angle = to => {
    const direction = v => { const d = [v.position.x - v.target.x, v.position.y - v.target.y, v.position.z - v.target.z], l = Math.hypot(...d); return d.map(c => c / l); };
    const [a, b] = [direction(from), direction(to)];
    return Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180 / Math.PI;
  };
  const turned = await until(async () => angle(await viewOf(page)), degrees => degrees > 5, 5_000);
  check(turned > 5, `the view turned by ${turned.toFixed(1)}° only`);
  await wait(500);
  const after = await photograph(page, join(work, `${label}.png`));
  const before = await comparePictures(page, image, image), now = await comparePictures(page, image, after);
  const percent = share => `${(share * 100).toFixed(0)} %`;
  const picture = `model fills ${percent(before.filled)} of the view before and ${percent(now.filled)} after turning, ${percent(now.changed)} of it changed`;
  check(before.filled > 0.05 && now.filled > 0.05 && now.changed > 0.05, picture);
  return { text: `element ${picked} selected, property ${property} read, view turned ${turned.toFixed(0)}°, ${picture}` };
}

// ---------------------------------------------------------------- tab B

const settingsOf = page => page.getByRole('dialog', { name: 'Settings', exact: true });
async function openStoredModels(page) {
  await page.bringToFront();
  if (await settingsOf(page).count()) {
    await page.keyboard.press('Escape');
    await settingsOf(page).waitFor({ state: 'hidden', timeout: 10_000 });
  }
  await page.getByRole('button', { name: /Commands…|More actions/ }).first().waitFor({ state: 'visible', timeout: 60_000 });
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByRole('dialog', { name: 'Command palette', exact: true });
  await palette.getByRole('combobox').fill('Settings');
  await palette.getByRole('option', { name: 'Settings…', exact: true }).click();
  await settingsOf(page).getByRole('tab', { name: 'Privacy', exact: true }).click();
  await clearButton(page).waitFor({ state: 'visible', timeout: 15_000 });
}
const clearButton = page => settingsOf(page).getByRole('button', { name: 'Clear stored models', exact: true });

const UNITS = { byte: 1, kB: 1024, MB: MIB, GB: 1024 ** 3 };
const SIZE = '([\\d.,]+) ?(byte|kB|MB|GB)';
const bytesIn = (number, unit) => Number(number.replaceAll(',', '')) * UNITS[unit];
/** The numbers that the page shows now; null for a line that is not there. */
async function readPage(page) {
  const text = await settingsOf(page).innerText();
  const space = new RegExp(`${SIZE} used, ${SIZE} of it can be cleared`).exec(text), freed = new RegExp(`${SIZE} freed`).exec(text);
  return {
    used: space && bytesIn(space[1], space[2]), free: space && bytesIn(space[3], space[4]), freed: freed && bytesIn(freed[1], freed[2]),
    inUse: Number(/(\d+) entr(?:y stays because its model is|ies stay because their models are) open/.exec(text)?.[1] ?? 0),
    unchecked: Number(/(\d+) entr(?:y stays|ies stay) because it could not be checked/.exec(text)?.[1] ?? 0),
    failed: Number(/(\d+) entr(?:y|ies) could not be deleted/.exec(text)?.[1] ?? 0),
  };
}
/** The page rounds to one digit after the point. */
const near = (shown, real) => shown !== null && Math.abs(shown - real) <= Math.max(0.06 * MIB, real * 0.001);
const shownText = now => `page shows ${now.used === null ? 'no space' : `${mib(now.used)} used, ${mib(now.free)} to clear`}, ${now.inUse} in use, ${now.unchecked} unchecked, ${now.failed} failed${now.freed === null ? '' : `, ${mib(now.freed)} freed`}`;

async function clear(page) {
  check(await clearButton(page).isEnabled(), `the button is off; ${shownText(await readPage(page))}`);
  await clearButton(page).click();
  const question = page.getByRole('alertdialog');
  await question.waitFor({ state: 'visible', timeout: 15_000 });
  const asked = new RegExp(`frees ${SIZE}`).exec(await question.innerText());
  check(asked, 'the question names no size');
  await question.getByRole('button', { name: 'Clear stored models', exact: true }).click();
  const now = await until(() => readPage(page), ({ freed, used }) => freed !== null && used !== null, 30_000);
  check(now.freed !== null, `the page does not say what was freed; ${shownText(now)}`);
  // The line about the space is measured once more after clearing.
  await wait(500);
  return { asked: bytesIn(asked[1], asked[2]), ...await readPage(page) };
}

// ---------------------------------------------------------------- one kind

async function runKind(context, kind) {
  const { store, query, reopen, path } = KINDS[kind];
  const url = new URL(`/?perfTrace=1${query}`, opt.url).href;
  const errors = [], notes = [];
  const watch = (page, tab) => {
    page.on('console', message => { if (message.type() === 'error') errors.push(`${tab}: ${message.text().slice(0, 200)} (${message.location().url.replace(opt.url, '')})`); });
    page.on('console', message => { if (message.type() === 'warning') notes.push(`${tab}: ${message.text().slice(0, 160)}`); });
    page.on('pageerror', error => errors.push(`${tab}: ${String(error).slice(0, 200)}`));
  };
  const a = await context.newPage(), b = await context.newPage();
  // Playwright tells every tab that it is visible and has the focus. Tab B has to notice for real that it was in the back.
  await context._connection.toImpl(b).delegate._mainFrameSession._client.send('Emulation.setFocusEmulationEnabled', { enabled: false });
  watch(a, 'A'); watch(b, 'B');
  /** Entries of this kind's store, each with the file it belongs to: its copy was not there before that file was opened. */
  let other = null, target = null;
  /** The file that takes the target's place. Too small to be kept, except by the streamed kind, which keeps every file; then it is the open model. */
  let small = [];
  const here = async () => (await readDisk(b)).filter(entry => entry.store === store);
  /** Open a file and wait until its copy is complete, which is when its size no longer changes. */
  const openAndStore = async (file, known) => {
    const loaded = await openFile(a, files[file]);
    let last = null, quiet = 0;
    const fresh = await until(async () => {
      const now = (await here()).filter(({ name }) => !known.includes(name));
      quiet = now.length && total(now) > 0 && same(now, last) ? quiet + 1 : 0;
      last = now;
      return now;
    }, () => quiet >= 6, 60_000);
    if (quiet < 6 || fresh.length !== 1) {
      const why = await a.evaluate(() => (globalThis.__IFC_LITE_LOAD_TRACE__?.latest()?.spans ?? []).filter(({ name }) => /cache|snapshot/i.test(name)).map(({ name, attrs }) => `${name} ${JSON.stringify(attrs ?? {})}`));
      throw new Error(`${file} has no finished copy in ${store}: ${JSON.stringify(fresh)}; the viewer's record: ${why.join(', ') || 'nothing about storing'}; ${notes.slice(-3).join(' / ')}`);
    }
    return { loaded, copy: fresh[0] };
  };
  try {
    await step(`${kind} 1 a stored copy exists`, async () => {
      await a.goto(url); await b.goto(url);
      const before = await readDisk(b);
      check(before.length === 0, `the profile was not empty: ${JSON.stringify(before)}`);
      ({ copy: other } = await openAndStore('other', []));
      let opened;
      ({ copy: target, loaded: opened } = await openAndStore('target', [other.name]));
      if (reopen) {
        await openFile(a, files.tiny);
        opened = await openFile(a, files.target);
      }
      check(opened.path === path, `opened by "${opened.path}", not by "${path}"`);
      const stored = await here();
      check(stored.length === 2, `${stored.length} copies instead of 2`);
      const elsewhere = (await readDisk(b)).filter(entry => entry.store !== store);
      check(elsewhere.length === 0, `also stored elsewhere: ${JSON.stringify(elsewhere)}`);
      return `target.ifc ${mib(sizes.target)}, open by "${opened.path}"${opened.tier ? `/${opened.tier}` : ''} in ${opened.ms} ms; ${store}: open model ${mib(target.bytes)} in ${target.files} file(s), closed model ${mib(other.bytes)}`;
    });

    await step(`${kind} 2a clearing in tab B keeps the open model's copy`, async () => {
      check(target && other, 'not measured: no stored copy');
      await openStoredModels(b);
      const shown = await until(() => readPage(b), ({ used }) => used !== null, 30_000);
      check(near(shown.used, target.bytes + other.bytes) && near(shown.free, other.bytes) && shown.inUse === 1, `${shownText(shown)}; on disk ${mib(target.bytes)} open and ${mib(other.bytes)} closed`);
      const now = await clear(b), left = await here();
      const kept = left.find(({ name }) => name === target.name);
      const numbers = `asked for ${mib(now.asked)}; ${shownText(now)}; on disk: open model ${kept ? mib(kept.bytes) : 'GONE'}, closed model ${left.some(({ name }) => name === other.name) ? 'STILL THERE' : 'gone'}`;
      if (opt['self-check']) check(!kept, `(self-check expects the wrong outcome) ${numbers}`);
      else check(kept?.bytes === target.bytes && kept.files === target.files, numbers);
      check(left.length === (opt['self-check'] ? 0 : 1) && now.inUse === 1 && now.unchecked === 0 && now.failed === 0, numbers);
      check(near(now.freed, other.bytes) && near(now.used, target.bytes) && now.free === 0, numbers);
      return numbers;
    });

    await step(`${kind} 2b tab A stays usable`, async () => {
      check(target, 'not measured: no open model');
      const from = errors.length;
      const used = await useModel(a, 'target', `${kind}-2b`);
      const cards = await a.locator('[data-viewport-load-error-card]').count();
      check(cards === 0, 'an error card is shown');
      check(errors.length === 0, `${errors.length} console error(s), ${errors.length - from} of them now: ${errors.slice(0, 2).join(' | ')}`);
      return `${used.text}, no error card, 0 console errors since the start`;
    });

    await step(`${kind} 3 closed in tab A, then cleared in tab B`, async () => {
      check(target, 'not measured: no stored copy');
      await openFile(a, files.tiny);
      if (kind === 'streamed') {
        let last = null, quiet = 0;
        small = await until(async () => {
          const now = (await here()).filter(({ name }) => name !== target.name);
          quiet = now.length === 1 && total(now) > 0 && same(now, last) ? quiet + 1 : 0;
          return last = now;
        }, () => quiet >= 6, 30_000);
        check(quiet >= 6, `the small file has no finished copy: ${JSON.stringify(small)}`);
      }
      const held = (await here()).find(({ name }) => name === target.name);
      check(held?.bytes === target.bytes, `the copy is already gone before clearing: ${JSON.stringify(held)}`);
      // Settings has been open in tab B since step 2a. Coming back to the tab has to be enough: nothing is clicked or reopened.
      const asLeft = await readPage(b);
      check(asLeft.used !== null && asLeft.free === 0, `tab B should still show the numbers from before: ${shownText(asLeft)}`);
      const events = await b.evaluate(() => {
        globalThis.__cameBack__ = [];
        window.addEventListener('focus', () => globalThis.__cameBack__.push('focus'));
        document.addEventListener('visibilitychange', () => globalThis.__cameBack__.push(document.visibilityState));
        return document.visibilityState;
      });
      check(events === 'hidden', `tab B is not in the back (${events}), so coming back proves nothing`);
      await wait(1_000);
      await b.bringToFront();
      const shown = await until(() => readPage(b), ({ free }) => free > 0, 15_000);
      const how = `by itself (${(await b.evaluate(() => globalThis.__cameBack__)).join(', ')}), from ${mib(asLeft.free)} to ${mib(shown.free)} to clear`;
      check(shown.free > 0, `the number did not change after coming back to the tab: ${shownText(shown)}; ${how}`);
      check(near(shown.free, target.bytes) && near(shown.used, target.bytes + total(small)) && shown.inUse === small.length, `${shownText(shown)}; on disk ${mib(target.bytes)} closed and ${mib(total(small))} open`);
      const now = await clear(b), left = await here();
      const numbers = `new space shown ${how}; before ${mib(shown.used)} used, then ${shownText(now)}; on disk ${left.some(({ name }) => name === target.name) ? 'closed model STILL THERE' : 'closed model gone'}, ${left.length} entries, ${mib(total(left))}${small.length ? ' (the small file that is open now)' : ''}`;
      check(same(left, small) && now.used < shown.used && near(now.used, total(small)) && now.free === 0 && near(now.freed, target.bytes) && now.inUse === small.length && now.unchecked + now.failed === 0, numbers);
      return numbers;
    });

    await step(`${kind} 4 the same file opens again and is stored again`, async () => {
      check(target, 'not measured: no stored copy before');
      const before = await here();
      check(same(before, small), `${before.length} entries before opening instead of ${small.length}`);
      const { loaded, copy } = await openAndStore('target', small.map(({ name }) => name));
      check(loaded.path === 'wasm', `opened by "${loaded.path}", although nothing was stored`);
      const used = await useModel(a, 'target', `${kind}-4`);
      check(await a.locator('[data-viewport-load-error-card]').count() === 0, 'an error card is shown');
      check(errors.length === 0, `${errors.length} console error(s): ${errors.slice(0, 2).join(' | ')}`);
      return `read anew ("${loaded.path}") in ${loaded.ms} ms, new copy ${mib(copy.bytes)} in ${copy.files} file(s), before ${mib(target.bytes)}; ${used.text}`;
    });
  } finally {
    await a.close(); await b.close();
  }
}

// ---------------------------------------------------------------- run

const { chromium } = createRequire(join(resolve(opt.repo), 'package.json'))('@playwright/test');
for (const kind of kinds) {
  // A profile of its own for each kind, so that nothing is left over from the one before.
  const profile = mkdtempSync(join(work, `profile-${kind}-`));
  let context;
  const ready = await step(`${kind} 0 browser`, async () => {
    context = await chromium.launchPersistentContext(profile, {
      ...(opt.executable ? { executablePath: opt.executable } : { channel: opt.channel }), headless: opt.headless, locale: 'en-US', viewport: { width: 1440, height: 900 }, timeout: 60_000,
      args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...opt['chrome-args'].split(' ').filter(Boolean)],
    });
    // Only the hosted viewer has this script. Its absence here would count as a console error.
    await context.route('**/_vercel/**', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
    await context.addInitScript(() => { try { localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'acknowledged'); } catch { /* about:blank has no storage */ } });
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(opt.url);
    const gpu = await page.evaluate(async () => {
      const info = (await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }))?.info;
      return { gpu: info ? `${info.vendor} ${info.architecture}`.trim() : null, locks: Boolean(navigator.locks), agent: navigator.userAgent };
    });
    check(gpu.gpu && gpu.locks, `no WebGPU or no Web Locks: ${JSON.stringify(gpu)}`);
    return `${/Chrome\/[\d.]+/.exec(gpu.agent)?.[0]} (${context.browser()?.version() ?? 'version not told'}), GPU ${gpu.gpu}, ${opt.headless ? 'headless' : 'with window'}`;
  });
  if (!ready) for (const name of ['1', '2a', '2b', '3', '4']) await step(`${kind} ${name}`, () => { throw new Error('not measured: no browser'); });
  else await runKind(context, kind).catch(error => { failed++; console.log(`FAIL  ${kind}: the run broke off: ${String(error).slice(0, 300)}`); });
  await context?.close().catch(error => console.log(`note: the browser did not close: ${String(error).slice(0, 200)}`));
  rmSync(profile, { recursive: true, force: true });
}
console.log(`\n${failed ? 'FAIL' : 'PASS'}  ${passed} passed, ${failed} failed, kinds: ${kinds.join(', ')}, ${((Date.now() - started) / 1000).toFixed(0)} s${opt['self-check'] ? ' (self-check: FAIL is the right result)' : ''}`);
process.exitCode = failed || !passed ? 1 : 0;
