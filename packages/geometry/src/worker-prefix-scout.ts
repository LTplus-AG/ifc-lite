/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Worker-side progressive STEP prefix scout and inline V8/WASM JIT warm-up. */

import type { IfcAPI } from '@ifc-lite/wasm';
import type { CoordinateInfo, MeshData, TessellationQuality } from './types.js';
import { CoordinateHandler } from './coordinate-handler.js';
import { resolveRtcFrame } from './rtc-frame.js';
import { processBatchBounds } from './worker-batch-meshes.js';
import { ownedWasmBuffer } from './wasm-owned-buffer.js';
import { readSpecularMaterial } from './mesh-specular.js';
import { applyWorkerGpuParametric, suppressWorkerGpuParametric } from './worker-gpu-parametric.js';
import { applyStyleFinishes, forgetAppliedFinishes } from './style-finishes.js';
import { postWorkerMessage } from './worker-post.js';

export interface GeometryWorkerWarmupInlineMessage { type: 'warmup-inline'; }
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

const WARM_TINY_IFC = new TextEncoder().encode(
  "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition[DesignTransferView]'),'2;1');\n" +
  "FILE_NAME('warm.ifc','2026-01-01T00:00:00',$,$,'ifc-lite','ifc-lite','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n" +
  "#1=IFCPROJECT('0KhR8hr7H8eewFRKm6V1bJ',$,'P',$,$,$,$,(#8),#4);\n#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n" +
  "#3=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n#4=IFCUNITASSIGNMENT((#2,#3));\n#5=IFCCARTESIANPOINT((0.,0.,0.));\n" +
  "#6=IFCDIRECTION((0.,0.,1.));\n#7=IFCDIRECTION((1.,0.,0.));\n#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);\n" +
  "#9=IFCAXIS2PLACEMENT3D(#5,#6,#7);\n#10=IFCLOCALPLACEMENT($,#9);\n#11=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.2);\n" +
  "#12=IFCEXTRUDEDAREASOLID(#11,#9,#6,3.);\n#13=IFCSHAPEREPRESENTATION(#8,'Body','SweptSolid',(#12));\n" +
  "#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));\n#15=IFCWALL('1KhR8hr7H8eewFRKm6V1bJ',$,'W',$,$,#10,#14,$,.STANDARD.);\nENDSEC;\nEND-ISO-10303-21;",
);

const SCOUT_DISABLED_TYPES = ['IFCSPACE', 'IFCOPENINGELEMENT'];
const EMPTY_U32 = new Uint32Array(0);
const EMPTY_U8 = new Uint8Array(0);

export function hasStepPrefix(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.byteLength, 4096);
  const start = limit >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const head = new TextDecoder('latin1').decode(bytes.subarray(start, limit));
  return /^ISO[- ]?10303-21/i.test(head.replace(/^\s*(?:\/\*[\s\S]*?\*\/\s*)*/, ''));
}

export function trimToStepRecord(bytes: Uint8Array): Uint8Array {
  for (let i = bytes.byteLength - 1; i > 0; i--) {
    if (bytes[i] === 0x0a && (bytes[i - 1] === 0x3b || (i >= 2 && bytes[i - 1] === 0x0d && bytes[i - 2] === 0x3b))) {
      return bytes.subarray(0, i + 1);
    }
  }
  return bytes;
}

export function selectScoutJobs(jobs: Uint32Array, voidHostIds: ReadonlySet<number>, maxJobs: number): Uint32Array {
  const totalJobs = Math.floor(jobs.length / 3);
  if (totalJobs === 0 || maxJobs <= 0) return EMPTY_U32;
  const target = Math.min(totalJobs, maxJobs);
  const picked: number[] = [];
  const chosen = new Set<number>();
  const stride = Math.max(1, Math.floor(totalJobs / target));
  const pushJob = (j: number) => { picked.push(jobs[j * 3], jobs[j * 3 + 1], jobs[j * 3 + 2]); };
  for (let j = 0; j < totalJobs && picked.length < target * 3; j += stride) {
    if (!voidHostIds.has(jobs[j * 3])) { chosen.add(j); pushJob(j); }
  }
  for (let j = 0; j < totalJobs && picked.length < target * 3; j++) {
    if (!chosen.has(j) && !voidHostIds.has(jobs[j * 3])) pushJob(j);
  }
  return new Uint32Array(picked);
}

