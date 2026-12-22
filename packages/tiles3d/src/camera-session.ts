/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { FeatureMesh } from './content/features.js';
import { BudgetExhaustedError, BudgetedFetcher, type TilesCache } from './fetcher.js';
import { positiveInteger } from './limits.js';
import { readTilesetRegionUsing, type ReadTilesetRegionOptions, type RegionReadResult } from './read.js';
import { prepareRegion, type GeoRegion } from './volume.js';

export interface CameraSessionFeature { key: string; localId: number; mesh: FeatureMesh }
export interface CameraSessionSink {
  /** Atomically adopt the whole next set, or throw leaving the previous set intact.
   * The host must reserve renderer/metadata capacity before adoption. */
  replace(features: readonly CameraSessionFeature[]): void;
}
export interface CameraSessionOptions extends Omit<ReadTilesetRegionOptions, 'region' | 'signal' | 'cache'> {
  /** Explicit source-declared identity column; no geometric or batch-ID guessing. */
  identityProperty: string;
  maxResidentBytes?: number;
  maxCacheBytes?: number;
  maxEntityIds?: number;
  maxIdentityBytes?: number;
  maxUpdates?: number;
}
export interface CameraSessionUpdate {
  state: 'adopted' | 'retained' | 'superseded';
  reason?: string;
  read?: RegionReadResult;
}

class ByteCache implements TilesCache {
  readonly entries = new Map<string, Uint8Array>();
  bytes = 0;
  constructor(private readonly capacity: number) {}
  get(key: string): Uint8Array | undefined {
    const value = this.entries.get(key);
    if (value) { this.entries.delete(key); this.entries.set(key, value); }
    return value;
  }
  set(key: string, value: Uint8Array): void {
    if (value.byteLength > this.capacity) return;
    const old = this.entries.get(key);
    if (old) { this.bytes -= old.byteLength; this.entries.delete(key); }
    while (this.bytes + value.byteLength > this.capacity) {
      const first = this.entries.entries().next().value;
      if (!first) break;
      this.bytes -= first[1].byteLength; this.entries.delete(first[0]);
    }
    this.entries.set(key, value); this.bytes += value.byteLength;
  }
  clear(): void { this.entries.clear(); this.bytes = 0; }
}

function canonicalIdentityKey(property: string, value: string | number, sourceClass?: string): string {
  return JSON.stringify(sourceClass !== undefined ? [property, sourceClass, value] : [property, value]);
}

/** Finite camera-window sessions over the existing 3D Tiles traversal/codec path.
 * Each complete query replaces atomically. Failed/partial children retain the
 * previous view. This does not claim progressive per-child renderer adoption or
 * hard bounds on codec heaps; those are host responsibilities. */
