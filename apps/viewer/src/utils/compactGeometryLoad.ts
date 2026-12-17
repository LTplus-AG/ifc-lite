/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { canRunWorkerPool, inSmallFileTier } from '@ifc-lite/geometry';
import { isCompactCellSize } from '@ifc-lite/geometry/compact';

/** Where a load runs: whether this environment has the geometry worker pool, the only meshing path that makes compact records. */
export interface CompactLoadEnv {
  workerPool?: boolean;
}

/**
 * Whether this load will make compact records, as far as is known before any code is fetched: a primary load past the
 * small-file tier, in an environment with the geometry worker pool (without it `processAdaptive` meshes f32 on the
 * main thread). It is the cache lookup's `-cg` discriminator; a write keys by the records the load actually returned.
 */
export function compactGeometryExpected(kind: 'primary' | 'federated', byteLength: number, { workerPool = canRunWorkerPool(byteLength) }: CompactLoadEnv = {}): boolean {
  return kind === 'primary' && !inSmallFileTier(byteLength) && workerPool;
}

/**
 * The load's one outcome of the compact code (`compactCellSizeForLoad`): every call shares the first one's fetch and
 * wait. A cache hit that waited on a stalled fetch and the parse it falls back to spend one wait, not two.
 */
export function compactCellSizeOnce(kind: 'primary' | 'federated', byteLength: number, options?: CompactLoadOptions): () => Promise<number | undefined> {
  let outcome: Promise<number | undefined> | undefined;
  return () => (outcome ??= compactCellSizeForLoad(kind, byteLength, options));
}

/** The two warm-reopen entries of one source: compact rows (`-cg`) or exact f32 meshes. */
export type CacheEntryKind = 'compact' | 'f32';

/** What the cache lookup knows when it picks an entry. */
export interface CacheLookupFacts {
  /** `compactGeometryExpected`: a primary load past the small-file tier, with the geometry worker pool. */
  compactLoad: boolean;
  /** The compact code (decoder and page code) loaded for this load; asked only when a compact entry exists. */
  codeAvailable: boolean;
  compactEntry: boolean;
  f32Entry: boolean;
}

/**
 * The cache entries a load can serve, in the order it tries them; the first is served, an empty list is a miss and the
 * load parses. Every kind returned is one the loader serves, so nothing is picked and then refused:
 * - the compact entry, first, when the load is a compact load, the entry exists and the compact code is available
 *   (its meshes page again on reopen, which needs that code; a federated, small-tier or no-pool load never reads it);
 * - the f32 entry, whenever it exists: it holds no compact rows, so any load serves it, as f32 meshes.
 * The choice is made before any decode. An entry served but then rejected by its decode (a corrupt payload) is deleted
 * (`loadFromCache`), and the loader looks up again, so the next entry in this order is served before the load parses.
 * Only a miss writes, under the key of the records its parse returned (`-cg` only if it made compact rows). So an f32
 * entry is never upgraded in place: a compact load keeps serving it until it stops serving (the file changes or fails
 * its source check, the entry fails to decode, the cache format moves, or site data is cleared), and the parse after
 * that writes `-cg`.
 */
export function servableCacheEntries({ compactLoad, codeAvailable, compactEntry, f32Entry }: CacheLookupFacts): CacheEntryKind[] {
  const kinds: CacheEntryKind[] = [];
  if (compactLoad && compactEntry && codeAvailable) kinds.push('compact');
  if (f32Entry) kinds.push('f32');
  return kinds;
}

/**
 * The loader's cache lookup: gathers `servableCacheEntries`' facts and returns its first entry (or a miss). It reads
 * the compact entry only for a compact load, asks for the compact code (`compactSize`, the load's one outcome) only
 * when that entry exists, and reads the f32 entry only when the compact one is not served: the f32 entry is last in
 * the order, so it changes nothing before then. A load serving f32 never waits on the compact code unless a compact
 * entry was there to try. `rejected` is the key of an entry this load already served and its decode rejected: that
 * entry counts as absent (and is not read) even if it is still stored, so the next servable entry is found.
 */
export async function findServableCacheEntry<T>(
  compactLoad: boolean,
  keyFor: (compactRecords: boolean) => string,
  read: (key: string) => Promise<T | null>,
  compactSize: () => Promise<number | undefined>,
  rejected?: string,
): Promise<{ entry: T | null; key: string }> {
  const readUnrejected = (key: string) => (key === rejected ? Promise.resolve(null) : read(key));
  const compact = compactLoad ? await readUnrejected(keyFor(true)) : null;
  const codeAvailable = compact !== null && isCompactCellSize(await compactSize());
  const f32 = compact !== null && codeAvailable ? null : await readUnrejected(keyFor(false));
  const [served] = servableCacheEntries({ compactLoad, codeAvailable, compactEntry: compact !== null, f32Entry: f32 !== null });
  if (served === 'compact') return { entry: compact, key: keyFor(true) };
  if (served === 'f32') return { entry: f32, key: keyFor(false) };
  return { entry: null, key: keyFor(compactLoad) }; // a miss: the key names nothing served; the parse writes by its records
}

/** A load's environment and, for tests, how it fetches the compact code. */
export interface CompactLoadOptions extends CompactLoadEnv {
  loadCode?: () => Promise<number>;
}

/** How long a load waits for the compact code before it goes on without it. */
const COMPACT_CODE_WAIT_MS = 10_000;

/**
 * The cell size to hand `GeometryProcessor.compactCellSize` for this load, or
 * `undefined` to leave the encoder off.
 *
 * A primary load past the small-file tier always asks its geometry workers for
 * compact GPU records. Four loads stay on exact f32 meshes:
 * - a source in the small-file tier (`inSmallFileTier`, under 10 MiB of the
 *   bytes the pool meshes, the tier the global instance plan and out-of-core
 *   skip): it takes the fast path, and gains little memory from pages
 *   (#11907);
 * - a federated model: its ids are re-homed after its workers ran, so its
 *   records would carry the wrong ids and the renderer would decode every one
 *   of them onto its f32 path again;
 * - a load with no geometry worker pool (no shared memory, workers or second
 *   core): it meshes on the main thread, which makes no compact records;
 * - a load whose compact code fails to fetch, or stalls past the wait.
 *
 * Nothing of the compact path is in the eager bundle: a load past the tier
 * fetches compactGeometryConfig.ts and, through it, the record decoder and the
 * renderer's page code. A load that stays on f32 fetches nothing.
 *
 * `options.loadCode` fetches the compact code and returns its cell size, and `options.workerPool` says where the load
 * runs (default: this environment); tests replace both.
 */
export async function compactCellSizeForLoad(kind: 'primary' | 'federated', byteLength: number, options: CompactLoadOptions = {}): Promise<number | undefined> {
  const { loadCode = () => import('./compactGeometryConfig.js').then((config) => config.enableCompactGeometry()) } = options;
  if (!compactGeometryExpected(kind, byteLength, options)) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // A fetch that stalls must not hold the load: after the wait it proceeds on f32 meshes.
    const stalled = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), COMPACT_CODE_WAIT_MS); });
    return await Promise.race([loadCode(), stalled]);
  } catch (error) {
    console.warn('[compactGeom] code failed to load; f32 meshes', error);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
