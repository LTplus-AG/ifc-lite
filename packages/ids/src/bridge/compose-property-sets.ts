/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PropertySetInfo } from '../types.js';

export type PredefinedKind = 'lining' | 'panel';

/**
 * One predefined property-set entity (`IfcDoorLiningProperties`,
 * `IfcDoorPanelProperties`, ...) kept distinct from ordinary property and
 * quantity sets until final view projection, so multiple same-named ordinary
 * sets never collapse onto one predefined record and ordinary/quantity values
 * always keep precedence over predefined attributes.
 */
export interface PredefinedRecord {
  name: string;
  identity: string;
  kind?: PredefinedKind;
  properties: PropertySetInfo['properties'];
}

export interface PropertySetSources {
  ordinary: PropertySetInfo[];
  predefined: PredefinedRecord[];
}

const ordinaryViewGroup = new WeakMap<PropertySetInfo, symbol>();

export function ordinaryViewGroupOf(pset: PropertySetInfo): symbol | undefined {
  return ordinaryViewGroup.get(pset);
}

function appendMissingProperties(
  target: PropertySetInfo['properties'],
  source: readonly PropertySetInfo['properties'][number][]
): void {
  for (const prop of source) {
    if (!target.some((p) => p.name === prop.name)) {
      target.push(prop);
    }
  }
}

function collectNamesBySet(
  ...lists: ReadonlyArray<ReadonlyArray<{ name: string; properties: readonly { name: string }[] }>>
): Map<string, Set<string>> {
  const byName = new Map<string, Set<string>>();
  for (const list of lists) {
    for (const set of list) {
      if (!set.name || set.properties.length === 0) continue;
      let names = byName.get(set.name);
      if (!names) {
        names = new Set<string>();
        byName.set(set.name, names);
      }
      for (const prop of set.properties) names.add(prop.name);
    }
  }
  return byName;
}

function appendGroupInherited(
  targets: ReadonlyArray<{ ownProps: PropertySetInfo['properties']; inheritedProps: PropertySetInfo['properties'] }>,
  source: readonly PropertySetInfo['properties'][number][],
  extraShadowed?: ReadonlySet<string>
): void {
  const shadowed = new Set<string>(extraShadowed);
  for (const t of targets) {
    for (const p of t.ownProps) shadowed.add(p.name);
    for (const p of t.inheritedProps) shadowed.add(p.name);
  }
  const additions: PropertySetInfo['properties'] = [];
  for (const p of source) {
    if (!shadowed.has(p.name)) {
      shadowed.add(p.name);
      additions.push(p);
    }
  }
  if (additions.length > 0) {
    for (const t of targets) t.inheritedProps.push(...additions);
  }
}

interface ComposedOrdinary {
  name: string;
  ownProps: PropertySetInfo['properties'];
  inheritedProps: PropertySetInfo['properties'];
}

interface ComposedPredefined {
  name: string;
  identity: string;
  kind?: PredefinedKind;
  ownProps: PropertySetInfo['properties'];
  inheritedProps: PropertySetInfo['properties'];
}

/**
 * Compose occurrence and type property sources into final `PropertySetInfo[]`
 * views:
 *  - independent same-named ordinary sets stay separate; a property on any
 *    same-named occurrence set (ordinary or predefined) shadows inherited type
 *    defaults across the whole group (#16136);
 *  - distinct predefined records sharing an ordinary set's name fan out into
 *    separate views, each carrying that ordinary set's properties;
 *  - same-identity predefined records deduplicate across occurrence and type;
 *  - precedence per property is: occurrence ordinary/quantity > occurrence
 *    predefined > type ordinary/quantity > type predefined.
 */
