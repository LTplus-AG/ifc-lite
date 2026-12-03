/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Clash rules a host hands the viewer in its configuration (`clash`), e.g. the
 * clash matrix of a coordination round. They run as given: each side is a set
 * of federation slots (the loaded model ids) and an IFC type selector, with the
 * rule's own tolerance and severity. They live for the page only; the user's
 * own presets are not touched.
 */

import { clashMemberKey, matchesSelector, type ClashElement, type ClashMode, type ClashRule, type ClashSeverity } from '@ifc-lite/clash';

export interface HostClashSide {
  /** Federation slot ids (`open.federation.slots[].slot`). None: the side matches nothing. */
  slots: string[];
  /** IFC type selector (`*`, `IfcWall|IfcSlab`, `IfcPipe*`, `!IfcSpace`). */
  selector: string;
}

export interface HostClashRule {
  id: string;
  name: string;
  a: HostClashSide;
  /** Null: side A against itself. */
  b: HostClashSide | null;
  mode: ClashMode;
  /** Touching band, metres. */
  tolerance: number;
  /** Required gap in clearance mode, metres. */
  clearance: number | null;
  reportTouch: boolean;
  severity: ClashSeverity;
  /** Whether the rule starts selected. */
  enabled: boolean;
}

export interface HostClashRules {
  /** Where the rules come from, as the clash panel names them (a matrix name). */
  name: string;
  rules: HostClashRule[];
}

const membersOf = (side: HostClashSide, elements: readonly ClashElement[]): string[] => {
  const slots = new Set(side.slots);
  return elements.filter((e) => slots.has(e.model) && matchesSelector(e.tag, side.selector)).map((e) => clashMemberKey(e.model, e.ref));
};

/**
 * The engine rules for `rules` over the gathered `elements`. Each side becomes an
 * explicit member list (its slots and its selector), so a rule never reaches a
 * model it does not name.
 */
export function hostClashRulesToEngine(rules: readonly HostClashRule[], elements: readonly ClashElement[]): ClashRule[] {
  return rules.map((rule) => ({
    id: rule.id,
    name: rule.name,
    a: rule.a.selector,
    membersA: membersOf(rule.a, elements),
    ...(rule.b ? { b: rule.b.selector, membersB: membersOf(rule.b, elements) } : {}),
    mode: rule.mode,
    tolerance: rule.tolerance,
    ...(rule.mode === 'clearance' && rule.clearance !== null ? { clearance: rule.clearance } : {}),
    severity: rule.severity,
    ...(rule.reportTouch ? { reportTouch: true } : {}),
  }));
}

/**
 * The membership each host rule's run document records (`ClashRunHostContext.presets`):
 * its slots and selectors, which are what its member lists were built from.
 */
export function hostRuleMemberships(rules: readonly HostClashRule[]): Array<{ id: string; hostSlotsA: string[]; hostSelectorA: string; hostSlotsB: string[] | null; hostSelectorB: string | null }> {
  return rules.map((rule) => ({
    id: rule.id,
    hostSlotsA: [...rule.a.slots].sort(),
    hostSelectorA: rule.a.selector,
    hostSlotsB: rule.b ? [...rule.b.slots].sort() : null,
    hostSelectorB: rule.b?.selector ?? null,
  }));
}
