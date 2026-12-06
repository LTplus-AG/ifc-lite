/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Node `worker_threads` worker for multi-threaded `@ifc-lite/wasm` benchmarking.
 * Mirrors the browser geometry worker pool: holds one `IfcAPI` instance per
 * worker, installs shared source bytes + entity index + prepass columns once
 * per file, processes dynamic job chunks via `processGeometryBatchFromSource`,
 * and transfers JS-accessible Float32Array positions + Uint32Array indices
 * back to the main thread.
 */

import { parentPort, workerData } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';
import { isExcludedType } from './engine-bench-metrics.mjs';

if (!parentPort) {
  throw new Error('engine-bench-wasm-worker must run inside a worker_thread');
}

// Suppress WASM console diagnostics so worker stdout stays clean for JSON IPC.
console.log = () => {};
console.warn = () => {};

const wasmJsMod = await import(pathToFileURL(workerData.wasmJsPath).href);
const initWasm = wasmJsMod.default;
const { IfcAPI } = wasmJsMod;
await initWasm({ module_or_path: workerData.wasmModule });

const api = new IfcAPI();
let activeMeta = null;
let activeStyles = null;

function applyColumns(columns) {
  if (!columns) return;
  api.setReferencedRepmaps(columns.referencedRepmaps);
  api.setInstantiatedTypeIds(columns.instantiatedTypeIds);
  api.setMaterialLayerIndex(
    columns.mliElementIds,
    columns.mliAxis,
    columns.mliLayerCounts,
    columns.mliDirectionSense,
    columns.mliOffset,
    columns.mliLayerMaterialIds,
    columns.mliLayerThicknesses,
  );
}

function handleSetup(msg) {
  api.clearPrePassCache();
  const srcBytes = new Uint8Array(msg.sourceSab, 0, msg.sourceByteLength);
  api.setSourceBytes(srcBytes);

  const ids = new Uint32Array(msg.indexIdsSab, 0, msg.indexLen);
  const starts = new Uint32Array(msg.indexStartsSab, 0, msg.indexLen);
  const lengths = new Uint32Array(msg.indexLengthsSab, 0, msg.indexLen);
  api.setEntityIndex(ids, starts, lengths);

  applyColumns(msg.columns);
  activeMeta = msg.meta;
  activeStyles = msg.styles;
}

function handleBatch(msg) {
  const m = activeMeta;
  const s = activeStyles;
  const collection = api.processGeometryBatchFromSource(
    msg.jobs,
    m.unitScale,
    m.rtcX,
    m.rtcY,
    m.rtcZ,
    m.needsShift,
    s.voidKeys,
    s.voidCounts,
    s.voidValues,
    s.styleIds,
    s.styleColors,
    m.planeAngleToRadians,
    s.materialElementIds,
    s.materialColorCounts,
    s.materialColors,
  );
  const out = [];
  const transfer = [];
  try {
    const len = collection.length;
    for (let i = 0; i < len; i++) {
      const mesh = collection.takeMesh(i);
      if (!mesh) continue;
      try {
        if (mesh.geometryClass === 2) continue;
        const ifcType = mesh.ifcType || 'Unknown';
        if (isExcludedType(ifcType)) continue;
        const positions = mesh.positions;
        const indices = mesh.indices;
        if (positions.length === 0 || indices.length < 3) continue;
        const entry = {
          expressId: mesh.expressId,
          ifcType,
          positions,
          indices,
        };
        transfer.push(positions.buffer, indices.buffer);
        if (msg.needOrigin) {
          const origin = mesh.origin;
          entry.origin = origin;
          transfer.push(origin.buffer);
        }
        out.push(entry);
      } finally {
        mesh.free();
      }
    }
  } finally {
    collection.free();
  }
  return { out, transfer };
}

parentPort.on('message', (msg) => {
  try {
    if (msg.type === 'setup') {
      handleSetup(msg);
      parentPort.postMessage({ type: 'setup-ok', id: msg.id });
    } else if (msg.type === 'set-source') {
      api.clearPrePassCache();
      api.setSourceBytes(new Uint8Array(msg.sourceSab, 0, msg.sourceByteLength));
      parentPort.postMessage({ type: 'set-source-ok', id: msg.id });
    } else if (msg.type === 'scan-shard') {
      const s = api.scanEntityIndexShardFromSource(msg.rangeStart, msg.rangeEnd);
      parentPort.postMessage(
        { type: 'scan-shard-ok', id: msg.id, ids: s.ids, starts: s.starts, lengths: s.lengths, classes: s.classes, handoff: s.handoff },
        [s.ids.buffer, s.starts.buffer, s.lengths.buffer, s.classes.buffer],
      );
    } else if (msg.type === 'set-index') {
      api.setEntityIndex(
        new Uint32Array(msg.indexIdsSab, 0, msg.indexLen),
        new Uint32Array(msg.indexStartsSab, 0, msg.indexLen),
        new Uint32Array(msg.indexLengthsSab, 0, msg.indexLen),
      );
      parentPort.postMessage({ type: 'set-index-ok', id: msg.id });
    } else if (msg.type === 'resolve-styles-shard') {
      const r = api.resolveStyledItemsShardFromSource(msg.spans);
      parentPort.postMessage(
        { type: 'resolve-styles-ok', id: msg.id, orphanIds: r.orphanIds, orphanColors: r.orphanColors, geomIds: r.geomIds, geomColors: r.geomColors },
        [r.orphanIds.buffer, r.orphanColors.buffer, r.geomIds.buffer, r.geomColors.buffer],
      );
    } else if (msg.type === 'finalize-styles') {
      const p = api.finalizePrepassStylesFromSource(
        msg.orphanIds, msg.orphanColors, msg.geomIds, msg.geomColors,
        msg.colourMapSpans, msg.materialDefSpans, msg.relMaterialSpans,
        msg.voidSpans, msg.fillsSpans, msg.aggregateSpans, msg.planeAngleToRadians,
      );
      const styles = {
        voidKeys: p.voidKeys, voidCounts: p.voidCounts, voidValues: p.voidValues,
        styleIds: p.styleIds, styleColors: p.styleColors,
        materialElementIds: p.materialElementIds ?? null,
        materialColorCounts: p.materialColorCounts ?? null,
        materialColors: p.materialColors ?? null,
      };
      const transfer = [
        styles.voidKeys.buffer, styles.voidCounts.buffer, styles.voidValues.buffer,
        styles.styleIds.buffer, styles.styleColors.buffer,
      ];
      if (styles.materialElementIds) transfer.push(styles.materialElementIds.buffer);
      if (styles.materialColorCounts) transfer.push(styles.materialColorCounts.buffer);
      if (styles.materialColors) transfer.push(styles.materialColors.buffer);
      parentPort.postMessage({ type: 'finalize-styles-ok', id: msg.id, styles }, transfer);
    } else if (msg.type === 'set-meta') {
      applyColumns(msg.columns);
      activeMeta = msg.meta;
      activeStyles = msg.styles;
      parentPort.postMessage({ type: 'set-meta-ok', id: msg.id });
    } else if (msg.type === 'batch') {
      const { out, transfer } = handleBatch(msg);
      parentPort.postMessage({ type: 'batch-ok', id: msg.id, meshes: out }, transfer);
    } else if (msg.type === 'clear') {
      api.clearPrePassCache();
      activeMeta = null;
      activeStyles = null;
      parentPort.postMessage({ type: 'clear-ok', id: msg.id });
    }
  } catch (err) {
    parentPort.postMessage({ type: 'error', id: msg.id, error: String(err?.stack || err) });
  }
});

parentPort.postMessage({ type: 'ready' });
