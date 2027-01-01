/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  canRunWorkerPool, GeometryProcessor, type GeometryProcessorOptions, type MeshData, type StreamingGeometryEvent,
} from '@ifc-lite/geometry';
import { GEOM_CLASS_INSTANCED_TYPE, geometryClassOf, isPlacedGeometryClass, isTypeLibraryGeometryClass } from '@ifc-lite/geometry/geometry-class';
import { ifcToViewerAxes, renderFrameWorldOffset, totalYupOffset, viewerToIfcAxes, type RenderFrameInfo } from '@ifc-lite/geometry/world-frame';
import type { Key } from '../core/ids.js';
import type { RawPart, ShapeSource } from '../core/opened-file.js';
import { IfcError } from '../errors.js';
import type { Point } from '../types/model.js';
import { inTurn } from './in-turn.js';

/** From this size on, several workers pay off, where there are any. */
const WORKER_BYTES = 2 * 1024 * 1024;
const MIB = 1024 * 1024;

/** Has a shape in the file, but doesn't stand in the building. Comes only when somebody asks for it. */
const NOT_BUILT: ReadonlySet<string> = new Set(['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement', 'IfcExternalSpatialElement']);

/** Where 0,0,0 of all parts of a model lies. The first shapes decide it, and every later state keeps it. */
export class Zero {
  readonly known: Promise<Point>;
  #point: Point | null = null;
  #tell!: (point: Point) => void;

  constructor() {
    this.known = new Promise((resolve) => { this.#tell = resolve; });
  }

  settle(choose: () => Point): Point {
    if (!this.#point) {
      this.#point = Object.freeze(choose());
      this.#tell(this.#point);
    }
    return this.#point;
  }
}

/** Near the first shape, on whole kilometres, so a building near 0,0,0 keeps its own numbers. */
function nearby(mesh: MeshData, frame: RenderFrameInfo): Point {
  // Far away the engine has already looked for a good middle.
  const middle = renderFrameWorldOffset(frame);
  const at = middle.x || middle.y || middle.z ? middle : viewerToIfcAxes(sum(middle, mesh.origin));
  const km = (metres: number) => Math.round(metres / 1000) * 1000 + 0;
  return { x: km(at.x), y: km(at.y), height: km(at.z) };
}

function sum(a: { x: number; y: number; z: number }, b: readonly number[] = [0, 0, 0]) {
  return { x: a.x + b[0], y: a.y + b[1], z: a.z + b[2] };
}

const hex = (share: number) => Math.round(Math.min(1, Math.max(0, share)) * 255).toString(16).padStart(2, '0');

function makePart(mesh: MeshData, frame: RenderFrameInfo, zero: Point): RawPart {
  const from = sum(totalYupOffset(frame), mesh.origin);
  const to = ifcToViewerAxes({ x: zero.x, y: zero.y, z: zero.height });
  const move = [from.x - to.x, from.y - to.y, from.z - to.z];
  const positions = new Float32Array(mesh.positions.length);
  // Added up in full precision, so each number is rounded once.
  for (let i = 0; i < positions.length; i++) positions[i] = mesh.positions[i] + move[i % 3];
  const [red, green, blue, opacity] = mesh.color;
  return { key: mesh.expressId, positions, normals: mesh.normals, indices: mesh.indices, color: `#${hex(red)}${hex(green)}${hex(blue)}`, opacity, zero };
}

/** The same steps as our viewer. Only for its picture: full detail never leaves anything out. */
function settings(bytes: number, detail: 'full' | 'quick'): GeometryProcessorOptions {
  const quick = detail === 'quick';
  return {
    preferNative: false, enableInstancing: false, skipSmallCuts: quick,
    tessellationQuality: !quick || bytes < 50 * MIB ? undefined : bytes < 150 * MIB ? 'low' : 'lowest',
  };
}

async function* engineEvents(bytes: Uint8Array, detail: 'full' | 'quick', workers: boolean, signal: AbortSignal): AsyncGenerator<StreamingGeometryEvent, void, undefined> {
  const processor = new GeometryProcessor(settings(bytes.length, detail));
  try {
    try {
      await processor.init();
    } catch (error) {
      throw new IfcError('no-engine', "The engine that computes shapes can't be started.", { cause: error });
    }
    // Not processAdaptive for small files: its one-go way doesn't say when the file has no usable unit.
    if (workers) yield* processor.processAdaptive(bytes, { sizeThreshold: 0, batchSize: {}, signal });
    else yield* processor.processStreaming(bytes, undefined, {}, undefined, signal);
  } finally {
    processor.dispose();
  }
}

/** Shapes of one state from our engine. `read` gives the bytes of an IFC file; they are only asked for when shapes are. */
export function engineShapes(read: () => Promise<Uint8Array>, zero: Zero): ShapeSource {
  async function* parts(keys: ReadonlySet<Key> | null, { detail, signal }: { detail: 'full' | 'quick'; signal: AbortSignal }) {
    if (keys?.size === 0) return;
    const bytes = await read();
    signal.throwIfAborted();
    const workers = bytes.length >= WORKER_BYTES && canRunWorkerPool(bytes.length);
    const start = () => engineEvents(bytes, detail, workers, signal);
    const events = workers ? start() : inTurn(start);
    let frame: RenderFrameInfo = {};
    let placed = false;
    let refused = false;
    let complete = false;
    /** Shapes of types that no element uses. Like our viewer, a file with nothing else shows them. */
    const unused: RawPart[] = [];
    try {
      for await (const event of events) {
        signal.throwIfAborted();
        if (event.type === 'unitRefused') refused = true;
        else if (event.type === 'rtcOffset' && event.hasRtc) frame = { ...frame, wasmRtcOffset: event.rtcOffset };
        else if (event.type === 'complete') complete = true;
        if (event.type !== 'batch') continue;
        if (event.coordinateInfo) frame = event.coordinateInfo;
        for (const mesh of event.meshes) {
          const kind = geometryClassOf(mesh);
          placed ||= isPlacedGeometryClass(kind);
          if (keys ? !keys.has(mesh.expressId) : kind === GEOM_CLASS_INSTANCED_TYPE || NOT_BUILT.has(mesh.ifcType ?? '')) continue;
          const part = makePart(mesh, frame, zero.settle(() => nearby(mesh, frame)));
          if (!keys && isTypeLibraryGeometryClass(kind)) unused.push(part);
          else yield part;
        }
        if (placed) unused.length = 0;
      }
      signal.throwIfAborted();
      if (!complete) throw new IfcError('damaged', 'The engine stopped before all shapes were done.');
      if (refused && !placed) throw new IfcError('no-unit', "The file doesn't say which unit its lengths have, so its shapes can't be computed.");
      if (!placed) yield* unused;
    } finally {
      // No shape decided it, so nothing is measured from it.
      zero.settle(() => ({ x: 0, y: 0, height: 0 }));
    }
  }
  return {
    parts,
    // The engine doesn't say it yet (#16102, part 6).
    missing: async () => undefined,
  };
}
