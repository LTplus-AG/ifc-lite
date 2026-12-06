/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight eager slot for the speculative t=0 prefix geometry scout.
 *
 * Kept tiny with zero runtime imports so `useIfcLoader`, `useGeometryStreaming`,
 * and `useAnimationLoop` pay near-zero eager bundle bytes. The full scout
 * driver (`./earlyGeometryScout.ts` + `@ifc-lite/geometry/scout`) registers
 * synchronously as soon as boot prewarm loads (`startFastPath`), with an async
 * dynamic-import fallback if a user picks before boot prewarm completes.
 */

import type { CoordinateInfo, GeometryResult, MeshData } from '@ifc-lite/geometry';
import type { LoadTrace } from '@ifc-lite/load-trace';

export interface ScoutBounds {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
}

export interface EarlyScoutAttach {
  modelId: string;
  fileName: string;
  trace: LoadTrace;
  isCurrent: () => boolean;
  onFirstAppend: (ms: number) => void;
  onFirstVisible: (ms: number) => void;
}

export interface EarlyGeometryScout {
  /** Attach viewer publication once `beginLoad()` has committed this primary session. */
  attach(ctx: EarlyScoutAttach): void;
  /** Cancel any in-flight scout worker; authoritative geometry or a cache hit has taken over. */
  supersede(): void;
  /** True while provisional scout meshes are currently displayed in the active slot. */
  isProvisionalActive(): boolean;
  /**
   * Atomically replace provisional scout meshes with authoritative Batch #1 in a
   * single store write (`setGeometryResult` with a fresh array reference so
   * `useFilteredGeometry` bumps `geometryReplacementVersion` with zero blank flash).
   */
  replaceWithAuthoritativeBatch(
    meshes: MeshData[],
    coordinateInfo: CoordinateInfo | undefined,
    setGeometryResult: (result: GeometryResult | null) => void,
  ): void;
  /** Clear provisional meshes if the load ended with 0 authoritative meshes or failed. */
  clearProvisionalIfActive(setGeometryResult: (result: GeometryResult | null) => void): void;
  /** Cancel worker and drop all callbacks (safe to call repeatedly in `finally`). */
  cancel(): void;
}

export type EarlyScoutStarter = (
  file: File,
  targetKind: 'primary' | 'federated',
  kernelKind: 'exact' | 'retained',
  isRetry: boolean,
) => EarlyGeometryScout | null;

let gpuUploadEpoch = 0;
let lastGpuUploadTime = 0;
let primaryLoadEpoch = 0;
let provisionalMeshesRef: readonly MeshData[] | null = null;
let authoritativeReplacementPending = false;
let directUploadedScout: { meshes: readonly MeshData[]; bounds: ScoutBounds | null } | null = null;
let registeredStarter: EarlyScoutStarter | null = null;

/** Called by geometry-streaming upload sites once new meshes land on the GPU. */
export function notifyGeometryUploadedToGpu(): void {
  gpuUploadEpoch += 1;
  lastGpuUploadTime = performance.now();
}

export function getGpuUploadState(): { epoch: number; lastTime: number } {
  return { epoch: gpuUploadEpoch, lastTime: lastGpuUploadTime };
}

/** Monotonic counter incremented on every primary load reset (`initializeModel`). */
export function notifyPrimaryLoadReset(): void {
  primaryLoadEpoch += 1;
  directUploadedScout = null;
  provisionalMeshesRef = null;
  authoritativeReplacementPending = false;
}

/** Read current primary-load reset epoch (`useGeometryStreaming` treats a change as a new file). */
export function getPrimaryLoadEpoch(): number {
  return primaryLoadEpoch;
}

