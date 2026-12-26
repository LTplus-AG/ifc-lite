/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Binary glTF export from STEP or the viewer's meshes. A large export
 * runs in a fresh worker so the page can keep drawing during assembly.
 */

import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { renderFrameWorldMatrix } from '@ifc-lite/geometry/world-frame';
import { oneShotWorkerRun } from '@/lib/workers/one-shot-worker';
import { runGlbJob, type GlbJob, type GlbProcessor, type GlbResponse } from './glb-job';

export type { GlbProcessor };

export interface GlbFromGeometryOptions {
  signal?: AbortSignal;
  includeMetadata?: boolean;
  /** Pre-filtered meshes to emit (visibility/colour selection already applied). */
  meshes?: MeshData[];
  /**
   * Emit standard (lit) PBR materials so external viewers shade the model from
   * its normals. `false` ⇒ flat `KHR_materials_unlit` (the historical look —
   * apparent base colour only, no shading). Defaults to lit. (#1321)
   */
  lit?: boolean;
  /**
   * Self-illuminate each material at its base colour (core glTF `emissiveFactor`).
   * Targets renderers with no ambient/IBL and a single hard sun — Google Earth,
   * which otherwise lit IFC models so dark that shadow-side faces went black
   * (#1427). The base colour is kept, so this never darkens a viewer that ignores
   * emissive. Defaults to off. Mutually exclusive in spirit with unlit, so don't
   * pair with `lit: false` (the unlit spec mandates `emissiveFactor = 0`).
   */
  emissive?: boolean;
}

/**
 * Build a GLB from a `GeometryResult` (or a pre-filtered mesh list) via the Rust
 * from-meshes assembler. Per-element RTC origin rides a glTF node translation.
 *
 * `createProcessor` defaults to the real wasm processor; tests inject a stub.
 */
export async function exportGlbFromGeometry(
  geometryResult: GeometryResult,
  opts: GlbFromGeometryOptions = {},
  createProcessor?: () => GlbProcessor,
): Promise<Uint8Array> {
  const meshes = opts.meshes ?? geometryResult.meshes;
  // Restore the shifted render frame on the GLB root (#7734).
  const world = renderFrameWorldMatrix(geometryResult.coordinateInfo);
  return exportGlb({
    type: 'meshes', args: [meshes, opts.includeMetadata ?? false, opts.lit ?? true, opts.emissive ?? false, world],
  }, opts.signal, undefined, createProcessor);
}

class GlbWorkerFailed extends Error {}

function inputSize(job: GlbJob): number {
  if (job.type === 'source') return job.args[0].byteLength;
  let bytes = 0;
  for (const mesh of job.args[0]) bytes += mesh.positions.byteLength + (mesh.normals?.byteLength ?? 0) + mesh.indices.byteLength;
  return bytes;
}

/**
 * The writer's own inputs. Freeing the CPU geometry of a loaded model swaps the arrays of its
 * meshes for empty ones, and it may do so while an export waits for its worker or its engine:
 * assembling what is left then writes a file with elements missing.
 */
const writerInput = ({ expressId, positions, normals, indices, color, origin, material }: MeshData): MeshData =>
  ({ expressId, positions, normals, indices, color, origin, material });

function postCopy(worker: Worker, job: GlbJob, size: number) {
  if (job.type === 'source') {
    const [source, ...options] = job.args;
    const bytes = new Uint8Array(source);
    worker.postMessage({ ...job, args: [bytes, ...options] } satisfies GlbJob, [bytes.buffer]);
    return;
  }
  // Mesh views can point into much larger buffers, even shared ones. Copy just
  // the writer's inputs into one transferable buffer. The originals stay for
  // the loaded model and a possible retry.
  const buffer = new ArrayBuffer(size);
  let offset = 0;
  const [original, ...options] = job.args;
  const meshes = original.map(({ expressId, positions, normals = new Float32Array(), indices, color, origin, material }) => {
    const p = new Float32Array(buffer, offset, positions.length);
    offset += positions.byteLength;
    const n = new Float32Array(buffer, offset, normals.length);
    offset += normals.byteLength;
    const i = new Uint32Array(buffer, offset, indices.length);
    offset += indices.byteLength;
    p.set(positions);
    n.set(normals);
    i.set(indices);
    return { expressId, positions: p, normals: n, indices: i, color, origin, material };
  });
  worker.postMessage({ type: 'meshes', args: [meshes, ...options] } satisfies GlbJob, [buffer]);
}

/** Small jobs avoid starting another WASM engine. Retry only a worker failure. */
export async function exportGlb(
  job: GlbJob,
  signal?: AbortSignal,
  checkpoint?: () => void,
  createProcessor?: () => GlbProcessor,
): Promise<Uint8Array> {
  const check = () => { signal?.throwIfAborted(); checkpoint?.(); };
  check();
  if (job.type === 'meshes') {
    const [meshes, ...rest] = job.args;
    job = { ...job, args: [meshes.map(writerInput), ...rest] };
  }
  // Source exports re-mesh even a compact STEP file. Assembling resident
  // meshes is much cheaper per input byte.
  const size = typeof Worker === 'undefined' ? 0 : inputSize(job);
  if (size >= (job.type === 'source' ? 1_000_000 : 8_000_000)) {
    try {
      return await oneShotWorkerRun<Worker, GlbResponse, Uint8Array>({
        createWorker: () => new Worker(new URL('../../workers/glbExport.worker.ts', import.meta.url), { type: 'module' }),
        hasFallback: true,
        signal,
        createAbortError: () => signal?.reason,
        timeoutMs: 60_000 + size / 1_000,
        createStartError: error => new GlbWorkerFailed(String(error)),
        createTimeoutError: () => new GlbWorkerFailed('it stopped responding'),
        createCrashError: ({ message }) => new GlbWorkerFailed(message),
        createMessageError: () => new GlbWorkerFailed('its message could not be read'),
        createPostError: error => new GlbWorkerFailed(String(error)),
        onMessage: (message, { resolve, reject }) => {
          if (message?.type === 'complete' && message.bytes instanceof Uint8Array) resolve(message.bytes);
          else if (message?.type === 'error' && message.verdict) reject(message.error);
          else reject(new GlbWorkerFailed(message?.type === 'error' ? String(message.error) : 'invalid reply'));
        },
        post: worker => postCopy(worker, job, size),
      });
    } catch (error) {
      if (!(error instanceof GlbWorkerFailed)) throw error;
      check();
      console.warn(`GLB export worker failed, exporting on the main thread: ${error.message}`);
    }
  }
  return runGlbJob(job, { checkpoint: check, createProcessor });
}
