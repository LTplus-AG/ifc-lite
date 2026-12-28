/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite query <file.ifc> [options]
 *
 * Query entities from an IFC file with type and property filters.
 * Supports all entity data: properties, quantities, materials,
 * classifications, attributes, relationships, type properties.
 */

import { SelectorUnsupportedError } from '@ifc-lite/query';
import { createReadOnlyInheritedContext } from '../type-inherited-values.js';
import { getFlag, hasFlag, fatal, validateLimit, positionals } from '../output.js';
import { sortEntities } from './query-aggregation.js';
import { QUERY_VALUE_FLAGS } from './query-flags.js';
import { resolveStoreyIds } from './query-storey.js';
import { VALID_GROUP_BY_KEYS, outputCount, outputSum, outputAggregation, outputGroupBy, outputEntities } from './query-output.js';
import { outputQuantityNames, outputPropertyNames, outputUniqueValues, outputSpatialTree } from './query-inspect.js';
import { applyWhereFilter, parseWhereFilter, compareValues, normalizeBooleanValue } from './where-filter.js';

export { applyWhereFilter, parseWhereFilter, compareValues, normalizeBooleanValue };

/**
 * B9/F6: Auto-prefix Ifc for --type if user omits it.
 * Returns the corrected type string, or the original if already prefixed.
 */
export function normalizeTypeName(typeStr: string): string {
  return typeStr.split(',').map(t => {
    const trimmed = t.trim();
    if (trimmed.startsWith('Ifc') || trimmed.startsWith('IFC') || trimmed.startsWith('ifc')) {
      return trimmed;
    }
    // Auto-prefix with Ifc
    const prefixed = 'Ifc' + trimmed;
    process.stderr.write(`Note: Auto-corrected type "${trimmed}" → "${prefixed}"\n`);
    return prefixed;
  }).join(',');
}

