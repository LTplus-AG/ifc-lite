/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ContextBudgetLedger, type ContextBudgetAmounts, type ContextBudgetReservation } from '@ifc-lite/renderer/core';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import type { SiteContextLayer } from '@ifc-lite/site-context';
import { useViewerStore } from '@/store';

const MiB = 1024 * 1024;
const CAPACITIES: ContextBudgetAmounts = {
  inFlightBytes: 64 * MiB, decodedBytes: 128 * MiB,
  gpuBytes: 256 * MiB, textureBytes: 256 * MiB, entityIds: 50_016,
};

export interface ContextSnapshotLease {
  readonly generation: number;
  /** Reserve measured payload buffers before exposing them to store/Scene. */
  adopt(geometry: GeometryResult): void;
  /** Caller has dropped CPU/store references; GPU refunds wait for real cleanup. */
  release(): void;
}
interface Owner {
  reservation: ContextBudgetReservation;
  sourceBytes: number;
  snapshotBytes: number;
  meshes: Set<MeshData>;
  scene?: object;
  releaseRequested: boolean;
  uploaded: boolean;
}

function safe(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Invalid context budget amount');
  return value;
}
function bufferBytes(meshes: Iterable<Pick<MeshData, 'positions' | 'normals' | 'indices' | 'uvs'>>): number {
  const seen = new Set<ArrayBufferLike>(); let bytes = 0;
  for (const mesh of meshes) {
    for (const array of [mesh.positions, mesh.normals, mesh.indices, mesh.uvs]) {
      if (array && !seen.has(array.buffer)) { seen.add(array.buffer); bytes = safe(bytes + array.buffer.byteLength); }
    }
  }
  return bytes;
}
/** Import allowance, not attribution of all later renderer-derived allocations. */
function gpuAllowance(meshes: Iterable<Pick<MeshData, 'positions' | 'indices'>>): number {
  let bytes = 0;
  for (const mesh of meshes) {
    // Conservative allowance over the current 28-byte flat vertex layout:
    // 64 bytes/vertex + indices + a uniform per draw, three simultaneous copies
    // for streaming/finalization overlap and a derived draw. Scene-wide caches
    // remain outside this import allowance; they cannot be claimed hard-capped.
    bytes = safe(bytes + 3 * (Math.ceil(mesh.positions.length / 3) * 64 + mesh.indices.byteLength + 512));
  }
  return bytes;
}
/** Retained derived buffers reuse the import ledger's conservative GPU costs. */
export function measuredContextGeometry(meshes: readonly MeshData[]) {
  return { decodedBytes: bufferBytes(meshes), gpuBytes: gpuAllowance(meshes) };
}
function accepted(decision: { ok: boolean; reason?: string; resource?: string }): void {
  if (!decision.ok) throw new Error(`Context admission refused: ${decision.reason}${decision.resource ? ` (${decision.resource})` : ''}`);
}

/** One owner for context allocations across the existing shared BIM/context Scene. */
export class ContextBudgetSession {
  readonly ledger: ContextBudgetLedger;
  private readonly owners = new Map<string, Owner>();
  private readonly meshOwners = new WeakMap<MeshData, Owner>();

  constructor(capacities: ContextBudgetAmounts = CAPACITIES) {
    const ledger = new ContextBudgetLedger(capacities, { gpuTextureBytes: capacities.gpuBytes });
    const rawTryReserve = ledger.tryReserve.bind(ledger);
    ledger.tryReserve = (generation, requested) => {
      const result = rawTryReserve(generation, requested);
      if (!result.ok) return result;
      const reservation = result.reservation;
      const rawAdopt = reservation.adopt.bind(reservation);
      const rawRelease = reservation.release.bind(reservation);
      const wrapped: ContextBudgetReservation = {
        get generation() { return reservation.generation; },
        get amounts() { return reservation.amounts; },
        get state() { return reservation.state; },
        adjust: next => reservation.adjust(next),
        adopt: dispose => {
          const decision = rawAdopt(dispose);
          if (reservation.state === 'released') this.maybeResetGeneration();
          return decision;
        },
        release: () => {
          const released = rawRelease();
          if (released) this.maybeResetGeneration();
          return released;
        },
      };
      return { ok: true, reservation: wrapped };
    };
    this.ledger = ledger;
  }

