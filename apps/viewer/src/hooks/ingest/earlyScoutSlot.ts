/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight eager slot for the speculative t=0 prefix geometry scout.
 * Zero runtime or dynamic imports so eager viewer chunks pay minimal bytes.
 */

import type { CoordinateInfo, GeometryResult, MeshData } from '@ifc-lite/geometry';
import type { LoadTrace } from '@ifc-lite/load-trace';
import type { CameraFitSnapshot } from '../../components/viewer/streamingBounds.js';

export interface ScoutBounds {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
}

interface ScoutFit {
  bounds: ScoutBounds;
  cameraSnapshot: CameraFitSnapshot;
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
  supersede(setGeometryResult?: (result: GeometryResult | null) => void): void;
  isProvisionalActive(): boolean;
  replaceWithAuthoritativeBatch(
    meshes: MeshData[],
    coordinateInfo: CoordinateInfo | undefined,
    setGeometryResult: (result: GeometryResult | null) => void,
  ): void;
  clearProvisionalIfActive(setGeometryResult: (result: GeometryResult | null) => void, preserveInstanced?: boolean): void;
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
let provisionalSlot: { owner: object; meshes: readonly MeshData[] } | null = null;
let authoritativeReplacementPending = false;
let directUploadedScout: { owner: object; meshes: readonly MeshData[]; fit: ScoutFit } | null = null;
let gpuScoutOwner: object | null = null;
let registeredStarter: EarlyScoutStarter | null = null;
let gpuClearer: (() => void) | null = null;

export function notifyGeometryUploadedToGpu(): void { gpuUploadEpoch += 1; lastGpuUploadTime = performance.now(); }
export function getGpuUploadState(): { epoch: number; lastTime: number } { return { epoch: gpuUploadEpoch, lastTime: lastGpuUploadTime }; }

export function notifyPrimaryLoadReset(): void {
  const hadGpuScout = directUploadedScout !== null || gpuScoutOwner !== null;
  primaryLoadEpoch += 1;
  directUploadedScout = null;
  provisionalSlot = null;
  gpuScoutOwner = null;
  authoritativeReplacementPending = false;
  if (hadGpuScout) gpuClearer?.();
}

/** Called on primary load Cancel so direct-uploaded provisional meshes never linger on an empty scene. */
export function clearDirectScoutOnCancel(): void {
  const hadDirect = directUploadedScout !== null || gpuScoutOwner !== null;
  const hadProvisional = provisionalSlot !== null;
  notifyPrimaryLoadReset();
  if (!hadDirect && hadProvisional) gpuClearer?.();
}

export function getPrimaryLoadEpoch(): number { return primaryLoadEpoch; }

function sameMeshList(a: readonly MeshData[], b: readonly MeshData[] | null): boolean {
  if (!b || a.length !== b.length) return false;
  for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function setProvisionalMeshesRef(owner: object, meshes: readonly MeshData[]): void { provisionalSlot = { owner, meshes }; }
export function isProvisionalScoutGeometry(geometry: readonly MeshData[]): boolean { return sameMeshList(geometry, provisionalSlot?.meshes ?? null); }
export function setAuthoritativeScoutReplacement(pending: boolean): void { authoritativeReplacementPending = pending; }

export function takeAuthoritativeScoutReplacement(): boolean {
  if (!authoritativeReplacementPending) return false;
  authoritativeReplacementPending = false;
  return true;
}

export function setDirectUploadedScout(owner: object, meshes: readonly MeshData[], fit: ScoutFit): void {
  directUploadedScout = { owner, meshes, fit };
  gpuScoutOwner = owner;
}

export function hasDirectUploadedScout(): boolean { return directUploadedScout !== null; }
export function hasGpuScoutOwner(): boolean { return gpuScoutOwner !== null; }

/** Release GPU-resident scout ownership once authoritative geometry or cleanup replaces the GPU scene. */
export function clearGpuScoutOwnership(owner?: object): boolean {
  if (gpuScoutOwner === null) return false;
  if (owner !== undefined && gpuScoutOwner !== owner) return false;
  if (owner === undefined) directUploadedScout = null;
  gpuScoutOwner = null;
  return true;
}

/** Clear provisional/direct scout slots ONLY when owned by `owner` (prevents a superseded load wiping a newer load's scout). */
export function clearScoutSlotsForOwner(owner: object): boolean {
  let cleared = false;
  if (directUploadedScout?.owner === owner) { directUploadedScout = null; cleared = true; }
  if (provisionalSlot?.owner === owner) { provisionalSlot = null; cleared = true; }
  return cleared;
}

export function takeScoutDirectUpload(geometry: readonly MeshData[]): ScoutFit | null {
  const cur = directUploadedScout;
  if (!cur || !sameMeshList(geometry, cur.meshes)) return null;
  directUploadedScout = null;
  return cur.fit;
}

export function registerEarlyScoutStarter(starter: EarlyScoutStarter, clearGpu?: () => void): () => void {
  registeredStarter = starter;
  if (clearGpu) gpuClearer = clearGpu;
  return () => {
    if (registeredStarter === starter) registeredStarter = null;
    if (clearGpu && gpuClearer === clearGpu) gpuClearer = null;
  };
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