function sameMeshList(a: readonly MeshData[], b: readonly MeshData[] | null): boolean {
  if (!b || a.length !== b.length) return false;
  for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function setProvisionalMeshesRef(meshes: readonly MeshData[] | null): void {
  provisionalMeshesRef = meshes;
}

export function hasProvisionalMeshesRef(): boolean {
  return provisionalMeshesRef !== null;
}

/** True while `geometry` is the unreplaced provisional scout batch (never arm cold snapshot capture on it). */
export function isProvisionalScoutGeometry(geometry: readonly MeshData[]): boolean {
  return sameMeshList(geometry, provisionalMeshesRef);
}

export function setAuthoritativeScoutReplacement(pending: boolean): void {
  authoritativeReplacementPending = pending;
}

/** Consume one-shot flag indicating authoritative geometry (stream Batch #1 or cache hit) is replacing scout. */
export function takeAuthoritativeScoutReplacement(): boolean {
  if (!authoritativeReplacementPending) return false;
  authoritativeReplacementPending = false;
  return true;
}

export function setDirectUploadedScout(entry: { meshes: readonly MeshData[]; bounds: ScoutBounds | null } | null): void {
  directUploadedScout = entry;
}

export function hasDirectUploadedScout(): boolean {
  return directUploadedScout !== null;
}

/** Consume direct GPU upload metadata if `geometry` is the exact provisional scout batch already uploaded. */
export function takeScoutDirectUpload(geometry: readonly MeshData[]): { bounds: ScoutBounds | null } | null {
  const cur = directUploadedScout;
  if (!cur || !sameMeshList(geometry, cur.meshes)) return null;
  directUploadedScout = null;
  return { bounds: cur.bounds };
}

/** Register the synchronous prefix-scout starter once the lazy fast-path chunk loads. */
export function registerEarlyScoutStarter(starter: EarlyScoutStarter): () => void {
  registeredStarter = starter;
  return () => { if (registeredStarter === starter) registeredStarter = null; };
}

/**
 * Start a read-only speculative prefix scout at t=0 for a primary local `.ifc` file.
 * Runs synchronously when boot prewarm has already loaded the scout module, or lazily
 * imports it on demand if the user picked before boot prewarm completed.
 */
export function beginEarlyGeometryScout(
  file: File | undefined,
  targetKind: 'primary' | 'federated',
  kernelKind: 'exact' | 'retained',
  isRetry: boolean,
): EarlyGeometryScout | null {
  if (!file || targetKind !== 'primary' || kernelKind !== 'exact' || isRetry) return null;
  if (!/\.ifc$/i.test(file.name) || file.size === 0 || typeof Worker === 'undefined') return null;

  if (registeredStarter) return registeredStarter(file, targetKind, kernelKind, isRetry);

  let inner: EarlyGeometryScout | null = null;
  let pendingAttach: EarlyScoutAttach | null = null;
  let stopped = false;

  void import('./earlyGeometryScout.js').then(({ installEarlyGeometryScout, startEarlyGeometryScout }) => {
    installEarlyGeometryScout();
    if (stopped) return;
    const started = startEarlyGeometryScout(file, targetKind, kernelKind, isRetry);
    if (!started) return;
    if (stopped) {
      started.cancel();
      return;
    }
    inner = started;
    if (pendingAttach) {
      const ctx = pendingAttach;
      pendingAttach = null;
      started.attach(ctx);
    }
  }).catch(() => { /* swallow-ok: optional speculative scout */ });

  return {
    attach(ctx) {
      if (stopped) return;
      if (inner) inner.attach(ctx);
      else pendingAttach = ctx;
    },
    supersede() {
      stopped = true;
      pendingAttach = null;
      inner?.supersede();
    },
    isProvisionalActive: () => inner?.isProvisionalActive() ?? false,
    replaceWithAuthoritativeBatch(meshes, coordinateInfo, setGeometryResult) {
      stopped = true;
      pendingAttach = null;
      inner?.replaceWithAuthoritativeBatch(meshes, coordinateInfo, setGeometryResult);
    },
    clearProvisionalIfActive(setGeometryResult) {
      inner?.clearProvisionalIfActive(setGeometryResult);
    },
    cancel() {
      stopped = true;
      pendingAttach = null;
      inner?.cancel();
    },
  };
}