export function combineOwnAndInheritedSources(
  own: PropertySetSources,
  inherited: PropertySetSources
): PropertySetInfo[] {
  const ownOrdNamesByName = collectNamesBySet(own.ordinary);
  const ownNamesByName = collectNamesBySet(own.ordinary, own.predefined);

  const composedOrdinary: ComposedOrdinary[] = own.ordinary.map((o) => ({
    name: o.name,
    ownProps: [...o.properties],
    inheritedProps: [],
  }));
  const ownIndicesByName = new Map<string, number[]>();
  for (let i = 0; i < composedOrdinary.length; i++) {
    const name = composedOrdinary[i].name;
    if (!name) continue;
    const bucket = ownIndicesByName.get(name);
    if (bucket) bucket.push(i);
    else ownIndicesByName.set(name, [i]);
  }
  for (const inh of inherited.ordinary) {
    const indices = inh.name ? ownIndicesByName.get(inh.name) : undefined;
    const ownNames = inh.name ? ownNamesByName.get(inh.name) : undefined;
    if (!indices) {
      const inheritedProps = ownNames
        ? inh.properties.filter((p) => !ownNames.has(p.name))
        : [...inh.properties];
      if (ownNames && inheritedProps.length === 0) continue;
      composedOrdinary.push({ name: inh.name, ownProps: [], inheritedProps });
      continue;
    }
    appendGroupInherited(indices.map((index) => composedOrdinary[index]), inh.properties, ownNames);
  }

  const composedPredefined: ComposedPredefined[] = own.predefined
    .filter((p) => p.properties.length > 0)
    .map((p) => ({
      name: p.name,
      identity: p.identity,
      kind: p.kind,
      ownProps: [...p.properties],
      inheritedProps: [],
    }));
  const inheritedLiningCountByName = new Map<string, number>();
  for (const inh of inherited.predefined) {
    if (inh.properties.length > 0 && inh.name && inh.kind === 'lining') {
      inheritedLiningCountByName.set(inh.name, (inheritedLiningCountByName.get(inh.name) ?? 0) + 1);
    }
  }
  for (const inh of inherited.predefined) {
    if (!inh.properties.length) continue;
    const ownNames = inh.name ? ownNamesByName.get(inh.name) : undefined;
    if (inh.identity) {
      const same = composedPredefined.filter((r) => r.identity === inh.identity);
      if (same.length > 0) {
        for (const target of same) if (inh.kind && !target.kind) target.kind = inh.kind;
        appendGroupInherited(same, inh.properties, ownNames);
        continue;
      }
    }
    // Single-slot lining records (IfcDoorLiningProperties / IfcWindowLiningProperties)
    // merge per property by name; distinct panel records stay separate.
    if (inh.name && inh.kind === 'lining' && inheritedLiningCountByName.get(inh.name) === 1) {
      const ownTargets = composedPredefined.filter(
        (target) => target.name === inh.name && target.ownProps.length > 0 && target.kind === 'lining'
      );
      if (ownTargets.length > 0) {
        appendGroupInherited(ownTargets, inh.properties, ownNames);
        continue;
      }
    }
    // Distinct inherited panels stay independent from sibling occurrence panels,
    // while still respecting ordinary occurrence overrides across same-named sets.
    const shadow = inh.name ? (inh.kind === 'panel' ? ownOrdNamesByName.get(inh.name) : ownNames) : undefined;
    const inheritedProps = shadow
      ? inh.properties.filter((p) => !shadow.has(p.name))
      : [...inh.properties];
    if (shadow && inheritedProps.length === 0) continue;
    composedPredefined.push({
      name: inh.name,
      identity: inh.identity,
      kind: inh.kind,
      ownProps: [],
      inheritedProps,
    });
  }

  const predefinedByName = new Map<string, ComposedPredefined[]>();
  for (const pre of composedPredefined) {
    if (!pre.name) continue;
    const bucket = predefinedByName.get(pre.name);
    if (bucket) bucket.push(pre);
    else predefinedByName.set(pre.name, [pre]);
  }

  const out: PropertySetInfo[] = [];
  const matchedPredefinedNames = new Set<string>();
  for (const ord of composedOrdinary) {
    const preList = ord.name ? predefinedByName.get(ord.name) : undefined;
    if (!preList) {
      const properties = [...ord.ownProps];
      appendMissingProperties(properties, ord.inheritedProps);
      out.push({ name: ord.name, properties });
      continue;
    }
    matchedPredefinedNames.add(ord.name);
    const group = preList.length > 1 ? Symbol(ord.name) : undefined;
    for (const pre of preList) {
      const properties = [...ord.ownProps];
      appendMissingProperties(properties, pre.ownProps);
      appendMissingProperties(properties, ord.inheritedProps);
      appendMissingProperties(properties, pre.inheritedProps);
      const entry: PropertySetInfo = { name: ord.name, properties };
      if (group) ordinaryViewGroup.set(entry, group);
      out.push(entry);
    }
  }

  for (const pre of composedPredefined) {
    if (pre.name && matchedPredefinedNames.has(pre.name)) continue;
    const properties = [...pre.ownProps];
    appendMissingProperties(properties, pre.inheritedProps);
    out.push({ name: pre.name, properties });
  }
  return out;
}

export function projectSingleOwnerSources(sources: PropertySetSources): PropertySetInfo[] {
  return combineOwnAndInheritedSources(sources, { ordinary: [], predefined: [] });
}
