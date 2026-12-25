/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Read one persisted v1 or v2 lens rule without silently losing a condition
 * this build cannot express (#5896). Used by localStorage, JSON import and
 * flavor snapshots so the three entry paths cannot drift. */
import type { LensRule } from '@ifc-lite/lens';
import { isFilterGroup, type FilterGroup } from '@ifc-lite/rules';
import { legacyCriteriaToFilterGroups } from './legacy-criteria-to-filter-groups.js';

/** Written into saved lenses, so it stays English; `LensRuleEditor` translates it when it shows it (#14777). */
export const UNREADABLE_FILTER_GROUPS = 'Saved filter groups are unreadable';

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function migrateSavedLensRule(input: unknown): LensRule | null {
  if (!record(input)
    || typeof input.id !== 'string'
    || typeof input.name !== 'string'
    || typeof input.enabled !== 'boolean'
    || (input.action !== 'colorize' && input.action !== 'hide' && input.action !== 'transparent')
    || typeof input.color !== 'string') return null;

  const core: Pick<LensRule, 'id' | 'name' | 'enabled' | 'action' | 'color'> = {
    id: input.id, name: input.name, enabled: input.enabled,
    action: input.action, color: input.color,
  };
  if (Array.isArray(input.groups)) {
    const groups: FilterGroup[] = input.groups.every(isFilterGroup) ? input.groups : [];
    if (groups.length === 0 && input.groups.length > 0) {
      return { ...core, groups, unreadableLegacy: {
        criteria: input.groups, reason: UNREADABLE_FILTER_GROUPS,
      } };
    }
    const prior = input.unreadableLegacy;
    return record(prior) && typeof prior.reason === 'string' && 'criteria' in prior
      ? { ...core, groups, unreadableLegacy: { criteria: prior.criteria, reason: prior.reason } }
      : { ...core, groups };
  }

  if (!record(input.criteria) || typeof input.criteria.type !== 'string') return null;
  const converted = legacyCriteriaToFilterGroups(input.criteria);
  return converted.status === 'readable'
    ? { ...core, groups: converted.groups }
    : { ...core, groups: [], unreadableLegacy: { criteria: input.criteria, reason: converted.reason } };
}
