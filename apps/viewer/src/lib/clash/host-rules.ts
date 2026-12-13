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
import type { ClashRunPreset } from './host-run-publish';

export interface HostClashSide {
  /** Federation slot ids (`open.federation.slots[].slot`), sorted and unique. None: the side matches nothing. */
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

/** A run of host rules that cannot report a result: its message says why, for the clash panel. */
export class HostClashRuleRefusal extends Error {
  /** A model with no loaded geometry is something the viewer cannot run now, not a bad rule (clash-error-kind.ts). */
  readonly kind = 'unavailable' as const;
}

/**
 * The engine rules for `rules` over the gathered `elements`. Each side becomes an
 * explicit member list (its slots and its selector), so a rule never reaches a
 * model it does not name. Elements are grouped by model once, and sides that
 * name the same slots and selector share one list.
 *
 * Throws HostClashRuleRefusal, naming them, when a rule names slots that contributed no
 * elements (a typo, a model that failed to load or has no geometry): their side would be
 * empty and the rule would read as a clean pass. A side without slots stays empty on purpose.
 */
export function hostClashRulesToEngine(
  rules: readonly HostClashRule[],
  elements: readonly Pick<ClashElement, 'model' | 'tag' | 'ref'>[],
): ClashRule[] {
  const byModel = new Map<string, Pick<ClashElement, 'model' | 'tag' | 'ref'>[]>();
  for (const element of elements) {
    const list = byModel.get(element.model);
    if (list) list.push(element);
    else byModel.set(element.model, [element]);
  }
  const sides = new Map<string, string[]>();
  const unloaded = new Set<string>();
  const membersOf = (side: HostClashSide): string[] => {
    const key = JSON.stringify([side.slots, side.selector]);
    let members = sides.get(key);
    if (!members) {
      const matches = new Map<string, boolean>();
      members = [];
      for (const slot of side.slots) {
        if (!byModel.has(slot)) unloaded.add(slot);
        for (const e of byModel.get(slot) ?? []) {
          let match = matches.get(e.tag);
          if (match === undefined) matches.set(e.tag, (match = matchesSelector(e.tag, side.selector)));
          if (match) members.push(clashMemberKey(e.model, e.ref));
        }
      }
      sides.set(key, members);
    }
    return members;
  };
  const engineRules = rules.map((rule): ClashRule => ({
    id: rule.id,
    name: rule.name,
    a: rule.a.selector,
    membersA: membersOf(rule.a),
    ...(rule.b ? { b: rule.b.selector, membersB: membersOf(rule.b) } : {}),
    mode: rule.mode,
    tolerance: rule.tolerance,
    ...(rule.clearance !== null ? { clearance: rule.clearance } : {}),
    severity: rule.severity,
    ...(rule.reportTouch ? { reportTouch: true } : {}),
  }));
  if (unloaded.size > 0) {
    throw new HostClashRuleRefusal(
      `Selected project rules name models with no loaded geometry: ${[...unloaded].sort().join(', ')}. Wait for them to load, or deselect the rules that name them.`,
    );
  }
  return engineRules;
}

/**
 * The membership each host rule's run document records (`ClashRunHostContext.presets`):
 * its slots and selectors, which are what its member lists were built from.
 */
export function hostRuleMemberships(rules: readonly HostClashRule[]): ClashRunPreset[] {
  return rules.map((rule) => ({
    id: rule.id,
    hostSlotsA: [...rule.a.slots],
    hostSelectorA: rule.a.selector,
    hostSlotsB: rule.b ? [...rule.b.slots] : null,
    hostSelectorB: rule.b?.selector ?? null,
  }));
}
