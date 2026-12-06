/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight eager slot for the speculative t=0 prefix geometry scout.
 * Zero runtime or dynamic imports so eager viewer chunks pay minimal bytes.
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
  attach(ctx: EarlyScoutAttach): void;
  supersede(): void;
  isProvisionalActive(): boolean;
  replaceWithAuthoritativeBatch(
    meshes: MeshData[],
    coordinateInfo: CoordinateInfo | undefined,
    setGeometryResult: (result: GeometryResult | null) => void,
  ): void;
  clearProvisionalIfActive(setGeometryResult: (result: GeometryResult | null) => void): void;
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

export function notifyGeometryUploadedToGpu(): void { gpuUploadEpoch += 1; lastGpuUploadTime = performance.now(); }
export function getGpuUploadState(): { epoch: number; lastTime: number } { return { epoch: gpuUploadEpoch, lastTime: lastGpuUploadTime }; }

export function notifyPrimaryLoadReset(): void {
  primaryLoadEpoch += 1;
  directUploadedScout = null;
  provisionalMeshesRef = null;
  authoritativeReplacementPending = false;
}

export function getPrimaryLoadEpoch(): number { return primaryLoadEpoch; }

function sameMeshList(a: readonly MeshData[], b: readonly MeshData[] | null): boolean {
  if (!b || a.length !== b.length) return false;
  for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function setProvisionalMeshesRef(meshes: readonly MeshData[] | null): void { provisionalMeshesRef = meshes; }
export function hasProvisionalMeshesRef(): boolean { return provisionalMeshesRef !== null; }
export function isProvisionalScoutGeometry(geometry: readonly MeshData[]): boolean { return sameMeshList(geometry, provisionalMeshesRef); }
export function setAuthoritativeScoutReplacement(pending: boolean): void { authoritativeReplacementPending = pending; }

export function takeAuthoritativeScoutReplacement(): boolean {
  if (!authoritativeReplacementPending) return false;
  authoritativeReplacementPending = false;
  return true;
}

export function setDirectUploadedScout(entry: { meshes: readonly MeshData[]; bounds: ScoutBounds | null } | null): void { directUploadedScout = entry; }
export function hasDirectUploadedScout(): boolean { return directUploadedScout !== null; }

export function takeScoutDirectUpload(geometry: readonly MeshData[]): { bounds: ScoutBounds | null } | null {
  const cur = directUploadedScout;
  if (!cur || !sameMeshList(geometry, cur.meshes)) return null;
  directUploadedScout = null;
  return { bounds: cur.bounds };
}

export function registerEarlyScoutStarter(starter: EarlyScoutStarter): () => void {
  registeredStarter = starter;
  return () => { if (registeredStarter === starter) registeredStarter = null; };
}

export function beginEarlyGeometryScout(
  file: File | undefined,
  targetKind: 'primary' | 'federated',
  kernelKind: 'exact' | 'retained',
  isRetry: boolean,
): EarlyGeometryScout | null {
  if (!registeredStarter || !file || targetKind !== 'primary' || kernelKind !== 'exact' || isRetry) return null;
  if (!/\.ifc$/i.test(file.name) || file.size === 0 || typeof Worker === 'undefined') return null;
  return registeredStarter(file, targetKind, kernelKind, isRetry);
}