export async function queryCommand(args: string[]): Promise<void> {
  const filePath = positionals(args, QUERY_VALUE_FLAGS)[0] || fatal('Usage: ifc-lite query <file.ifc> --type IfcWall [--props] [--limit N]');

  let type = getFlag(args, '--type');
  const limit = getFlag(args, '--limit');
  // Both validated once, up front, and reused by every branch below (plain,
  // --where, --storey, --group-by). Each branch used to parse for itself,
  // and `parseInt` is truthy for any non-empty garbage: a typo'd --limit was
  // either ignored (`> 0`-shaped guards downstream) or silently emptied the
  // result (`slice(0, NaN)`), while --offset reached three different wrong
  // answers -- `slice(NaN)` inert, `slice(-2)` returning the LAST two entries
  // instead of skipping two, and NaN reaching the backend guard as an
  // uncaught TypeError. Every one of them exited 0 with a wrong answer.
  const rowLimit = validateLimit(limit);
  const offset = validateLimit(getFlag(args, '--offset'), '--offset');
  const propFilter = getFlag(args, '--where');
  // #4094: an IfcOpenShell-style selector, e.g. "IfcWall, Pset_WallCommon.
  // FireRating=2HR". Its classes union with the same `types` list --type
  // populates; its property comparisons AND with the query, as does --where's
  // manual application to `q.toArray()` below.
  const select = getFlag(args, '--select');
  const jsonOutput = hasFlag(args, '--json');
  const countOnly = hasFlag(args, '--count');
  const spatial = hasFlag(args, '--spatial');
  const sumQuantity = getFlag(args, '--sum');
  const avgQuantity = getFlag(args, '--avg');
  const minQuantity = getFlag(args, '--min');
  const maxQuantity = getFlag(args, '--max');
  const sortBy = getFlag(args, '--sort');
  const descSort = hasFlag(args, '--desc');
  const storeyFilter = getFlag(args, '--storey');
  const quantityNames = hasFlag(args, '--quantity-names');
  const propertyNames = hasFlag(args, '--property-names');
  const uniqueProp = getFlag(args, '--unique');
  const groupBy = getFlag(args, '--group-by');
  const spatialSummary = hasFlag(args, '--summary');

  // B9/F6: Auto-prefix Ifc for --type
  if (type) {
    type = normalizeTypeName(type);
  }

  const { bim } = await createReadOnlyInheritedContext(filePath);

  // --quantity-names: list available quantities per entity type
  if (quantityNames) {
    outputQuantityNames(bim, type, jsonOutput);
    return;
  }

  // --property-names: list available properties per entity type
  if (propertyNames) {
    outputPropertyNames(bim, type, jsonOutput);
    return;
  }

  // B6/F8: --unique: distinct values for a property path, material, or storey
  if (uniqueProp) {
    outputUniqueValues(bim, type, uniqueProp, jsonOutput);
    return;
  }

  // Spatial tree mode
  if (spatial) {
    outputSpatialTree(bim, storeyFilter, spatialSummary, jsonOutput);
    return;
  }

  // Build query
  let q = bim.query();
  if (type) {
    const types = type.split(',');
    q = q.byType(...types);
  }
  if (select) {
    try {
      q = q.select(select);
    } catch (err) {
      if (err instanceof SelectorUnsupportedError || err instanceof Error) {
        fatal(err.message);
      }
      throw err;
    }
  }

  // --storey filter: restrict to entities in a specific storey (or storeys
  // sharing a Name — see resolveStoreyIds).
  if (storeyFilter) {
    const storeyIds = resolveStoreyIds(bim, storeyFilter);
    // Post-filter: only keep entities that are in this storey
    const baseEntities = q.toArray();
    let storeyEntities = baseEntities.filter(e => storeyIds.has(e.ref.expressId));

    // B3: Apply --where filter to storey-filtered entities (with quantity support)
    if (propFilter) {
      const parsed = parseWhereFilter(propFilter);
      storeyEntities = applyWhereFilter(storeyEntities, parsed, bim);
    }

    const sAggQty = sumQuantity ?? avgQuantity ?? minQuantity ?? maxQuantity;
    const sAggMode: 'sum' | 'avg' | 'min' | 'max' | undefined = sumQuantity ? 'sum' : avgQuantity ? 'avg' : minQuantity ? 'min' : maxQuantity ? 'max' : undefined;
    if (groupBy && sAggQty) {
      outputGroupBy(storeyEntities, groupBy, sAggQty, bim, jsonOutput, rowLimit, sAggMode);
      return;
    }
    if (sumQuantity) {
      outputSum(storeyEntities, sumQuantity, bim, jsonOutput);
      return;
    }
    if (avgQuantity) {
      outputAggregation(storeyEntities, avgQuantity, 'avg', bim, jsonOutput);
      return;
    }
    if (minQuantity) {
      outputAggregation(storeyEntities, minQuantity, 'min', bim, jsonOutput);
      return;
    }
    if (maxQuantity) {
      outputAggregation(storeyEntities, maxQuantity, 'max', bim, jsonOutput);
      return;
    }
    if (groupBy) {
      outputGroupBy(storeyEntities, groupBy, undefined, bim, jsonOutput, rowLimit);
      return;
    }
    // Same slice the --where branch applies; without it both flags were inert here.
    if (offset) storeyEntities = storeyEntities.slice(offset);
    if (rowLimit !== undefined) storeyEntities = storeyEntities.slice(0, rowLimit);
    if (countOnly) {
      outputCount(storeyEntities.length, jsonOutput);
      return;
    }
    if (sortBy) {
      storeyEntities = sortEntities(storeyEntities, sortBy, descSort, bim);
    }
    outputEntities(storeyEntities, args, bim, jsonOutput);
    return;
  }

  // --where filter: search both property sets and quantity sets (B3)
  if (propFilter) {
    const parsed = parseWhereFilter(propFilter);
    // We need to do manual filtering to support quantity sets
    let entities = q.toArray();
    entities = applyWhereFilter(entities, parsed, bim);

    const whereAggQty = sumQuantity ?? avgQuantity ?? minQuantity ?? maxQuantity;
    const whereAggMode: 'sum' | 'avg' | 'min' | 'max' | undefined = sumQuantity ? 'sum' : avgQuantity ? 'avg' : minQuantity ? 'min' : maxQuantity ? 'max' : undefined;
    // When grouping, don't slice entities — pass limit as groupLimit instead
    if (groupBy && whereAggQty) {
      outputGroupBy(entities, groupBy, whereAggQty, bim, jsonOutput, rowLimit, whereAggMode);
      return;
    }
    if (groupBy) {
      outputGroupBy(entities, groupBy, undefined, bim, jsonOutput, rowLimit);
      return;
    }
    // Aggregations operate on the full filtered set (no offset/limit)
    if (sumQuantity) {
      outputSum(entities, sumQuantity, bim, jsonOutput);
      return;
    }
    if (avgQuantity) {
      outputAggregation(entities, avgQuantity, 'avg', bim, jsonOutput);
      return;
    }
    if (minQuantity) {
      outputAggregation(entities, minQuantity, 'min', bim, jsonOutput);
      return;
    }
    if (maxQuantity) {
      outputAggregation(entities, maxQuantity, 'max', bim, jsonOutput);
      return;
    }
    // Non-aggregation, non-group paths only. `rowLimit` is validated up
    // front -- slice(0, NaN) used to silently empty the result.
    if (offset) entities = entities.slice(offset);
    if (rowLimit !== undefined) entities = entities.slice(0, rowLimit);
    if (countOnly) {
      outputCount(entities.length, jsonOutput);
      return;
    }
    if (sortBy) {
      entities = sortEntities(entities, sortBy, descSort, bim);
    }
    outputEntities(entities, args, bim, jsonOutput);
    return;
  }

  // Detect aggregation quantity and mode up front: --sum/--avg/--min/--max
  // must run over the FULL filtered set, matching the --where and --storey
  // paths' explicit "no offset/limit" rule for aggregations -- a partial sum
  // over a --limit-sliced set is a silently wrong total, not a preview.
  const aggQuantity = sumQuantity ?? avgQuantity ?? minQuantity ?? maxQuantity;
  const aggMode: 'sum' | 'avg' | 'min' | 'max' | undefined = sumQuantity ? 'sum' : avgQuantity ? 'avg' : minQuantity ? 'min' : maxQuantity ? 'max' : undefined;

  // Validated, not parseInt'd -- the backend descriptor only honours the
  // limit under a `> 0` check, so a NaN --limit returned every match.
  // Both flags need both guards: !groupBy because the --where/--storey
  // siblings never slice before grouping, and !aggQuantity (#3510) because
  // an aggregation must run over the whole filtered set.
  if (rowLimit !== undefined && !groupBy && !aggQuantity) q = q.limit(rowLimit);
  if (offset && !groupBy && !aggQuantity) q = q.offset(offset);

  // B11: Validate --group-by key
  if (groupBy) {
    if (!VALID_GROUP_BY_KEYS.includes(groupBy) && !groupBy.includes('.')) {
      fatal(`Unknown grouping "${groupBy}". Valid options: ${VALID_GROUP_BY_KEYS.join(', ')}, or PsetName.PropName`);
    }
  }

  // --group-by + aggregation combo: aggregate per group
  if (groupBy && aggQuantity) {
    const entities = q.toArray();
    // B12: pass limit to outputGroupBy to limit groups, not entities
    outputGroupBy(entities, groupBy, aggQuantity, bim, jsonOutput, rowLimit, aggMode);
    return;
  }

  // --sum mode: aggregate a quantity across matched entities
  if (sumQuantity) {
    const entities = q.toArray();
    outputSum(entities, sumQuantity, bim, jsonOutput);
    return;
  }

  // B7/F2: --avg mode
  if (avgQuantity) {
    const entities = q.toArray();
    outputAggregation(entities, avgQuantity, 'avg', bim, jsonOutput);
    return;
  }

  // B7/F2: --min mode
  if (minQuantity) {
    const entities = q.toArray();
    outputAggregation(entities, minQuantity, 'min', bim, jsonOutput);
    return;
  }

  // B7/F2: --max mode
  if (maxQuantity) {
    const entities = q.toArray();
    outputAggregation(entities, maxQuantity, 'max', bim, jsonOutput);
    return;
  }

  // --group-by mode: pivot table grouped by a property or 'type'/'material'
  if (groupBy) {
    const entities = q.toArray();
    // B12: pass limit to outputGroupBy to limit groups, not entities
    outputGroupBy(entities, groupBy, undefined, bim, jsonOutput, rowLimit);
    return;
  }

  if (countOnly) {
    const count = q.count();
    outputCount(count, jsonOutput);
    return;
  }

  let entities = q.toArray();

  // F7: --sort by quantity
  if (sortBy) {
    entities = sortEntities(entities, sortBy, descSort, bim);
  }

  outputEntities(entities, args, bim, jsonOutput);
}
