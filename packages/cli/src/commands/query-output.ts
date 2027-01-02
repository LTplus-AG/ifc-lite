/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Output formatting functions for the query command — count, sum,
 * aggregation, group-by, table rendering, and JSON serialization.
 */

import { findPropertyInSets } from '@ifc-lite/query';
import { printJson, formatTable, hasFlag, fatal, firstNonBlank } from '../output.js';
import { getQuantityValue, aggregateFinite, matchesQuantityName } from './query-aggregation.js';
import { sanitizeQuantitySetsForJson, sanitizeTypePropertiesForJson } from './quantity-json.js';
import {
  extractFirstMaterialName,
  type CliDetailBim, type CliEntityLike, type CliGroupBim, type CliPropertyItem, type CliQuantityBim,
} from './cli-bim-types.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

/** Valid built-in grouping keys */
export const VALID_GROUP_BY_KEYS = ['type', 'storey', 'material'];

export function outputCount(count: number, jsonOutput: boolean): void {
  if (jsonOutput) {
    printJson({ count });
  } else {
    process.stdout.write(`${count}\n`);
  }
}

export function outputSum(entities: readonly CliEntityLike[], quantityName: string, bim: CliQuantityBim, jsonOutput: boolean): void {
  let total = 0;
  let matched = 0;
  // Track all quantity names seen (for disambiguation warning)
  const allQuantityNames = new Map<string, { qsetName: string; count: number }>();
  const matchedQsets = new Set<string>();

  for (const e of entities) {
    const qsets = bim.quantities(e.ref);
    let entityMatched = false;
    for (const qset of qsets) {
      for (const q of qset.quantities) {
        if (Reflect.get(q, MISSING_MEASUREMENT_SYMBOL) === true) continue;
        const key = `${qset.name}.${q.name}`;
        const existing = allQuantityNames.get(key);
        if (existing) existing.count++;
        else allQuantityNames.set(key, { qsetName: qset.name, count: 1 });
        if (matchesQuantityName(qset.name, q.name, quantityName)) {
          const n = Number(q.value);
          total += Number.isFinite(n) ? n : 0;
          entityMatched = true;
          matchedQsets.add(qset.name);
        }
      }
    }
    if (entityMatched) matched++;
  }

  // B10: Better error when quantity not found
  if (matched === 0 && entities.length > 0) {
    const availableNames = new Set<string>();
    for (const [key] of allQuantityNames) {
      availableNames.add(key.split('.').pop()!);
    }
    if (jsonOutput) {
      printJson({
        quantity: quantityName,
        total: 0,
        matchedEntities: 0,
        totalEntities: entities.length,
        error: `Quantity "${quantityName}" not found in any of the ${entities.length} entities.`,
        availableQuantities: [...availableNames],
        hint: 'Use --quantity-names --type <Type> to see all available quantities with details.',
      });
    } else {
      process.stdout.write(`0\n`);
      process.stderr.write(`Quantity "${quantityName}" not found in any of the ${entities.length} entities.\n`);
      if (availableNames.size > 0) {
        process.stderr.write(`Available quantities: ${[...availableNames].join(', ')}\n`);
      }
      process.stderr.write(`Use --quantity-names --type <Type> to see all available quantities.\n`);
    }
    return;
  }

  // Check for ambiguous area/volume quantities and warn
  const searchName = (quantityName.includes('.') ? quantityName.slice(quantityName.indexOf('.') + 1) : quantityName).toLowerCase();
  const similarNames = [...allQuantityNames.entries()]
    .filter(([key]) => {
      const qName = key.split('.').pop()!.toLowerCase();
      // Warn if there are other quantities with similar base concept (area, volume, etc.)
      if (searchName.includes('area')) return qName.includes('area') || qName.includes('surface');
      if (searchName.includes('volume')) return qName.includes('volume');
      if (searchName.includes('length')) return qName.includes('length');
      return false;
    })
    .filter(([key, info]) => !matchesQuantityName(info.qsetName, key.slice(info.qsetName.length + 1), quantityName));

  if (jsonOutput) {
    const result: Record<string, unknown> = {
      quantity: quantityName,
      total,
      matchedEntities: matched,
      totalEntities: entities.length,
      fromQuantitySets: [...matchedQsets],
    };
    if (similarNames.length > 0) {
      result.warning = 'Other similar quantities exist — verify you are using the correct one';
      result.alternatives = similarNames.map(([key, info]) => ({
        name: key,
        foundInEntities: info.count,
      }));
    }
    printJson(result);
  } else {
    process.stdout.write(`${total}\n`);
    process.stderr.write(`${quantityName}: ${total} (from ${matched} of ${entities.length} entities, qsets: ${[...matchedQsets].join(', ')})\n`);
    if (similarNames.length > 0) {
      process.stderr.write(`\nWARNING: Other similar quantities exist in these entities:\n`);
      for (const [key, info] of similarNames) {
        process.stderr.write(`  - ${key} (${info.count} entities)\n`);
      }
      process.stderr.write(`  Verify you are summing the correct quantity for your analysis.\n`);
      process.stderr.write(`  Use --quantity-names --type <Type> to see all available quantities.\n`);
    }
  }
}

