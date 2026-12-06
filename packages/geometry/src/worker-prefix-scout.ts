/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worker-side progressive prefix scout and inline V8/WASM tier-up warm-up.
 *
 * Runs inside `geometry.worker.ts` so it shares the already-initialized WASM
 * instance and adds zero bytes to the viewer's eager JS bundle:
 *  - `warmup-inline`: prepasses + meshes a ~900 B synthetic IFC4 wall once at
 *    idle so V8 TurboFan compiles the hot prepass/mesher paths before a file is
 *    picked (cuts first-call WASM latency ~8-10x with zero network fetch).
 *  - `prefix-scout`: reads ONLY the first `prefixBytes` (e.g. 1-1.5 MiB) of a
 *    picked `.ifc` File, trims cleanly to a STEP record boundary, runs the exact
 *    WASM prepass + `processGeometryBatchFromSource` on up to `maxJobs` strided
 *    void-free structural elements, and returns real meshes in ~10-25 ms while
 *    the full authoritative pipeline reads and meshes the whole file in parallel.
 */

import type { IfcAPI } from '@ifc-lite/wasm';
import type { CoordinateInfo, MeshData, TessellationQuality } from './types.js';
import { CoordinateHandler } from './coordinate-handler.js';
import { resolveRtcFrame } from './rtc-frame.js';
import { processBatchBounds } from './worker-batch-meshes.js';
import { ownedWasmBuffer } from './wasm-owned-buffer.js';
import { readSpecularMaterial } from './mesh-specular.js';
import { applyStyleFinishes, forgetAppliedFinishes } from './style-finishes.js';

export interface GeometryWorkerWarmupInlineMessage {
  type: 'warmup-inline';
}

export interface GeometryWorkerPrefixScoutMessage {
  type: 'prefix-scout';
  file: Blob;
  prefixBytes: number;
  maxJobs: number;
  mergeLayers: boolean;
  skipSmallCuts: boolean;
  tessellationQuality: TessellationQuality | null;
}

export interface PrefixScoutMeta {
  unitScale: number;
  rtcOffset: [number, number, number];
  needsShift: boolean;
  siteOrigin?: [number, number, number];
  buildingRotation?: number | null;
}

export interface GeometryWorkerScoutResultMessage {
  type: 'scout-result';
  meshes: MeshData[];
  meta?: PrefixScoutMeta;
  coordinateInfo?: CoordinateInfo;
  elapsedMs: number;
}