  reserve(modelId: string, snapshot: { layers: readonly SiteContextLayer[] }, sourceBytes: number): ContextSnapshotLease {
    if (this.owners.has(modelId)) throw new Error(`Context model ${modelId} already owns a reservation`);
    safe(sourceBytes);
    this.maybeResetGeneration();
    const features = snapshot.layers.flatMap(layer => layer.features);
    const meshes = features.flatMap(feature => feature.mesh ? [feature.mesh] : []);
    const snapshotBytes = bufferBytes(meshes);
    // Hold the snapshot and a conservative additional build-copy allowance.
    // This accounts known buffers, not JS object overhead or raw Rust worker RSS.
    const decodedBytes = safe(sourceBytes + snapshotBytes * 3);
    const draws = meshes.flatMap(mesh => mesh.parts?.length ? mesh.parts.map(part => ({
      positions: mesh.positions, indices: mesh.indices.subarray(part.firstIndex, part.firstIndex + part.indexCount),
    })) : [mesh]);
    const result = this.ledger.tryReserve(this.ledger.generation, {
      inFlightBytes: 0, decodedBytes, gpuBytes: gpuAllowance(draws), textureBytes: 0,
      entityIds: safe(features.length + (snapshot.layers.some(layer => layer.kind !== 'parcel') ? 2 : 1)),
    });
    accepted(result);
    if (!result.ok) throw new Error('Unreachable refused context reservation');
    const owner: Owner = { reservation: result.reservation, sourceBytes, snapshotBytes, meshes: new Set(), releaseRequested: false, uploaded: false };
    this.owners.set(modelId, owner);
    return {
      generation: owner.reservation.generation,
      adopt: geometry => {
        if (owner.releaseRequested) throw new Error('Context model was already released');
        const bytes = safe(sourceBytes + snapshotBytes + bufferBytes(geometry.meshes));
        accepted(owner.reservation.adjust({ ...owner.reservation.amounts,
          decodedBytes: Math.max(bytes, owner.reservation.amounts.decodedBytes),
          gpuBytes: Math.max(gpuAllowance(geometry.meshes), owner.reservation.amounts.gpuBytes),
        }));
        owner.meshes = new Set(geometry.meshes);
        for (const mesh of geometry.meshes) this.meshOwners.set(mesh, owner);
        if (owner.reservation.state === 'reserved') accepted(owner.reservation.adopt(() => { for (const mesh of owner.meshes) this.meshOwners.delete(mesh); owner.meshes.clear(); }));
      },
      release: () => {
        owner.releaseRequested = true;
        if (!owner.scene) this.releaseOwner(modelId, owner);
      },
    };
  }

  /** Called BEFORE queue/append: a partial GPU upload is still an owned upload. */
  markUpload(scene: object, meshes: readonly MeshData[], indices?: ReadonlyMap<string, number>): void {
    const modelOwners = new Map<number, Owner>();
    if (indices) for (const [id, owner] of this.owners) {
      const index = indices.get(id);
      if (index !== undefined) modelOwners.set(index, owner);
    }
    for (const mesh of meshes) {
      const owner = this.meshOwners.get(mesh) ?? (mesh.modelIndex === undefined ? undefined : modelOwners.get(mesh.modelIndex));
      if (owner && !owner.releaseRequested) { owner.scene = scene; owner.uploaded = true; }
    }
  }

  /** Called only AFTER Scene synchronously destroys old flat/partial buffers. */
  afterSceneCleanup(scene: object, liveModels: ReadonlySet<string>): void {
    for (const [id, owner] of this.owners) {
      if (owner.scene && owner.scene !== scene) continue;
      if (owner.scene === scene) owner.scene = undefined;
      // A new source may be building its payload while an unrelated scene
      // rebuild runs. It is not a removed model merely because commit is pending.
      if (owner.releaseRequested || (owner.uploaded && !liveModels.has(id))) this.releaseOwner(id, owner);
    }
    // Once every owner/range is gone, a new AOI can use a fresh generation.
    // Never reset while a retained parent or pending source still owns resources.
    this.maybeResetGeneration();
  }