/**
 * B7/F2: --avg, --min, --max aggregation functions.
 */
export function outputAggregation(entities: readonly CliEntityLike[], quantityName: string, mode: 'avg' | 'min' | 'max', bim: CliQuantityBim, jsonOutput: boolean): void {
  let total = 0;
  let matched = 0;
  let minVal = Infinity;
  let maxVal = -Infinity;
  let minEntity: CliEntityLike | null = null;
  let maxEntity: CliEntityLike | null = null;

  for (const e of entities) {
    const val = getQuantityValue(bim, e.ref, quantityName);
    if (val !== null) {
      total += val;
      matched++;
      if (val < minVal) { minVal = val; minEntity = e; }
      if (val > maxVal) { maxVal = val; maxEntity = e; }
    }
  }

  // B10: quantity not found
  if (matched === 0) {
    if (jsonOutput) {
      printJson({ quantity: quantityName, error: `Quantity "${quantityName}" not found.`, hint: 'Use --quantity-names --type <Type> to see available quantities.' });
    } else {
      process.stderr.write(`Quantity "${quantityName}" not found in any of the ${entities.length} entities.\n`);
      process.stderr.write(`Use --quantity-names --type <Type> to see all available quantities.\n`);
    }
    return;
  }

  const avg = total / matched;
  const label = mode.charAt(0).toUpperCase() + mode.slice(1);

  if (jsonOutput) {
    const result: Record<string, unknown> = { quantity: quantityName, matchedEntities: matched, totalEntities: entities.length };
    if (mode === 'avg') {
      result.average = avg;
    } else if (mode === 'min') {
      result.min = minVal;
      if (minEntity) result.entity = { Name: minEntity.name, Type: minEntity.type, GlobalId: minEntity.globalId };
    } else {
      result.max = maxVal;
      if (maxEntity) result.entity = { Name: maxEntity.name, Type: maxEntity.type, GlobalId: maxEntity.globalId };
    }
    printJson(result);
  } else {
    if (mode === 'avg') {
      process.stdout.write(`${avg}\n`);
      process.stderr.write(`${label} ${quantityName}: ${avg.toFixed(4)} (${matched} entities)\n`);
    } else if (mode === 'min') {
      process.stdout.write(`${minVal}\n`);
      process.stderr.write(`${label} ${quantityName}: ${minVal} (${minEntity?.name ?? 'unknown'})\n`);
    } else {
      process.stdout.write(`${maxVal}\n`);
      process.stderr.write(`${label} ${quantityName}: ${maxVal} (${maxEntity?.name ?? 'unknown'})\n`);
    }
  }
}

