/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/sdk — The scripting SDK for ifc-lite
 *
 * Single entry point for all BIM automation:
 *
 * ```ts
 * import { createBimContext } from '@ifc-lite/sdk';
 *
 * // Embedded mode (viewer internal)
 * const bim = createBimContext({ backend: myLocalBackend });
 *
 * // Connected mode (cross-tab)
 * import { BroadcastTransport } from '@ifc-lite/sdk';
 * const transport = new BroadcastTransport('ifc-lite');
 * const bim = createBimContext({ transport });
 *
 * // Use the API
 * const walls = bim.query().byType('IfcWall').toArray();
 * bim.viewer.colorize(walls.map(w => w.ref), '#ff0000');
 * ```
 */

// ============================================================================
// Schema-aware normalizer wiring
// ============================================================================
// The mutations package can't import the parser registry (cycle), so it
// only enforces a regex shape on `addEntity()` types. By registering
// the parser's registry helpers at SDK load time we promote that to
// a full schema-registry check — typos like `IfcWal` get rejected,
// and callers see canonical PascalCase on `EntityRef.type`.
import { normalizeIfcTypeName, isKnownType, isInstantiable } from '@ifc-lite/parser';
import { setEntityTypeNormalizer } from '@ifc-lite/mutations';
setEntityTypeNormalizer((type) => {
  // Reject anything the schema registry doesn't know about. Vendor
  // extensions are intentionally not allowed via this path — scripts
  // should consume the raw-attribute API for those.
  if (!isKnownType(type)) return '';
  // Reject abstract EXPRESS supertypes (IfcProduct, IfcRoot,
  // IfcRelationship, ...). They are real classes, so `isKnownType` alone
  // accepts them, but they cannot be instantiated: writing
  // `#N=IFCPRODUCT(...)` produces a STEP record that isn't valid IFC
  // (#2035). This is the single choke point every authoring boundary
  // funnels through (SDK `store.addEntity`, `StoreEditor.addEntity` for
  // direct callers, and the MCP `entity_create` tool via `ensureEditor()`),
  // so the check belongs here rather than duplicated at each call site.
  if (!isInstantiable(type)) return '';
  return normalizeIfcTypeName(type);
});

// ============================================================================
// Core, host, and transport
// ============================================================================

export { BimContext, createBimContext } from './context.js';
export { BimHost } from './host.js';
export { entityRefToString, stringToEntityRef, dispatchToBackend } from './types.js';
export { BroadcastTransport } from './transport/broadcast.js';
export { MessagePortTransport } from './transport/message-port.js';
export { RemoteBackend } from './transport/remote-backend.js';

// ============================================================================
// Topic export groups (kept side-effect-free for bundler tree-shaking)
// ============================================================================

export type * from './exports/types.js';
export * from './exports/namespaces.js';
export * from './exports/authoring.js';
export * from './exports/create.js';
export * from './ags4-exports.js';