/** Minimal valid IFC4 extruded wall (~900 B) for zero-fetch WASM JIT warm-up. */
const WARM_TINY_IFC = new TextEncoder().encode([
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition[DesignTransferView]'),'2;1');",
  "FILE_NAME('warm.ifc','2026-01-01T00:00:00',$,$,'ifc-lite','ifc-lite','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0KhR8hr7H8eewFRKm6V1bJ',$,'P',$,$,$,$,(#8),#4);",
  '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#3=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);',
  '#4=IFCUNITASSIGNMENT((#2,#3));',
  '#5=IFCCARTESIANPOINT((0.,0.,0.));',
  '#6=IFCDIRECTION((0.,0.,1.));',
  '#7=IFCDIRECTION((1.,0.,0.));',
  '#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,\'Model\',3,1.E-05,#9,$);',
  '#9=IFCAXIS2PLACEMENT3D(#5,#6,#7);',
  '#10=IFCLOCALPLACEMENT($,#9);',
  '#11=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.2);',
  '#12=IFCEXTRUDEDAREASOLID(#11,#9,#6,3.);',
  "#13=IFCSHAPEREPRESENTATION(#8,'Body','SweptSolid',(#12));",
  '#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));',
  "#15=IFCWALL('1KhR8hr7H8eewFRKm6V1bJ',$,'W',$,$,#10,#14,$,.STANDARD.);",
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n'));

const SCOUT_DISABLED_TYPES = ['IFCSPACE', 'IFCOPENINGELEMENT'];
const EMPTY_U32 = new Uint32Array(0);
const EMPTY_U8 = new Uint8Array(0);

/** Check whether the first bytes look like an ASCII IFC STEP file. */
export function hasStepPrefix(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.byteLength, 4096);
  let start = 0;
  if (limit >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  const head = new TextDecoder('latin1').decode(bytes.subarray(start, limit));
  const trimmed = head.replace(/^\s*(?:\/\*[\s\S]*?\*\/\s*)*/, '');
  return /^ISO[- ]?10303-21/i.test(trimmed);
}

/** Trim a truncated STEP prefix back to the last complete `;` line terminator. */
export function trimToStepRecord(bytes: Uint8Array): Uint8Array {
  for (let i = bytes.byteLength - 1; i > 0; i--) {
    if (bytes[i] === 0x0a && bytes[i - 1] === 0x3b) return bytes.subarray(0, i + 1);
    if (bytes[i] === 0x0a && i >= 2 && bytes[i - 1] === 0x0d && bytes[i - 2] === 0x3b) return bytes.subarray(0, i + 1);
  }
  return bytes;
}

/**
 * Pick up to `maxJobs` evenly-strided void-free jobs from `[id, start, len]` triples.
 * Striding spans the prefix's building footprint rather than clustering on adjacent details;
 * skipping void hosts avoids slow CSG booleans on the first-paint frame.
 */
export function selectScoutJobs(jobs: Uint32Array, voidHostIds: ReadonlySet<number>, maxJobs: number): Uint32Array {
  const totalJobs = Math.floor(jobs.length / 3);
  if (totalJobs === 0 || maxJobs <= 0) return EMPTY_U32;
  const target = Math.min(totalJobs, maxJobs);
  const picked: number[] = [];
  const chosen = new Set<number>();
  const stride = Math.max(1, Math.floor(totalJobs / target));
  for (let j = 0; j < totalJobs && picked.length < target * 3; j += stride) {
    const id = jobs[j * 3];
    if (voidHostIds.has(id)) continue;
    chosen.add(j);
    picked.push(id, jobs[j * 3 + 1], jobs[j * 3 + 2]);
  }
  if (picked.length < target * 3) {
    for (let j = 0; j < totalJobs && picked.length < target * 3; j++) {
      if (chosen.has(j)) continue;
      const id = jobs[j * 3];
      if (voidHostIds.has(id)) continue;
      picked.push(id, jobs[j * 3 + 1], jobs[j * 3 + 2]);
    }
  }
  return new Uint32Array(picked);
}

interface ScoutPrepassEvent {
  type?: string;
  unitScale?: number;
  unitRefused?: boolean;
  planeAngleToRadians?: number;
  rtcOffset?: Float64Array | number[];
  needsShift?: boolean;
  siteOrigin?: Float64Array | number[];
  buildingRotation?: number | null;
  ids?: Uint32Array;
  starts?: Uint32Array;
  lengths?: Uint32Array;
  voidKeys?: Uint32Array;
  voidCounts?: Uint32Array;
  voidValues?: Uint32Array;
  styleIds?: Uint32Array;
  styleColors?: Uint8Array;
  styleFinishes?: Float32Array;
  materialElementIds?: Uint32Array;
  materialColorCounts?: Uint32Array;
  materialColors?: Uint8Array;
  jobs?: Uint32Array;
}

type ScoutWasmApi = IfcAPI & {
  buildPrePassStreaming(bytes: Uint8Array, onEvent: (ev: unknown) => void, chunkSize?: number, disabledTypes?: string[], skipTypeGeometry?: boolean): void;
  setSourceBytes?(bytes: Uint8Array): void;
  processGeometryBatchFromSource?: (...args: unknown[]) => ReturnType<IfcAPI['processGeometryBatch']>;
  setMergeLayers?(enabled: boolean): void;
  setTessellationQuality?(level: string): void;
  setSkipSmallCuts?(enabled: boolean): void;
};

function runScoutBatch(api: ScoutWasmApi, bytes: Uint8Array, maxJobs: number, disabledTypes?: string[]): {
  meshes: MeshData[];
  transfers: Transferable[];
  meta?: PrefixScoutMeta;
  coordinateInfo?: CoordinateInfo;
} {
  let meta: ScoutPrepassEvent | undefined;
  let index: ScoutPrepassEvent | undefined;
  let styles: ScoutPrepassEvent | undefined;
  let firstJobs: Uint32Array | undefined;

  forgetAppliedFinishes(api);
  api.buildPrePassStreaming(bytes, (raw: unknown) => {
    const ev = raw as ScoutPrepassEvent | null;
    if (!ev?.type) return;
    if (ev.type === 'meta') meta = ev;
    else if (ev.type === 'entity-index') index = ev;
    else if (ev.type === 'styles') styles = ev;
    else if (ev.type === 'jobs' && !firstJobs && ev.jobs && ev.jobs.length > 0) firstJobs = ev.jobs;
  }, 50_000, disabledTypes, true);

  if (!meta || meta.unitRefused || !index?.ids || !index.starts || !index.lengths || !firstJobs) {
    return { meshes: [], transfers: [] };
  }
  const voidSet = new Set<number>(styles?.voidKeys ?? EMPTY_U32);
  const picked = selectScoutJobs(firstJobs, voidSet, maxJobs);
  if (picked.length === 0) return { meshes: [], transfers: [] };

  api.setEntityIndex(index.ids, index.starts, index.lengths);
  if (styles?.styleFinishes && styles.styleFinishes.length > 0) {
    applyStyleFinishes(api, styles.styleIds ?? EMPTY_U32, styles.styleFinishes);
  }
  const rtc = meta.rtcOffset ?? [0, 0, 0];
  const args: unknown[] = [
    picked,
    meta.unitScale ?? 1,
    rtc[0] ?? 0, rtc[1] ?? 0, rtc[2] ?? 0,
    meta.needsShift === true,
    styles?.voidKeys ?? EMPTY_U32,
    styles?.voidCounts ?? EMPTY_U32,
    styles?.voidValues ?? EMPTY_U32,
    styles?.styleIds ?? EMPTY_U32,
    styles?.styleColors ?? EMPTY_U8,
    meta.planeAngleToRadians ?? 1.0,
    styles?.materialElementIds ?? EMPTY_U32,
    styles?.materialColorCounts ?? EMPTY_U32,
    styles?.materialColors ?? EMPTY_U8,
  ];
  let collection: ReturnType<IfcAPI['processGeometryBatch']>;
  if (typeof api.setSourceBytes === 'function' && typeof api.processGeometryBatchFromSource === 'function') {
    api.setSourceBytes(bytes);
    collection = api.processGeometryBatchFromSource(...args);
  } else {
    collection = api.processGeometryBatch(bytes, ...(args as Parameters<IfcAPI['processGeometryBatch']> extends [unknown, ...infer Rest] ? Rest : never));
  }

  const meshes: MeshData[] = [];
  const transfers: Transferable[] = [];
  try {
    const count = collection.length;
    for (let i = 0; i < count; i++) {
      const mesh = collection.takeMesh ? collection.takeMesh(i) : collection.get(i);
      if (!mesh) continue;
      try {
        const positions = mesh.positions;
        const normals = mesh.normals;
        const indices = mesh.indices;
        if (positions.length === 0 || indices.length === 0) continue;
        const color = mesh.color;
        const originArr = mesh.origin;
        const origin: [number, number, number] | undefined =
          originArr && originArr.length === 3 && (originArr[0] || originArr[1] || originArr[2])
            ? [originArr[0], originArr[1], originArr[2]]
            : undefined;
        const specularMaterial = readSpecularMaterial(mesh);
        const meshData: MeshData = {
          expressId: mesh.expressId,
          ifcType: mesh.ifcType,
          positions, normals, indices,
          color: [color[0], color[1], color[2], color[3]],
          ...(origin ? { origin } : {}),
          geometryClass: mesh.geometryClass ?? 0,
          ...(mesh.geometryItemId !== undefined ? { geometryItemId: mesh.geometryItemId } : {}),
          ...(mesh.materialId !== undefined ? { materialId: mesh.materialId } : {}),
          ...(specularMaterial ? { material: specularMaterial } : {}),
        };
        transfers.push(ownedWasmBuffer(positions), ownedWasmBuffer(normals), ownedWasmBuffer(indices));
        meshes.push(meshData);
      } finally {
        mesh.free();
      }
    }
  } finally {
    collection.free();
  }

  const site = meta.siteOrigin;
  const scoutMeta: PrefixScoutMeta = {
    unitScale: meta.unitScale ?? 1,
    rtcOffset: [rtc[0] ?? 0, rtc[1] ?? 0, rtc[2] ?? 0],
    needsShift: meta.needsShift === true,
    ...(site && site.length >= 3 ? { siteOrigin: [site[0], site[1], site[2]] as [number, number, number] } : {}),
    ...(meta.buildingRotation !== undefined ? { buildingRotation: meta.buildingRotation } : {}),
  };
  let coordinateInfo: CoordinateInfo | undefined;
  if (meshes.length > 0) {
    const coordinator = new CoordinateHandler();
    const frame = resolveRtcFrame({ rtcOffset: new Float64Array(scoutMeta.rtcOffset), needsShift: scoutMeta.needsShift });
    coordinator.setWasmMetadata(
      scoutMeta.unitScale,
      frame.needsShift ? { x: frame.x, y: frame.y, z: frame.z } : null,
      frame,
      scoutMeta.siteOrigin ? new Float64Array(scoutMeta.siteOrigin) : undefined,
    );
    processBatchBounds(coordinator, meshes);
    coordinateInfo = coordinator.getCurrentCoordinateInfo() ?? undefined;
  }
  return { meshes, transfers, meta: scoutMeta, coordinateInfo };
}

/** Run the one-shot inline synthetic warm-up to tier up V8 WASM JIT before a user picks a file. */
export function runInlineWarmup(api: IfcAPI): void {
  try {
    runScoutBatch(api as ScoutWasmApi, WARM_TINY_IFC, 2);
  } catch (err) {
    console.warn('[Worker] inline warmup skipped:', err);
  }
}

function postScoutMessage(msg: GeometryWorkerScoutResultMessage, transfer?: Transferable[]): void {
  Reflect.apply(self.postMessage, self, transfer ? [msg, transfer] : [msg]);
}

/** Read and mesh a bounded STEP prefix on this worker and post `scout-result`. */
export async function handlePrefixScout(api: IfcAPI, msg: GeometryWorkerPrefixScoutMessage): Promise<void> {
  const startedAt = performance.now();
  try {
    const truncated = msg.file.size > msg.prefixBytes;
    const slice = truncated ? msg.file.slice(0, msg.prefixBytes) : msg.file;
    const raw = new Uint8Array(await slice.arrayBuffer());
    if (!hasStepPrefix(raw)) {
      postScoutMessage({ type: 'scout-result', meshes: [], elapsedMs: performance.now() - startedAt });
      return;
    }
    const bytes = truncated ? trimToStepRecord(raw) : raw;
    const wasm = api as ScoutWasmApi;
    wasm.setMergeLayers?.(msg.mergeLayers);
    wasm.setSkipSmallCuts?.(msg.skipSmallCuts);
    if (msg.tessellationQuality) wasm.setTessellationQuality?.(msg.tessellationQuality);
    let result = runScoutBatch(wasm, bytes, msg.maxJobs, SCOUT_DISABLED_TYPES);
    const fallbackBytes = 1536 * 1024;
    if (result.meshes.length === 0 && truncated && msg.prefixBytes < fallbackBytes) {
      const widerTruncated = msg.file.size > fallbackBytes;
      const widerRaw = new Uint8Array(await (widerTruncated ? msg.file.slice(0, fallbackBytes) : msg.file).arrayBuffer());
      const widerBytes = widerTruncated ? trimToStepRecord(widerRaw) : widerRaw;
      result = runScoutBatch(wasm, widerBytes, msg.maxJobs, SCOUT_DISABLED_TYPES);
    }
    postScoutMessage(
      { type: 'scout-result', meshes: result.meshes, meta: result.meta, coordinateInfo: result.coordinateInfo, elapsedMs: performance.now() - startedAt },
      result.transfers,
    );
  } catch (err) {
    console.warn('[Worker] prefix scout failed (authoritative stream unaffected):', err);
    postScoutMessage({ type: 'scout-result', meshes: [], elapsedMs: performance.now() - startedAt });
  }
}
