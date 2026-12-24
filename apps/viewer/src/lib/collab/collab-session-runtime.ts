/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy runtime bundle for active collaboration sessions, dynamically imported
 * inside `collabSlice.startCollab` alongside `@ifc-lite/collab` so seeding,
 * reconstruction, CRDT mutation bridging, and `@ifc-lite/ifcx` stay off the
 * initial viewer boot bundle.
 */

export { attachRoomSpatialContextMirror } from './room-spatial-context-mirror';
export {
  attachRemoteApply,
  applyRemoteAttribute,
  mirrorAttribute,
  mirrorEntityDelete,
  mirrorPlacement,
  mirrorProperty,
  mirrorPropertyDelete,
} from './mutation-bridge';
export { mirrorPropertySet } from './property-set-send';
export { createRemoteOverlayEntity, deleteRemoteOverlayEntity } from './remote-entity-create';
export { seedGeometryToRoom } from './geometry-sync';
export { runOwnerSeed } from './owner-seed';
export { buildOwnerSeedDeps } from './owner-seed-deps';
export { createSharedBlobStore } from './blob-store';
export { createRoomReconstructor } from './room-reconstruct';
export {
  PLACEMENT_EPS,
  YAW_EPS,
  rendererDeltaForPlacement,
  yawOf,
} from './placement-sweep';
export {
  attachAnnotationInbound,
  annotationToCrdtFields,
} from './annotation-sync';
