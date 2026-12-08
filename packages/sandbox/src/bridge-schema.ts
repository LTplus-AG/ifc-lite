/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bridge Schema entry point (`@ifc-lite/sandbox/schema`).
 *
 * Pure barrel re-exporting declarative namespace schemas (`bridge-namespaces.ts`)
 * alongside the runtime namespace builder (`bridge-runtime.ts`) and value
 * marshaler (`bridge-marshal.ts`) so the published `@ifc-lite/sandbox/schema`
 * surface remains intact while `"sideEffects": false` lets bundlers drop unused
 * runtime re-exports for eager schema-only consumers.
 */

export { NAMESPACE_SCHEMAS } from './bridge-namespaces.js';
export type {
  BridgeCallContext,
  LlmTaskIntent,
  MethodPlacementKind,
  MethodSchema,
  MethodSemanticContract,
  NamespaceSchema,
} from './bridge-namespaces.js';
export { buildSchemaNamespaces, disposeSchemaNamespaceSession } from './bridge-runtime.js';
export { marshalValue } from './bridge-marshal.js';