export class TilesetCameraSession {
  private readonly cache: ByteCache;
  private readonly fetcher: BudgetedFetcher;
  private readonly ids = new Map<string, number>();
  private readonly residentLimit: number;
  private readonly idLimit: number;
  private readonly identityLimit: number;
  private readonly updateLimit: number;
  private current: CameraSessionFeature[] = [];
  private residentBytes = 0;
  private identityBytes = 0;
  private updates = 0;
  private generation = 0;
  private controller: AbortController | null = null;
  private disposed = false;
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly options: CameraSessionOptions, private readonly sink: CameraSessionSink) {
    if (!options.identityProperty || options.identityProperty.length > 256) throw new RangeError('A bounded source identity property is required');
    if (options.metadataIdentityProperty !== undefined && options.metadataIdentityProperty !== options.identityProperty) {
      throw new RangeError('metadataIdentityProperty must match identityProperty when both are specified');
    }
    this.residentLimit = positiveInteger(options.maxResidentBytes, 32 * 1024 * 1024, 'maxResidentBytes');
    this.idLimit = positiveInteger(options.maxEntityIds, 50_000, 'maxEntityIds');
    this.identityLimit = positiveInteger(options.maxIdentityBytes, 2 * 1024 * 1024, 'maxIdentityBytes');
    this.updateLimit = positiveInteger(options.maxUpdates, 256, 'maxUpdates');
    this.cache = new ByteCache(positiveInteger(options.maxCacheBytes, 16 * 1024 * 1024, 'maxCacheBytes'));
    this.fetcher = new BudgetedFetcher({ ...options, cache: this.cache });
  }

  get stats() {
    return { ...this.fetcher.stats, cacheBytes: this.cache.bytes, residentBytes: this.residentBytes,
      residentFeatures: this.current.length, allocatedIds: this.ids.size, identityBytes: this.identityBytes, updates: this.updates, disposed: this.disposed };
  }
  /** Local identities remain allocated across eviction. A fresh scene/session is
   * the only recovery from exhaustion; a stale global ID is never recycled. */
  localId(sourceId: string | number, sourceClass?: string): number | undefined {
    return this.ids.get(canonicalIdentityKey(this.options.identityProperty, sourceId, sourceClass));
  }

  update(region: GeoRegion, maxGeometricError = 0): Promise<CameraSessionUpdate> {
    if (this.disposed) return Promise.reject(new Error('Camera session disposed'));
    prepareRegion(region);
    if (!Number.isFinite(maxGeometricError) || maxGeometricError < 0) return Promise.reject(new RangeError('Invalid geometric error'));
    if (this.updates >= this.updateLimit) return Promise.resolve({ state: 'retained', reason: 'session-update-capacity' });
    this.updates++;
    this.controller?.abort();
    const controller = new AbortController(); this.controller = controller;
    const generation = ++this.generation;
    const work = this.tail.then(() => this.read(region, maxGeometricError, generation, controller));
    // swallow-ok: callers retain the rejecting work promise; the serialization tail must remain usable.
    this.tail = work.then(() => undefined, () => undefined);
    return work;
  }

  private async read(region: GeoRegion, error: number, generation: number, controller: AbortController): Promise<CameraSessionUpdate> {
    if (controller.signal.aborted || this.disposed) return { state: 'superseded' };
    // Both the old displayed view and the decoded replacement coexist. Limit
    // staging independently; the host ledger still accounts GPU/worker heaps.
    const maxVertices = Math.min(this.options.maxDecodedVertices ?? Infinity, Math.floor(this.residentLimit / 72));
    const maxIndices = Math.min(this.options.maxDecodedIndices ?? Infinity, Math.floor(this.residentLimit / 8));
    let read: RegionReadResult;
    try {
      read = await readTilesetRegionUsing({ ...this.options, metadataIdentityProperty: this.options.identityProperty, region, maxGeometricError: error,
        maxDecodedVertices: maxVertices, maxDecodedIndices: maxIndices, signal: controller.signal }, this.fetcher.fork(controller.signal));
    } catch (cause) {
      if (controller.signal.aborted || this.disposed) return { state: 'superseded' };
      if (cause instanceof BudgetExhaustedError) return { state: 'retained', reason: cause.reason };
      throw cause;
    }
    if (generation !== this.generation || this.disposed || controller.signal.aborted) return { state: 'superseded' };
    if (!read.complete) return { state: 'retained', reason: read.truncation?.reason ?? 'incomplete-query', read };
    const next: CameraSessionFeature[] = [];
    const keys = new Set<string>(); let bytes = 0; let newIds = 0; let identityBytes = this.identityBytes;
    for (const mesh of read.features) {
      let raw: unknown;
      let sourceClass: string | undefined;
      if (mesh.sourceObjectIdentity !== undefined) {
        if (mesh.sourceObjectIdentity.property !== this.options.identityProperty) {
          return { state: 'retained', reason: 'missing-source-identity', read };
        }
        raw = mesh.sourceObjectIdentity.value;
        sourceClass = mesh.sourceObjectIdentity.class;
      } else if (Object.hasOwn(mesh.attributes, this.options.identityProperty)) {
        raw = mesh.attributes[this.options.identityProperty];
        sourceClass = mesh.surfaces?.[0]?.class;
      } else {
        return { state: 'retained', reason: 'missing-source-identity', read };
      }
      if ((typeof raw !== 'string' && typeof raw !== 'number') || (typeof raw === 'number' && !Number.isSafeInteger(raw))) {
        return { state: 'retained', reason: 'missing-source-identity', read };
      }
      if (typeof raw === 'string' && (!raw || raw.length > 1024)) {
        return { state: 'retained', reason: 'ambiguous-source-identity', read };
      }
      const key = canonicalIdentityKey(this.options.identityProperty, raw, sourceClass);
      if (key.length > 2048 || keys.has(key)) return { state: 'retained', reason: 'ambiguous-source-identity', read };
      keys.add(key);
      bytes += mesh.positions.byteLength + mesh.indices.byteLength + (mesh.normals?.byteLength ?? 0);
      if (bytes > this.residentLimit) return { state: 'retained', reason: 'resident-capacity', read };
      const localId = this.ids.get(key) ?? this.ids.size + ++newIds;
      if (localId > this.idLimit) return { state: 'retained', reason: 'entity-id-capacity', read };
      if (!this.ids.has(key)) identityBytes += key.length * 2 + 64;
      if (identityBytes > this.identityLimit) return { state: 'retained', reason: 'identity-byte-capacity', read };
      next.push({ key, localId, mesh });
    }
    this.sink.replace(next); // Atomic host transaction; failure does not burn identities.
    for (const item of next) this.ids.set(item.key, item.localId);
    this.current = next; this.residentBytes = bytes; this.identityBytes = identityBytes;
    return { state: 'adopted', read };
  }

  dispose(): void {
    if (this.disposed) return;
    this.sink.replace([]);
    this.disposed = true; this.generation++; this.controller?.abort();
    this.current = []; this.residentBytes = 0; this.identityBytes = 0; this.cache.clear(); this.ids.clear();
  }
}
