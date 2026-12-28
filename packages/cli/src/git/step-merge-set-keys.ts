/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Injective component keys for property/quantity sets and set-header attributes,
 * plus `IfcRelDefinesByProperties.RelatingPropertyDefinition` target parsing.
 */

import { slotRefId, slotRefList, stripSlotTrivia } from './step-graph.js';

/** Encode a property/quantity/set-attribute component key as an injective tuple (collision-free on `:`). */
export function makeSetComponentKey(
  prefix: 'pset' | 'qset' | 'pset-attr' | 'qset-attr',
  setName: string,
  memberName: string,
): string {
  return `${prefix}:${JSON.stringify([setName, memberName])}`;
}

/** Decode a structured set component key created by {@link makeSetComponentKey}. */
export function parseSetComponentKey(
  compKey: string,
): { prefix: 'pset' | 'qset' | 'pset-attr' | 'qset-attr'; setName: string; memberName: string } | null {
  const colon = compKey.indexOf(':');
  if (colon <= 0) return null;
  const prefix = compKey.slice(0, colon);
  if (prefix !== 'pset' && prefix !== 'qset' && prefix !== 'pset-attr' && prefix !== 'qset-attr') return null;
  try {
    const parsed: unknown = JSON.parse(compKey.slice(colon + 1));
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === 'string' && typeof parsed[1] === 'string') {
      return { prefix, setName: parsed[0], memberName: parsed[1] };
    }
  } catch {
    // swallow-ok: non-structured component keys return null
  }
  return null;
}

/** Format a component key for human-readable conflict output. */
export function formatComponentKeyForDisplay(compKey: string | undefined): string | undefined {
  if (!compKey) return undefined;
  const parsed = parseSetComponentKey(compKey);
  return parsed ? `${parsed.prefix}:${parsed.setName}:${parsed.memberName}` : compKey;
}

/** Extract target property-set IDs from `IfcRelDefinesByProperties.RelatingPropertyDefinition`. */
export function parsePropertyDefinitionTargets(slot: string): number[] {
  const single = slotRefId(slot);
  if (single !== null) return [single];
  const trimmed = stripSlotTrivia(slot);
  const upper = trimmed.toUpperCase();
  if (upper.startsWith('IFCPROPERTYSETDEFINITIONSET(') && trimmed.endsWith(')')) {
    const inner = trimmed.slice('IFCPROPERTYSETDEFINITIONSET('.length, -1);
    return slotRefList(inner) ?? [];
  }
  return slotRefList(trimmed) ?? [];
}
