/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Moves a federated processed slot into the federation's render frame before
 * it registers.
 *
 * The processing server picks each file's origin shift on its own: the median
 * of sampled placement translations, used when it is beyond the large-coordinate
 * threshold (`rust/geometry/src/router/rtc_offset.rs`). Two discipline files of
 * one georeferenced project therefore usually arrive with DIFFERENT shifts, and
 * served models carry no `wasmRtcOffset`, so the viewer's RTC convergence has
 * no anchor to move them onto (`federationRtcRebase.ts`). Left alone, each slot
 * would render in its own frame, apart from the others.
 *
 * Render coordinates are `world - shift`, so a slot meshed against `S_slot`
 * joins a federation drawn against `S_fed` by moving every piece by
 * `d = S_slot - S_fed` (Y-up):
 * - a flat mesh moves its f64 `origin`, never its f32 `positions`, as
 *   `rtc-rebase.ts` does, so millimetre detail survives map-size shifts;
 * - a GPU-instanced occurrence moves its transform's translation (row-major,
 *   IFC Z-up, the shard's own frame). `d` is the DIFFERENCE of two shifts,
 *   normally metres to a few kilometres, well inside f32 precision there;
 * - the frame record takes the federation's shift; world bounds and the
 *   instanced-only world boxes do not change.
 *
 * This runs before the federated finalize, so a MapConversion alignment then
 * sees the slot in the federation's frame, and two slots with the same map
 * conversion come out as `identity`.
 */

import {
  decodeInstancedShard,
  encodeInstancedShard,
  type CoordinateInfo,
  type GeometryResult,
  type Vec3,
} from '@ifc-lite/geometry';
import { totalYupOffset, viewerToIfcAxes } from '@ifc-lite/geometry/world-frame';

const isZero = (v: Readonly<Vec3>) => v.x === 0 && v.y === 0 && v.z === 0;
const shift = (box: { min: Vec3; max: Vec3 }, d: Readonly<Vec3>) => ({
  min: { x: box.min.x + d.x, y: box.min.y + d.y, z: box.min.z + d.z },
  max: { x: box.max.x + d.x, y: box.max.y + d.y, z: box.max.z + d.z },
});

/** The Y-up render translation that moves a slot's geometry from its own frame into `federation`'s. */
export function servedFrameDelta(slot: CoordinateInfo, federation: CoordinateInfo): Vec3 {
  const from = totalYupOffset(slot), to = totalYupOffset(federation);
  return { x: from.x - to.x, y: from.y - to.y, z: from.z - to.z };
}

/** One shard with every occurrence moved by `d` (Y-up); template keys, own-order mark, item ids and finishes kept. */
function moveShard(shard: ArrayBuffer, d: Readonly<Vec3>): ArrayBuffer {
  const decoded = decodeInstancedShard(shard);
  const z = viewerToIfcAxes(d); // the transform is row-major in the shard's IFC Z-up frame
  const keys = decoded.templateKeys;
  return encodeInstancedShard(
    decoded.templates.map((template, index) => {
      const key = keys?.[index] ? keys[index].split(':').map(Number) as [number, number] : undefined;
      return { positions: template.positions, normals: template.normals, indices: template.indices, origin: template.origin, ...(key ? { key } : {}) };
    }),
    decoded.instances.map((instance) => {
      const transform = Array.from(instance.transform);
      transform[3] += z.x; transform[7] += z.y; transform[11] += z.z;
      return { templateIndex: instance.templateIndex, entityId: instance.entityId, color: instance.color, transform,
        ...(instance.itemId !== undefined ? { itemId: instance.itemId } : {}),
        ...(instance.appearanceStyleId !== undefined ? { appearanceStyleId: instance.appearanceStyleId } : {}),
        ...(instance.metallic !== undefined ? { metallic: instance.metallic } : {}),
        ...(instance.roughness !== undefined ? { roughness: instance.roughness } : {}) };
    }),
    { ownOrder: decoded.ownOrder },
  );
}

/**
 * Move every flat mesh (its origin, in place) and every shard by `d` (Y-up); returns the moved shards.
 * `onShardError` answers for a shard that cannot be moved; without it the error is the caller's.
 */
export function moveGeometryParts(
  geometry: Pick<GeometryResult, 'meshes'>,
  shards: readonly ArrayBuffer[],
  d: Readonly<Vec3>,
  onShardError: (shard: ArrayBuffer, error: unknown) => ArrayBuffer = (_, error) => { throw error; },
): ArrayBuffer[] {
  for (const mesh of geometry.meshes) {
    const origin = mesh.origin ?? [0, 0, 0]; // a new array: origins may be shared between pieces
    mesh.origin = [origin[0] + d.x, origin[1] + d.y, origin[2] + d.z];
  }
  return shards.map((shard) => { try { return moveShard(shard, d); } catch (error) { return onShardError(shard, error); } });
}

/**
 * Move a served slot into `federation`'s frame, in place for the geometry (this
 * load owns it) and by returning the moved shards. No federation frame (the
 * slot is the first model) or an identical shift leaves everything as it is.
 * A shard that cannot be moved stays in the slot's frame, with a warning: its
 * occurrences then render apart from the rest of the model.
 */
export function joinFederationFrame(
  geometry: GeometryResult | null,
  shards: ArrayBuffer[],
  federation: CoordinateInfo | null | undefined,
  modelId: string,
): ArrayBuffer[] {
  if (!geometry || !federation) return shards;
  const d = servedFrameDelta(geometry.coordinateInfo, federation);
  if (isZero(d)) return shards;
  const moved = moveGeometryParts(geometry, shards, d, (shard, error) => {
    console.warn(`[ifc-lite] Federation slot ${modelId}: an instanced shard could not join the federation frame and renders apart`, error);
    return shard;
  });
  const info = geometry.coordinateInfo;
  geometry.coordinateInfo = {
    ...info,
    originShift: { ...federation.originShift },
    wasmRtcOffset: federation.wasmRtcOffset,
    hasLargeCoordinates: federation.hasLargeCoordinates,
    shiftedBounds: shift(info.shiftedBounds, d),
  };
  console.info(`[ifc-lite] Federation slot ${modelId}: moved into the federation frame by (${d.x}, ${d.y}, ${d.z}) m`);
  return moved;
}
