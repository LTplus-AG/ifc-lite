/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Types
export type {
  ListDataProvider,
  ListDefinition,
  ListResult,
  ListRow,
  CellValue,
  ColumnDefinition,
  PropertyCondition,
  ConditionOperator,
  UnreadableListCondition,
  ListClassificationRef,
  ListGrouping,
  ListGroup,
  ListSummary,
  ListScheduleRow,
  DiscoveredColumns,
} from './types.js';
export type { ListModelTagScope } from './model-tag-scope.js';
export { ENTITY_ATTRIBUTES, type EntityAttribute } from './entity-attributes.js';

// Engine
export { MAX_NAMED_SET_READ_NAMES } from './column-values.js';
export {
  executeList, listResultToCSV, summariseListRows, groupingColumnIds, groupPathKey, toScheduleRows,
  ZONE_MODE_VOLUME, ZONE_MODE_BREAKDOWN, isZoneVolumeMode,
} from './engine.js';

// Name pattern matching (Bonsai-style `/regex/` set/property names)
export { compileNameMatcher, isNamePattern } from './name-pattern.js';
export { isSavedListShape, migrateLegacyListConditions, migrateLegacyListDefinition } from './legacy-condition-migration.js';
export { listConditionMatcher } from './list-condition-matcher.js';
export { listConditionValueKind, type ListConditionValueKind } from './condition-value-kind.js';

// Column discovery
export { discoverColumns } from './discovery.js';

// Presets
export { LIST_PRESETS } from './presets.js';