export function outputGroupBy(entities: readonly CliEntityLike[], groupByKey: string, sumQuantity: string | undefined, bim: CliGroupBim, jsonOutput: boolean, groupLimit?: number, aggMode?: 'sum' | 'avg' | 'min' | 'max'): void {
  // B11: Validate group-by key
  if (!VALID_GROUP_BY_KEYS.includes(groupByKey) && !groupByKey.includes('.')) {
    fatal(`Unknown grouping "${groupByKey}". Valid options: ${VALID_GROUP_BY_KEYS.join(', ')}, or PsetName.PropName`);
  }

  // JSON keeps the first groups seen (zero means unlimited). Keep accepting
  // later members of those groups. Text needs all groups to rank them by size.
  const maxGroups = jsonOutput && groupLimit ? groupLimit : Infinity;
  const groups = new Map<string, CliEntityLike[]>();

  for (const e of entities) {
    let groupValue: string;

    if (groupByKey === 'type') {
      groupValue = e.type ?? '(no type)';
    } else if (groupByKey === 'storey') {
      const storey = bim.storey(e.ref);
      groupValue = firstNonBlank(storey?.name) ?? '(no storey)';
    } else if (groupByKey === 'material') {
      const mat = bim.materials(e.ref);
      groupValue = firstNonBlank(extractFirstMaterialName(mat), mat?.name) ?? '(no material)';
    } else if (groupByKey.includes('.')) {
      // PsetName.PropName
      const [psetName, propName] = groupByKey.split('.', 2);
      const props = bim.properties(e.ref);
      const prop = findPropertyInSets<CliPropertyItem>(props, psetName, propName);
      groupValue = prop?.value != null ? String(prop.value) : `(no ${propName})`;
    } else {
      const raw: unknown = Reflect.get(e, groupByKey);
      groupValue = typeof raw === 'string' && raw.length > 0 ? raw : `(no ${groupByKey})`;
    }

    const existing = groups.get(groupValue);
    if (existing) {
      existing.push(e);
    } else if (groups.size < maxGroups) {
      groups.set(groupValue, [e]);
    }
  }

  // Compute per-group aggregation if a quantity is specified alongside --group-by
  const mode = aggMode ?? 'sum';
  const groupAgg = new Map<string, number>();
  // #4252: how many of the group's entities actually carried `sumQuantity`
  // (getQuantityValue returned non-null). A group where this is 0 has NO
  // data for the quantity — its aggregated value below is a fabricated 0,
  // not a real sum/avg/min/max, and must be told apart from a group whose
  // real aggregate genuinely computes to 0.
  const groupMatched = new Map<string, number>();
  if (sumQuantity) {
    for (const [key, groupEntities] of groups) {
      const vals: number[] = [];
      for (const e of groupEntities) {
        const val = getQuantityValue(bim, e.ref, sumQuantity);
        if (val !== null) vals.push(val);
      }
      // Shared finite-guarded reduction; an empty group stays 0 here, but
      // groupMatched (below) records that it is a fabricated 0.
      groupAgg.set(key, aggregateFinite(vals, mode) ?? 0);
      groupMatched.set(key, vals.length);
    }
  }

  const modeLabel = mode === 'sum' ? 'sum' : mode;

  if (jsonOutput) {
    const result: Record<string, unknown> = {};
    for (const [key, groupEntities] of groups) {
      const entry: Record<string, unknown> = { count: groupEntities.length };
      if (sumQuantity) {
        entry[sumQuantity] = groupAgg.get(key) ?? 0;
        // #4252: always present alongside sumQuantity (all four aggregation
        // modes share the same "0 matched" ambiguity, not just avg) so a
        // JSON consumer can tell a real 0 from a group with no quantity
        // data at all: matchedEntities === 0 means the number above is
        // fabricated, not measured.
        entry.matchedEntities = groupMatched.get(key) ?? 0;
      }
      if (sumQuantity && mode !== 'sum') entry.aggregation = mode;
      result[key] = entry;
    }
    printJson(result);
  } else {
    let sorted = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
    // B12: --limit limits groups, not entities
    if (groupLimit) sorted = sorted.slice(0, groupLimit);
    process.stdout.write(`\nGrouped by ${groupByKey}${sumQuantity ? ` (${modeLabel}: ${sumQuantity})` : ''}:\n\n`);
    for (const [key, groupEntities] of sorted) {
      if (sumQuantity) {
        const agg = groupAgg.get(key) ?? 0;
        const matchedCount = groupMatched.get(key) ?? 0;
        // #4252: annotate a group whose aggregate is fabricated (no entity
        // in the group carried this quantity at all) so the text rendering
        // agrees with the --json matchedEntities field, instead of printing
        // a bare 0 indistinguishable from a real zero aggregate.
        const noData = matchedCount === 0 ? '  (no data)' : '';
        process.stdout.write(`  ${key}:  ${groupEntities.length} elements,  ${sumQuantity} ${modeLabel}: ${mode === 'avg' ? agg.toFixed(4) : agg}${noData}\n`);
      } else {
        process.stdout.write(`  ${key}: ${groupEntities.length}\n`);
      }
    }
    if (sumQuantity) {
      const totalMatched = [...groupMatched.values()].reduce((a, b) => a + b, 0);
      process.stdout.write(`\n  Total: ${entities.length} entities in ${groups.size} groups\n`);
      // #4252: warn only when NO group in the result matched any quantity
      // data — the prior check compared the grand total to 0, which both
      // missed a mix of real-data and no-data groups (the ones with data
      // could sum to nonzero and mask a same-run no-data group) and
      // false-flagged a real aggregate that legitimately cancels to 0
      // (e.g. sum of [-5, 5]).
      if (totalMatched === 0 && entities.length > 0) {
        process.stderr.write(`\n  Warning: No ${sumQuantity} quantity data found for any entity. The values above are 0 because none was found, not because the property genuinely measures 0.\n`);
      }
      process.stdout.write('\n');
    } else {
      process.stdout.write(`\n  Total: ${entities.length} entities in ${groups.size} groups\n\n`);
    }
  }
}

