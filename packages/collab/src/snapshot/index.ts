/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export {
  seedFromIfcx,
  applyIfcxOverlay,
  parseIfcxInput,
  type SeedOptions,
  type OverlayOptions,
  type IfcxInput,
} from './from-ifcx.js';
export {
  seedFromStep,
  guidToPath,
  type StepSeedEntity,
  type StepSeedSource,
  type SeedFromStepOptions,
  type SeedFromStepResult,
  type CollabSchemaVersion,
} from './from-step.js';
export { snapshotToIfcx, serializeIfcx, type SnapshotOptions } from './to-ifcx.js';
export { readableSnapshot } from './readable.js';
export { roomTreeRules } from './tree-rules.js';
export { withOlderAttributeEdits } from './older-attribute-edits.js';
export {
  captureBaseline,
  extractUserLayer,
  filterUpdateByClient,
} from './layers.js';
export {
  extractMinimalLayer,
  type ExtractMinimalLayerOptions,
} from './minimal-layer.js';
export {
  publishLayer,
  type PublishLayerOptions,
  type PublishedLayer,
} from './publish-layer.js';
export {
  V5A_ATTR_PREFIX,
  structuredAttributeKey,
  flattenStructuredBranches,
  inflateStructuredAttributes,
  isPropertyValueShaped,
  geometryRecordLookup,
  type StructuredBranchesJSON,
  type InflatedAttributes,
  type GeometryRefCarrier,
  type FlattenOptions,
} from './structured-attrs.js';
export {
  runSnapshotWorker,
  type WorkerRequest,
  type WorkerResponse,
  type WorkerScopeLike,
} from './worker.js';
