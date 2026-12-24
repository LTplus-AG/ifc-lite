// One scan and its lookups in a process of its own. Prints one line of JSON.
import { createHash } from 'node:crypto';
import { openAsBlob, readFileSync, statSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { GROUP, HEADER, kinds, record } from './shape.mjs';
const [root, path, kind, count, limit] = process.argv.slice(2), n = Number(count);
const from = name => import(pathToFileURL(`${root}/apps/viewer/src/lib/unbounded/${name}`).href);
const wasm = await import(pathToFileURL(`${root}/packages/wasm/pkg/ifc-lite.js`).href);
wasm.initSync({ module: readFileSync(`${root}/packages/wasm/pkg/ifc-lite_bg.wasm`) });
const { scanFile } = await from('unbounded-file-scan.ts'), { EntityBlockIndex } = await from('entity-block-index.ts');
const { fetchStepRecords } = await from('step-record-fetch.ts'), { meshSparseTile } = await from('unbounded-sparse-tile.ts');
const { encodeTilePayload } = await from('tile-codec.ts');
const file = await openAsBlob(path), out = { kind, MB: Math.round(statSync(path).size / 1e6), records: n };
const frame = { lengthScale: 1, needsShift: false, rtcZup: [0, 0, 0] };
const timed = async work => { const t = performance.now(); const value = await work(); return [value, Math.round(performance.now() - t)]; };
try {
  const [result, ms] = await timed(async () => {
    const scan = scanFile(file, frame, limit ? Number(limit) : undefined);
    let step = await scan.next();
    while (!step.done) step = await scan.next();
    return step.value;
  });
  const { blocks } = result, index = EntityBlockIndex.fromSerialized(blocks), hash = createHash('sha256');
  for (const key of ['minIds', 'maxIds', 'startLo', 'startHi', 'byteLens']) hash.update(blocks[key]);
  Object.assign(out, { scanMs: ms, blocks: blocks.count, blocksSha: hash.digest('hex').slice(0, 12), products: result.totalProducts });
  if (process.env.SCAN_ONLY) { console.log(JSON.stringify(out)); process.exit(0); }
  // Single records, spread over the file.
  const at = Array.from({ length: 300 }, (_, k) => Math.floor(n / GROUP * k / 300) * GROUP + [0, 1, 4, 9][k % 4]);
  let spans = 0, bytes = 0;
  for (const i of at) for (const span of index.findSpansForId(kinds[kind].id(i, n))) { spans++; bytes += span.byteLength; }
  Object.assign(out, { spansPerId: +(spans / at.length).toFixed(2), KiBPerId: +(bytes / at.length / 1024).toFixed(1) });
  if (bytes / at.length < 4 * 1024 * 1024) {
    let right = 0;
    const [, lookupMs] = await timed(async () => {
      for (const i of at) {
        const id = kinds[kind].id(i, n), { records } = await fetchStepRecords(file, index, [id], 2 ** 26);
        if (records.get(id)?.body.includes(`'r${i}'`)) right++;
      }
    });
    Object.assign(out, { foundOf300: right, lookupMs });
  }
  // Tiles of 128 neighbouring walls.
  const none = new Uint32Array(), empty = async () => ({ voidKeys: none, voidVals: none, styleKeys: none, styleVals: none, matKeys: none, matVals: none, typeKeys: none, typeVals: none });
  const tiles = createHash('sha256');
  let failed = 0, drawn = 0;
  const [, tilesMs] = await timed(async () => {
    for (let t = 0; t < 5; t++) {
      const first = Math.floor(n / GROUP * t / 5), productIds = Uint32Array.from({ length: 128 }, (_, k) => kinds[kind].id((first + k) * GROUP, n));
      const mesh = await meshSparseTile({ file, index, lookup: empty }, { ...frame, preamble: new TextEncoder().encode(HEADER), planeAngleToRadians: 1, repMapIds: none }, { tileId: t + 1, productIds, originYup: [0, 0, 0] });
      failed += mesh.failedProducts.length + mesh.missingProducts.length;
      drawn += mesh.tile.productIds.length;
      tiles.update(new Uint8Array(encodeTilePayload(mesh.tile)));
    }
  });
  Object.assign(out, { wallsDrawn: drawn, wallsFailed: failed, tilesMs, tilesSha: tiles.digest('hex').slice(0, 12) });
} catch (error) { out.error = String(error); }
out.peakMiB = Math.round(process.resourceUsage().maxRSS / 1024);
console.log(JSON.stringify(out));