/**
 * B6/F8: `--unique` distinct-value counts for `material`, `storey`, `type`,
 * or a `PsetName.PropName` path. Pulled out of `queryCommand` so the
 * blank/whitespace-name handling (`firstNonBlank`) is unit-testable without
 * a fixture model.
 */
export function computeUniqueValues(entities: readonly CliEntityLike[], uniqueProp: string, bim: CliGroupBim): Map<string, number> {
  const valueCounts = new Map<string, number>();

  if (uniqueProp === 'material') {
    for (const e of entities) {
      const mat = bim.materials(e.ref);
      const val = firstNonBlank(extractFirstMaterialName(mat), mat?.name) ?? '(no material)';
      valueCounts.set(val, (valueCounts.get(val) ?? 0) + 1);
    }
  } else if (uniqueProp === 'storey') {
    for (const e of entities) {
      const storey = bim.storey(e.ref);
      const val = firstNonBlank(storey?.name) ?? '(no storey)';
      valueCounts.set(val, (valueCounts.get(val) ?? 0) + 1);
    }
  } else if (uniqueProp === 'type') {
    for (const e of entities) {
      const typeKey = e.type ?? '';
      valueCounts.set(typeKey, (valueCounts.get(typeKey) ?? 0) + 1);
    }
  } else {
    const dotIdx = uniqueProp.indexOf('.');
    if (dotIdx <= 0) fatal(`Invalid --unique path: "${uniqueProp}". Expected: PsetName.PropName, or one of: material, storey, type`);
    const psetName = uniqueProp.slice(0, dotIdx);
    const propName = uniqueProp.slice(dotIdx + 1);

    for (const e of entities) {
      const psets = bim.properties(e.ref);
      const prop = findPropertyInSets<CliPropertyItem>(psets, psetName, propName);
      const val = prop?.value != null ? String(prop.value) : '(no value)';
      valueCounts.set(val, (valueCounts.get(val) ?? 0) + 1);
    }
  }

  return valueCounts;
}

export function outputEntities(entities: readonly CliEntityLike[], args: string[], bim: CliDetailBim, jsonOutput: boolean): void {
  const showProps = hasFlag(args, '--props');
  const showQuantities = hasFlag(args, '--quantities');
  const showMaterials = hasFlag(args, '--materials');
  const showClassifications = hasFlag(args, '--classifications');
  const showAttributes = hasFlag(args, '--attributes');
  const showRelationships = hasFlag(args, '--relationships');
  const showTypeProps = hasFlag(args, '--type-props');
  const showDocuments = hasFlag(args, '--documents');
  const showAll = hasFlag(args, '--all');

  const needsDetail = showProps || showQuantities || showMaterials || showClassifications
    || showAttributes || showRelationships || showTypeProps || showDocuments || showAll;

  if (jsonOutput || needsDetail) {
    const callDetail = <R>(fn: ((ref: CliEntityLike['ref']) => R) | undefined, name: string, ref: CliEntityLike['ref']): R => { if (!fn) throw new Error(`BIM context does not provide ${name}`); return fn.call(bim, ref); };
    const result = entities.map(e => {
      const entry: Record<string, unknown> = {
        type: e.type,
        name: e.name,
        globalId: e.globalId,
        description: e.description || undefined,
        objectType: e.objectType || undefined,
      };
      if (showAttributes || showAll) entry.attributes = callDetail(bim.attributes, 'attributes', e.ref);
      if (showProps || showAll) entry.properties = bim.properties(e.ref);
      if (showQuantities || showAll) entry.quantities = sanitizeQuantitySetsForJson(bim.quantities(e.ref));
      if (showMaterials || showAll) entry.materials = bim.materials(e.ref);
      if (showClassifications || showAll) entry.classifications = callDetail(bim.classifications, 'classifications', e.ref);
      if (showTypeProps || showAll) entry.typeProperties = sanitizeTypePropertiesForJson(callDetail(bim.typeProperties, 'typeProperties', e.ref));
      if (showDocuments || showAll) entry.documents = callDetail(bim.documents, 'documents', e.ref);
      if (showRelationships || showAll) entry.relationships = callDetail(bim.relationships, 'relationships', e.ref);
      return entry;
    });
    printJson(result);
    return;
  }

  // Table output
  const rows = entities.map(e => [e.type ?? '', e.name ?? '', e.globalId ?? '']);
  process.stdout.write(formatTable(['Type', 'Name', 'GlobalId'], rows) + '\n');
  process.stderr.write(`\n${entities.length} entities\n`);
}
