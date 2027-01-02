/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `query --storey` resolution — extracted from `query.ts` (module-size
 * ratchet) but otherwise unchanged behavior.
 *
 * IfcBuildingStorey.Name is not unique: two storeys legally share a Name as
 * siblings under different buildings, or a malformed/federated file can
 * duplicate a level name outright. Matching by GlobalId/expressId is
 * unambiguous; matching by Name is not, so every storey with that Name is
 * included rather than picking an arbitrary first match and silently
 * dropping the rest (a same-named-storey element would otherwise vanish
 * from the result depending on array order).
 */

import type { BimContext, EntityData } from '@ifc-lite/sdk';
import { fatal, firstNonBlank } from '../output.js';
import type { CliEntityLike, CliGroupBim } from './cli-bim-types.js';

/**
 * Resolve `--storey <filter>` to the set of expressIds of every entity
 * directly contained in the matching storey/storeys.
 *
 * Resolution order:
 *  1. An exact expressId match (unambiguous — expressIds are unique) wins
 *     outright and resolves to that single storey.
 *  2. Otherwise, every storey with an exact Name match. A shared Name is the
 *     ambiguity this union exists for: the storeys are indistinguishable by
 *     the very key the user supplied, so all of them are meant.
 *  3. Otherwise, the storeys whose Name contains the filter
 *     (case-insensitive) — but only when those matches all share ONE Name.
 *     A substring spanning differently named storeys ("Level" against
 *     "Level 1" and "Level 2") is a different situation: the names DO
 *     distinguish the storeys, the user just did not pick one. Unioning would
 *     silently merge storeys never asked for, and first-match would pick one
 *     by array order; both are wrong answers with exit 0, so this errors and
 *     lists the candidate names instead.
 *
 * Exits via `fatal()` (never returns) if no storey matches at all, or if the
 * substring tier matches storeys with different Names.
 */
export function resolveStoreyIds(bim: Pick<BimContext, 'storeys' | 'contains'>, storeyFilter: string): Set<number> {
  const storeyIds = new Set<number>();
  for (const storey of resolveStoreys(bim, storeyFilter)) {
    for (const e of bim.contains(storey.ref)) storeyIds.add(e.ref.expressId);
  }
  return storeyIds;
}

/**
 * The storeys `--storey <filter>` names, by the resolution order above. Shared
 * by every path that takes `--storey` (`query` entity listing and `--spatial`)
 * so none of them can answer for a name that matches nothing.
 */
export function resolveStoreys(bim: Pick<BimContext, 'storeys'>, storeyFilter: string): EntityData[] {
  const storeys = bim.storeys();
  const byExpressId = storeys.find((s) => String(s.ref.expressId) === storeyFilter);
  let matchedStoreys: EntityData[];
  if (byExpressId) {
    matchedStoreys = [byExpressId];
  } else {
    const exactNameMatches = storeys.filter((s) => s.name === storeyFilter);
    if (exactNameMatches.length > 0) {
      matchedStoreys = exactNameMatches;
    } else {
      matchedStoreys = storeys.filter((s) => s.name.toLowerCase().includes(storeyFilter.toLowerCase()));
      const distinctNames = [...new Set(matchedStoreys.map((s) => s.name))];
      if (distinctNames.length > 1) {
        fatal(
          `Storey "${storeyFilter}" is ambiguous: it matches ${distinctNames.length} differently named storeys ` +
            `(${distinctNames.join(', ')}). Use the exact storey name or an expressId.`,
        );
      }
    }
  }
  if (matchedStoreys.length === 0) {
    const names = storeys.map((s) => s.name).filter(Boolean).join(', ');
    fatal(`Storey "${storeyFilter}" not found. Available: ${names || '(none)'}`);
  }
  return matchedStoreys;
}

/**
 * One distinct `--spatial` tree key per spatial container (storey or building),
 * in order. Storeys and buildings can legally share a Name, and keying by Name
 * alone would let a later entry overwrite an earlier one's elements. Every key
 * that more than one distinct entity would get is suffixed with that entity's
 * expressId, and this repeats until all keys are unique, so a generated or
 * fallback key that equals another entity's literal Name (`Level 1 #5` or
 * `Building #10`) is resolved too. Only different entities count as colliding,
 * and each round lengthens their keys with an id that differs per entity, so
 * it terminates.
 */
export function storeyTreeKeys(
  entities: readonly { ref: { expressId: number }; name?: string }[],
  fallbackPrefix = 'Storey',
  reservedLabels?: ReadonlySet<string>,
): string[] {
  const keys = entities.map((e) => (e.name && e.name.trim() !== '' ? e.name : `${fallbackPrefix} #${e.ref.expressId}`));
  for (;;) {
    // Distinct entities per key: the same entity listed twice shares a key harmlessly.
    const owners = new Map<string, Set<number>>();
    for (const [i, k] of keys.entries()) {
      const ids = owners.get(k) ?? new Set<number>();
      ids.add(entities[i].ref.expressId);
      owners.set(k, ids);
    }
    let changed = false;
    for (const [i, k] of keys.entries()) {
      if ((owners.get(k)?.size ?? 0) > 1 || reservedLabels?.has(k)) {
        keys[i] = `${k} #${entities[i].ref.expressId}`;
        changed = true;
      }
    }
    if (!changed) return keys;
  }
}

/**
 * Group entities by storey expressId (when available) so distinct storeys that
 * share a Name never merge, then assign display labels with `storeyTreeKeys`.
 * Unique storey names produce the exact same keys and order as before; duplicate,
 * unnamed, or reserved-label-colliding storeys are disambiguated with `#id`.
 */
export function groupEntitiesByStorey(
  entities: readonly CliEntityLike[],
  bim: Pick<CliGroupBim, 'storey'>,
  maxGroups: number,
): Map<string, CliEntityLike[]> {
  const buckets = new Map<number | string, CliEntityLike[]>();
  const storeys = new Map<number, { ref: { expressId: number }; name?: string }>();
  const reservedLabels = new Set<string>();

  for (const e of entities) {
    const storey = bim.storey(e.ref);
    const expressId = storey?.ref?.expressId;
    let bucketKey: number | string;
    if (expressId !== undefined) {
      bucketKey = expressId;
      if (!storeys.has(expressId)) storeys.set(expressId, { ref: { expressId }, name: storey?.name });
    } else {
      bucketKey = firstNonBlank(storey?.name) ?? '(no storey)';
      if (bucketKey === '(no storey)') reservedLabels.add(bucketKey);
    }
    const existing = buckets.get(bucketKey);
    if (existing) {
      existing.push(e);
    } else if (buckets.size < maxGroups) {
      buckets.set(bucketKey, [e]);
      if (typeof bucketKey === 'string') reservedLabels.add(bucketKey);
    }
  }

  const labelById = new Map<number, string>();
  if (storeys.size > 0) {
    const storeyList = [...storeys.values()];
    const labels = storeyTreeKeys(storeyList, 'Storey', reservedLabels);
    for (let i = 0; i < storeyList.length; i++) {
      labelById.set(storeyList[i].ref.expressId, labels[i]);
    }
  }

  const groups = new Map<string, CliEntityLike[]>();
  for (const [key, list] of buckets) {
    groups.set(typeof key === 'number' ? labelById.get(key)! : key, list);
  }
  return groups;
}
