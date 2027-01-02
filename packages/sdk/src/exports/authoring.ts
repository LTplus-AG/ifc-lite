/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Store authoring, backend adapter, and spatial/door topology exports
 * re-exported by the `@ifc-lite/sdk` root entry point.
 */

export { createCostBackend } from '../cost-backend.js';
export type { CostModelResolver, ResolvedCostModel } from '../cost-backend.js';
export { createEffectiveRecordOverlay } from '../effective-record-overlay.js';
export * from '../store-authoring-exports.js';
export { resolveLiveOwnerHistoryId } from '../cost-owner-history.js';
export {
  createEffectiveEntityCheck,
  createHeadlessMutateAdapter,
  propertyValueTypeOf,
} from '../headless-mutate.js';
export type { EntityRefCheck } from '../headless-mutate.js';
export type { PhysicalSizePatch } from '../store-physical-types.js';
export {
  RoomCommandConflictError,
  createRoomCommandBackend,
  type RoomGeometryProvider,
  type RoomCommand,
  type RoomCommandResult,
  type PreparedRoomCommand,
} from '../store-room-command.js';
export {
  createAlignCommandBackend,
  type AlignGeometryProvider,
} from '../store-align-command.js';
export {
  analyzeDoorTopology,
  findDoorTopologyRoute,
  analyzeSpatialTopology,
  findSpatialTopologyRoute,
} from '../door-topology.js';
export { resolveModelProjectUnits } from '../headless/project-units-data.js';
export { createEntityUnitsResolver, createStoreQuantityMapper } from '../headless/quantity-unit-mapper.js';
export type {
  DoorTopologyStatus,
  DoorTopologyEvidence,
  DoorTopologyGraph,
  DoorTopologyRoute,
  SpatialTopologyGraph,
  SpatialTopologyRoute,
} from '../door-topology.js';
