/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export { buildTreeData } from './spatialTreeBuilder.js';
export { buildGroupTree, resolveMemberGeometry, type ResolvedMemberGeometry } from './groupTreeBuilder.js';
// Re-exported so callers and tests keep importing these from here.
export { GROUP_ENTITY_TYPES, groupMatchesSubFilter } from './groupEntityTypes.js';
export type { GroupSubFilter } from './groupEntityTypes.js';
export {
  elevationKey,
  compareStoreyEntries,
  getNodeType,
  buildUnifiedStoreys,
  getUnifiedStoreyElements,
  type GeorefMutationsByModel,
} from './unifiedStoreys.js';
export { buildTypeTree, buildIfcTypeTree, type AuthoredProduct } from './typeTreeBuilder.js';
export { buildMaterialTree } from './materialTreeBuilder.js';
export { filterNodes, splitNodes } from './treeProjection.js';
