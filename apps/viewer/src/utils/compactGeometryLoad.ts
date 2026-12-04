/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { inSmallFileTier } from '@ifc-lite/geometry';

/**
 * Whether this load asks for compact records, before any code is fetched: a primary load past the small-file
 * tier. It is the cache key's `-cg` discriminator (a compact entry holds v29 compact rows a reopen pages again).
 */
export function compactGeometryExpected(kind: 'primary' | 'federated', byteLength: number): boolean {
  return kind === 'primary' && !inSmallFileTier(byteLength);
}

/** How long a load waits for the compact code before it goes on without it. */
const COMPACT_CODE_WAIT_MS = 10_000;

/**
 * The cell size to hand `GeometryProcessor.compactCellSize` for this load, or
 * `undefined` to leave the encoder off.
 *
 * A primary load past the small-file tier always asks its geometry workers for
 * compact GPU records. Three loads stay on exact f32 meshes:
 * - a source in the small-file tier (`inSmallFileTier`, under 10 MiB of the
 *   bytes the pool meshes, the tier the global instance plan and out-of-core
 *   skip): it takes the fast path and the mesh cache, and gains little memory
 *   from pages (#11907);
 * - a federated model: its ids are re-homed after its workers ran, so its
 *   records would carry the wrong ids and the renderer would decode every one
 *   of them onto its f32 path again;
 * - a load whose compact code fails to fetch, or stalls past the wait.
 *
 * Nothing of the compact path is in the eager bundle: a load past the tier
 * fetches compactGeometryConfig.ts and, through it, the record decoder and the
 * renderer's page code. A load that stays on f32 fetches nothing.
 *
 * @param loadCode fetches the compact code and returns its cell size; tests replace it.
 */
export async function compactCellSizeForLoad(
  kind: 'primary' | 'federated',
  byteLength: number,
  loadCode: () => Promise<number> = () => import('./compactGeometryConfig.js').then((config) => config.enableCompactGeometry()),
): Promise<number | undefined> {
  if (!compactGeometryExpected(kind, byteLength)) return undefined;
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