interface ScoutPrepassEvent {
  type?: string; unitScale?: number; unitRefused?: boolean; planeAngleToRadians?: number;
  rtcOffset?: Float64Array | number[]; needsShift?: boolean; siteOrigin?: Float64Array | number[];
  buildingRotation?: number | null; ids?: Uint32Array; starts?: Uint32Array; lengths?: Uint32Array;
  voidKeys?: Uint32Array; voidCounts?: Uint32Array; voidValues?: Uint32Array;
  styleIds?: Uint32Array; styleColors?: Uint8Array; styleFinishes?: Float32Array;
  materialElementIds?: Uint32Array; materialColorCounts?: Uint32Array; materialColors?: Uint8Array;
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
  meshes: MeshData[]; transfers: Transferable[]; meta?: PrefixScoutMeta; coordinateInfo?: CoordinateInfo;
} {
  let meta: ScoutPrepassEvent | undefined, index: ScoutPrepassEvent | undefined, styles: ScoutPrepassEvent | undefined;
  let firstJobs: Uint32Array | undefined;

  forgetAppliedFinishes(api);
  api.buildPrePassStreaming(bytes, (raw: unknown) => {
    const ev = raw as ScoutPrepassEvent | null;
    if (ev?.type === 'meta') meta = ev;
    else if (ev?.type === 'entity-index') index = ev;
    else if (ev?.type === 'styles') styles = ev;
    else if (ev?.type === 'jobs' && !firstJobs && ev.jobs?.length) firstJobs = ev.jobs;
  }, 50_000, disabledTypes, true);

  if (!meta || meta.unitRefused || !index?.ids || !index.starts || !index.lengths || !firstJobs) return { meshes: [], transfers: [] };
  const picked = selectScoutJobs(firstJobs, new Set<number>(styles?.voidKeys ?? EMPTY_U32), maxJobs);
  if (picked.length === 0) return { meshes: [], transfers: [] };

  api.setEntityIndex(index.ids, index.starts, index.lengths);
  if (styles?.styleFinishes?.length) applyStyleFinishes(api, styles.styleIds ?? EMPTY_U32, styles.styleFinishes);
  const rtc = meta.rtcOffset ?? [0, 0, 0];
  const args: unknown[] = [
    picked, meta.unitScale ?? 1, rtc[0] ?? 0, rtc[1] ?? 0, rtc[2] ?? 0, meta.needsShift === true,
    styles?.voidKeys ?? EMPTY_U32, styles?.voidCounts ?? EMPTY_U32, styles?.voidValues ?? EMPTY_U32,
    styles?.styleIds ?? EMPTY_U32, styles?.styleColors ?? EMPTY_U8, meta.planeAngleToRadians ?? 1.0,
    styles?.materialElementIds ?? EMPTY_U32, styles?.materialColorCounts ?? EMPTY_U32, styles?.materialColors ?? EMPTY_U8,
  ];
  let collection: ReturnType<IfcAPI['processGeometryBatch']>;
  // Prefix scout emits flat preview meshes only; suppress IFGP on `api` without
  // mutating the worker's configured flag, then restore via `applyWorkerGpuParametric`.
  suppressWorkerGpuParametric(api);
  try {
    collection = typeof api.setSourceBytes === 'function' && typeof api.processGeometryBatchFromSource === 'function'
      ? (api.setSourceBytes(bytes), api.processGeometryBatchFromSource(...args))
      : api.processGeometryBatch(bytes, ...(args as Parameters<IfcAPI['processGeometryBatch']> extends [unknown, ...infer Rest] ? Rest : never));
  } finally {
    applyWorkerGpuParametric(api);
  }

  const meshes: MeshData[] = [], transfers: Transferable[] = [];
  try {
    for (let i = 0; i < collection.length; i++) {
      const mesh = collection.takeMesh ? collection.takeMesh(i) : collection.get(i);
      if (!mesh) continue;
      try {
        const positions = mesh.positions, normals = mesh.normals, indices = mesh.indices;
        if (positions.length === 0 || indices.length === 0) continue;
        const color = mesh.color, o = mesh.origin;
        const origin: [number, number, number] | undefined = o?.length === 3 && (o[0] || o[1] || o[2]) ? [o[0], o[1], o[2]] : undefined;
        const material = readSpecularMaterial(mesh);
        transfers.push(ownedWasmBuffer(positions), ownedWasmBuffer(normals), ownedWasmBuffer(indices));
        meshes.push({
          expressId: mesh.expressId, ifcType: mesh.ifcType, positions, normals, indices,
          color: [color[0], color[1], color[2], color[3]], geometryClass: mesh.geometryClass ?? 0,
          ...(origin ? { origin } : {}), ...(material ? { material } : {}),
          ...(mesh.appearanceStyleId !== undefined ? { appearanceStyleId: mesh.appearanceStyleId } : {}),
          ...(mesh.geometryItemId !== undefined ? { geometryItemId: mesh.geometryItemId } : {}),
          ...(mesh.materialId !== undefined ? { materialId: mesh.materialId } : {}),
        });
      } finally { mesh.free(); }
    }
  } finally { collection.free(); }

  const site = meta.siteOrigin;
  const scoutMeta: PrefixScoutMeta = {
    unitScale: meta.unitScale ?? 1, rtcOffset: [rtc[0] ?? 0, rtc[1] ?? 0, rtc[2] ?? 0], needsShift: meta.needsShift === true,
    ...(site && site.length >= 3 ? { siteOrigin: [site[0], site[1], site[2]] as [number, number, number] } : {}),
    ...(meta.buildingRotation !== undefined ? { buildingRotation: meta.buildingRotation } : {}),
  };
  let coordinateInfo: CoordinateInfo | undefined;
  if (meshes.length > 0) {
    const coordinator = new CoordinateHandler();
    const frame = resolveRtcFrame({ rtcOffset: new Float64Array(scoutMeta.rtcOffset), needsShift: scoutMeta.needsShift });
    coordinator.setWasmMetadata(scoutMeta.unitScale, frame.needsShift ? { x: frame.x, y: frame.y, z: frame.z } : null, frame, scoutMeta.siteOrigin ? new Float64Array(scoutMeta.siteOrigin) : undefined);
    processBatchBounds(coordinator, meshes);
    coordinateInfo = coordinator.getCurrentCoordinateInfo() ?? undefined;
  }
  return { meshes, transfers, meta: scoutMeta, coordinateInfo };
}

