/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/collab — Real-time collaborative BIM via CRDT on IFCX.
 *
 * See `docs/architecture/collaboration.md` for the v0.1 → v1.0 roadmap.
 */

// Doc model
export * from './doc/schema.js';
export * from './doc/entity.js';
export * from './doc/placement.js';
export * from './doc/relationship.js';
export * from './doc/geometry.js';
export * from './doc/annotation.js';
export * from './doc/model-slot.js';
export type { SlotUnit, SlotUnits } from './doc/slot-units.js';
export { declaredQuantity, listDeclaredQuantities, type DeclaredQuantity, type QuantityDeclaration } from './doc/quantity-types.js';

// Snapshot / IFCX bridge
export * from './snapshot/index.js';

// Providers
export {
  createIndexedDbProvider,
  createMemoryProvider,
  type IndexedDbProvider,
  type IndexedDbOptions,
} from './providers/indexeddb.js';
export {
  createWebSocketProvider,
  type WebSocketProvider,
  type WebSocketProviderOptions,
  type WebSocketStatus,
} from './providers/websocket.js';
export {
  fetchRoomStateVector,
  roomSocketUrl,
  stateVectorCovers,
  type RelayStateVectorOptions,
} from './providers/relay-state.js';
export {
  createWebRtcProvider,
  type WebRtcProvider,
  type WebRtcProviderOptions,
  type WebRtcStatus,
} from './providers/webrtc.js';

// Sync helpers
export * from './sync/room.js';

// Awareness / presence
export * from './awareness/index.js';

// Undo / redo
export { createUndoManager, UNDO_ORIGIN, type UndoOptions, type UndoController } from './undo.js';

// Conflict detection
export * from './conflicts/index.js';

// Geometry: blob store + CSG-tree CRDT
export * from './geometry/index.js';

// Federation
export * from './federation/index.js';

// Branching (v0.7 starter)
export * from './branch/index.js';

// Mutations bridge (spec §16.3)
export * from './mutations/index.js';

// Viewer bridge (spec §7 viewer mounting)
export * from './viewer-bridge.js';

// Privacy / GDPR helpers (v1.0)
export * from './privacy.js';

// Security: E2E encryption helpers (v1.0)
export * from './security/index.js';

// Perf / benchmark helpers (v0.2)
export * from './perf/index.js';

// Top-level session façade
export {
  createCollabSession,
  CollabSessionDisposedError,
  type CollabSession,
  type CollabSessionOptions,
  type ProviderKind,
} from './session.js';
