#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single-file benchmark driver for `web-ifc` (latest npm installed in an
 * isolated directory outside the repo).
 *
 * Methodology: OpenModel (parse) + wall/slab query + StreamAllMeshes with
 * GetGeometry / GetVertexArray / GetIndexArray (JS-accessible arrays),
 * applying the canonical 5-type exclude list. Volume is computed outside the
 * timed window so timing stays pure.
 */

import { readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { computeProductVolumeM3, EXCLUDE_TYPES_UPPER_SET, roundTo } from './engine-bench-metrics.mjs';

function parseArgs(argv) {
  const out = {
    file: null,
    iters: 1,
    warmup: 0,
    volume: false,
    mode: null,
    webifcDir: process.env.ENGINE_BENCH_WEBIFC_DIR || join(homedir(), 'delusion09-webifc'),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--iters') out.iters = Number(argv[++i]);
    else if (a === '--warmup') out.warmup = Number(argv[++i]);
    else if (a === '--volume') out.volume = true;
    else if (a === '--mode') out.mode = argv[++i];
    else if (a === '--webifc-dir') out.webifcDir = argv[++i];
    else if (!a.startsWith('--')) out.file = a;
    else throw new Error(`unknown flag: ${a}`);
  }
  if (!out.file) throw new Error('missing IFC file path');
  return out;
}

async function loadWebIfc(webifcDir) {
  const pkgJsonPath = resolve(webifcDir, 'node_modules/web-ifc/package.json');
  const pkg = JSON.parse(await readFile(pkgJsonPath, 'utf8'));
  const entry = resolve(webifcDir, 'node_modules/web-ifc/web-ifc-api-node.js');
  const mod = await import(pathToFileURL(entry).href);
  return { WebIFC: mod, version: pkg.version ?? 'unknown' };
}

function buildTypeMap(WebIFC) {
  const map = new Map();
  for (const [key, value] of Object.entries(WebIFC)) {
    if (typeof value === 'number' && key.startsWith('IFC') && key === key.toUpperCase()) {
      map.set(value, key);
    }
  }
  return map;
}

function measureOnce(WebIFC, api, typeIdToName, bytes, captureForVolume) {
  const t0 = performance.now();
  const modelID = api.OpenModel(bytes);
  const tParseMs = performance.now() - t0;

  const tq0 = performance.now();
  const countType = (code) => (typeof code === 'number' ? api.GetLineIDsWithType(modelID, code, false).size() : 0);
  const walls = countType(WebIFC.IFCWALL) + countType(WebIFC.IFCWALLSTANDARDCASE) + countType(WebIFC.IFCWALLELEMENTEDCASE);
  const slabs = countType(WebIFC.IFCSLAB) + countType(WebIFC.IFCSLABELEMENTEDCASE);
  const tQueryMs = performance.now() - tq0;

  let products = 0;
  let vertices = 0;
  let triangles = 0;
  const byType = {};
  const captured = captureForVolume ? new Map() : null;

  const tg0 = performance.now();
  try {
    api.StreamAllMeshes(modelID, (mesh) => {
      const typeId = api.GetLineType(modelID, mesh.expressID);
      const typeName = typeIdToName.get(typeId) ?? 'UNKNOWN';
      if (EXCLUDE_TYPES_UPPER_SET.has(typeName)) return;
      const placed = mesh.geometries;
      const nPlaced = placed.size();
      let prodTris = 0;
      for (let j = 0; j < nPlaced; j++) {
        const pg = placed.get(j);
        const geom = api.GetGeometry(modelID, pg.geometryExpressID);
        const verts = api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
        const indices = api.GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize());
        vertices += verts.length / 6;
        const t = indices.length / 3;
        triangles += t;
        prodTris += t;
        geom.delete();
      }
      if (prodTris > 0) {
        products += 1;
        byType[typeName] = (byType[typeName] ?? 0) + 1;
      }
    });
  } finally {
    // End timed geometry before optional untimed volume capture.
  }
  const tGeomMs = performance.now() - tg0;

  let volumeM3 = null;
  if (captured) {
    api.StreamAllMeshes(modelID, (mesh) => {
      const typeId = api.GetLineType(modelID, mesh.expressID);
      const typeName = typeIdToName.get(typeId) ?? 'UNKNOWN';
      if (EXCLUDE_TYPES_UPPER_SET.has(typeName)) return;
      const placed = mesh.geometries;
      const list = [];
      for (let j = 0; j < placed.size(); j++) {
        const pg = placed.get(j);
        const geom = api.GetGeometry(modelID, pg.geometryExpressID);
        const verts = api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
        const indices = api.GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize());
        list.push({
          positions: new Float32Array(verts),
          indices: new Uint32Array(indices),
          stride: 6,
          matrix: Array.from(pg.flatTransformation),
        });
        geom.delete();
      }
      if (list.some(({ indices }) => indices.length >= 3)) captured.set(mesh.expressID, list);
    });
    let totalVol = 0;
    for (const list of captured.values()) totalVol += computeProductVolumeM3(list);
    volumeM3 = roundTo(totalVol, 6);
  }

  api.CloseModel(modelID);
  return {
    tParseMs,
    tQueryMs,
    tGeomMs,
    tTotalMs: tParseMs + tQueryMs + tGeomMs,
    products,
    productIds: captured ? [...captured.keys()].sort((a, b) => a - b) : null,
    vertices,
    triangles,
    volumeM3,
    walls,
    slabs,
    byType,
  };
}

async function main() {
  const cli = parseArgs(process.argv.slice(2));
  const { WebIFC, version } = await loadWebIfc(cli.webifcDir);
  const api = new WebIFC.IfcAPI();
  await api.Init();
  api.SetLogLevel(WebIFC.LogLevel.LOG_LEVEL_OFF);
  const typeIdToName = buildTypeMap(WebIFC);

  const buf = await readFile(cli.file);
  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  const fileName = basename(cli.file);

  for (let w = 0; w < cli.warmup; w++) {
    measureOnce(WebIFC, api, typeIdToName, bytes, false);
  }

  const rows = [];
  for (let iter = 0; iter < cli.iters; iter++) {
    const captureVol = cli.volume && iter === cli.iters - 1;
    const r = measureOnce(WebIFC, api, typeIdToName, bytes, captureVol);
    rows.push({
      engine: 'webifc',
      version,
      threads: 1,
      file: fileName,
      sizeBytes: bytes.byteLength,
      mode: cli.mode ?? (cli.warmup === 0 && iter === 0 ? 'cold' : 'warm'),
      iter,
      ...r,
    });
  }
  process.stdout.write(`${JSON.stringify(rows)}\n`);
}

main().catch((err) => {
  process.stderr.write(`engine-bench-webifc: ${err?.stack || err}\n`);
  process.exit(1);
});