export function runInlineWarmup(api: IfcAPI): void {
  try { runScoutBatch(api as ScoutWasmApi, WARM_TINY_IFC, 2); }
  catch (err) { console.warn('[Worker] inline warmup skipped:', err); }
}

export async function handlePrefixScout(api: IfcAPI, msg: GeometryWorkerPrefixScoutMessage): Promise<void> {
  const startedAt = performance.now();
  try {
    const readSlice = async (limit: number) => {
      const cut = msg.file.size > limit;
      const raw = new Uint8Array(await (cut ? msg.file.slice(0, limit) : msg.file).arrayBuffer());
      return { raw, cut };
    };
    const first = await readSlice(msg.prefixBytes);
    if (!hasStepPrefix(first.raw)) { postWorkerMessage({ type: 'scout-result', meshes: [], elapsedMs: performance.now() - startedAt } satisfies GeometryWorkerScoutResultMessage); return; }
    const wasm = api as ScoutWasmApi;
    wasm.setMergeLayers?.(msg.mergeLayers);
    wasm.setSkipSmallCuts?.(msg.skipSmallCuts);
    if (msg.tessellationQuality) wasm.setTessellationQuality?.(msg.tessellationQuality);
    let result = runScoutBatch(wasm, first.cut ? trimToStepRecord(first.raw) : first.raw, msg.maxJobs, SCOUT_DISABLED_TYPES);
    const fallbackBytes = 1536 * 1024;
    if (result.meshes.length === 0 && first.cut && msg.prefixBytes < fallbackBytes) {
      const wider = await readSlice(fallbackBytes);
      result = runScoutBatch(wasm, wider.cut ? trimToStepRecord(wider.raw) : wider.raw, msg.maxJobs, SCOUT_DISABLED_TYPES);
    }
    postWorkerMessage({ type: 'scout-result', meshes: result.meshes, meta: result.meta, coordinateInfo: result.coordinateInfo, elapsedMs: performance.now() - startedAt } satisfies GeometryWorkerScoutResultMessage, result.transfers);
  } catch (err) {
    console.warn('[Worker] prefix scout failed (authoritative stream unaffected):', err);
    postWorkerMessage({ type: 'scout-result', meshes: [], elapsedMs: performance.now() - startedAt } satisfies GeometryWorkerScoutResultMessage);
  }
}
