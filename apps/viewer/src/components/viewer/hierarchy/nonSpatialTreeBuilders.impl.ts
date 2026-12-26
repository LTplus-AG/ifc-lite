/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy implementation target for non-spatial hierarchy grouping modes
 * (`type`, `ifc-type`, `material`, `groups`). Keeps `typeTreeBuilder`
 * (`expandTypeNamesToDescendants` -> `schema-tables`), `materialTreeBuilder`
 * (`material-resolver` -> `parser-lazy`), and `classificationTreeBuilder`
 * (`classification-usage-tree` -> `parser-lazy`) off cold first-model open
 * when the default `spatial` tab is active.
 */

export { buildTypeTree, buildIfcTypeTree } from './typeTreeBuilder.js';
export { buildMaterialTree } from './materialTreeBuilder.js';
export { buildGroupTree } from './groupTreeBuilder.js';
export { buildClassificationTree } from './classificationTreeBuilder.js';
