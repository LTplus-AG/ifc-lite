/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The existing native metadata surface, with explicit current type quantity coverage. */
export { resolveEffectiveEntityRecord, type EffectiveEntityRecord, type EntityRecordEdits } from './effective-entity-record.js';
export { effectiveMetadataRecord } from './effective-metadata-record.js';
export { namedMetadataValue, positionalMetadataValue } from './metadata-edit-value.js';
export { effectiveStructuralView } from './effective-structural-view.js';
export { resolveEffectiveRelationshipOverlay, effectiveRelationshipEdges, type EffectiveRelationship, type EffectiveRelationshipOverlay, type RelationshipOverlayReader } from './effective-relationship-overlay.js';
export { effectiveSpatialEdges, type EffectiveSpatialEdges } from './effective-spatial-edges.js';
export { effectiveSpatialMemberIds, effectiveSpatialMembersOf, type EffectiveSpatialContext } from './effective-spatial-members.js';
export { effectiveStoreyId, effectiveStoreyResolver } from './effective-storey.js';
export { readCurrentTypeQuantities, type CurrentTypeQuantityResult } from './current-type-quantities.js';
export { readCurrentProjectUnits, type CurrentProjectUnitResult } from './current-project-units.js';