  afterRendererDestroyed(scene: object, liveModels: ReadonlySet<string>): void {
    // Store CPU geometry survives viewport remounts. Only removed/requested
    // owners are released; retained models keep a conservative future-upload slot.
    this.afterSceneCleanup(scene, liveModels);
  }

  /** A committed model can be removed before its first GPU upload. Pending
   * reservations absent from both model sets must remain owned. */
  modelsRemoved(previous: ReadonlyMap<string, unknown>, current: ReadonlyMap<string, unknown>): void {
    for (const [id, owner] of this.owners) {
      if (!previous.has(id) || current.has(id)) continue;
      owner.releaseRequested = true;
      if (!owner.scene) this.releaseOwner(id, owner);
    }
  }

  /** Temporary decoded-byte hold for split sibling layers before their own loads start. */
  reserveTemporaryDecode(layers: readonly SiteContextLayer[]): { release(): void } {
    const meshes = layers.flatMap(layer => layer.features.flatMap(feature => feature.mesh ? [feature.mesh] : []));
    const decodedBytes = bufferBytes(meshes);
    if (decodedBytes === 0) return { release() {} };
    this.maybeResetGeneration();
    const decision = this.ledger.tryReserve(this.ledger.generation, {
      inFlightBytes: 0, decodedBytes, gpuBytes: 0, textureBytes: 0, entityIds: 0,
    });
    accepted(decision);
    if (!decision.ok) throw new Error('Unreachable refused temporary context reservation');
    return { release: () => { decision.reservation.release(); } };
  }

  private releaseOwner(id: string, owner: Owner): void {
    owner.reservation.release();
    for (const mesh of owner.meshes) this.meshOwners.delete(mesh);
    owner.meshes.clear();
    this.owners.delete(id);
    this.maybeResetGeneration();
  }

  private maybeResetGeneration(): void {
    const accounting = this.ledger.snapshot();
    if (!accounting.disposed && this.owners.size === 0 && accounting.reservations === 0 && accounting.retiredEntityIds > 0) {
      this.ledger.nextGeneration();
    }
  }
}

const sceneCleanupObservers = new Set<(scene: object, liveModels: ReadonlySet<string>) => void>();
export const observeContextSceneCleanup = (observer: (scene: object, liveModels: ReadonlySet<string>) => void): void => { sceneCleanupObservers.add(observer); };
const session = new ContextBudgetSession();
let watchingRemoval = false;
export const contextBudgetLedger = session.ledger;
/** Temporary decoded-byte hold for split sibling layers before their own loads start. */
export const reserveTemporaryContextDecode = (layers: readonly SiteContextLayer[]): { release(): void } =>
  session.reserveTemporaryDecode(layers);
export const reserveContextSnapshot = (modelId: string, snapshot: { layers: readonly SiteContextLayer[] }, sourceBytes: number): ContextSnapshotLease => {
  if (!watchingRemoval) {
    watchingRemoval = true;
    useViewerStore.subscribe((state, previous) => {
      if (state.models !== previous.models) session.modelsRemoved(previous.models, state.models);
    });
  }
  return session.reserve(modelId, snapshot, sourceBytes);
};
export const markContextGpuOwnership = (scene: object, meshes: readonly MeshData[], indices?: ReadonlyMap<string, number>): void => session.markUpload(scene, meshes, indices);
export const releaseContextBudgetsAfterSceneCleanup = (scene: object, liveModels: ReadonlySet<string>): void => { session.afterSceneCleanup(scene, liveModels); for (const observer of sceneCleanupObservers) observer(scene, liveModels); };
export const releaseContextBudgetsAfterRendererDestroyed = (scene: object, liveModels: ReadonlySet<string>): void => { session.afterRendererDestroyed(scene, liveModels); for (const observer of sceneCleanupObservers) observer(scene, liveModels); };
