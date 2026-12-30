/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which rows of a model are its elements, and what an IFCX export leaves out of them (#14869). An element is written
 * wherever it hangs, or reported here with a reason: elements of the source = written + reported.
 */

import { getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { EffectiveEntityIndex } from './effective-index.js';
import type { Ifc5EntityRow } from './ifc5-effective-rows.js';

/** An element of the model an IFC5 export names in its result. */
export interface Ifc5ElementRef {
  entityId: number;
  /** IFC class as the model states it, such as `IFCOPENINGELEMENT` or `IfcWall`. */
  type: string;
  /** Empty when the element has no name. */
  name: string;
}

/** An element that is not in the exported file. */
export interface Ifc5LeftOutElement extends Ifc5ElementRef {
  /**
   * `opening`: the shape of its wall or slab already has the hole, and a solid opening would close it.
   * `changed-type`: a type object the session edited or created; the file holds occurrences only.
   * `type`: any other type object named in `isolatedEntityIds`.
   * `host-excluded`: a selected opening, projection or surface feature left out because its host is not in the export (#15096).
   */
  reason: 'opening' | 'changed-type' | 'type' | 'host-excluded';
}

type ElementKind = 'element' | 'opening' | 'type' | 'unknown' | 'other';

/** Shared by the element filter and the georeferencing review of individual STEP records. */
export function ifc5ClassKind(type: string, schemaVersion: IfcDataStore['schemaVersion']): ElementKind {
  const chain = getInheritanceChainAcrossSchemas(type);
  const is = (name: string): boolean => chain.includes(name);
  // Every classed node of an IFCX file is an object, also with a class no schema has.
  return is('IfcFeatureElementSubtraction') ? 'opening'
    : is('IfcProduct') || is('IfcGroup') || is('IfcProject') || (chain.length === 0 && schemaVersion === 'IFC5') ? 'element'
      : is('IfcTypeObject') ? 'type' : chain.length === 0 ? 'unknown' : 'other';
}

/** Tells what each row is: a product, group or project (`element`), an opening, a type, a class in no schema (`unknown`), or none of these. */
export function ifc5ElementKinds(
  dataStore: IfcDataStore, effective: EffectiveEntityIndex, view: MutablePropertyView | null,
): (row: Ifc5EntityRow) => ElementKind {
  const byClass = new Map<string, ElementKind>();
  const ofClass = (type: string): ElementKind => {
    const known = byClass.get(type);
    if (known) return known;
    const kind = ifc5ClassKind(type, dataStore.schemaVersion);
    byClass.set(type, kind);
    return kind;
  };
  return (row) => {
    // The file calls the type of its windows IfcWindow. A class the session gave it counts as it is.
    if (dataStore.derivedEntities?.retyped.has(row.expressId) && !view?.getEntityTypeMutation?.(row.expressId)) return 'type';
    return ofClass(row.type === 'IFCUNCLASSIFIED' ? effective.typeOf(row.expressId) ?? row.type : row.type);
  };
}

/** The rows a file with elements only holds. What a row is decides, not where it hangs; a class in no schema counts when it is in the tree. */
export function ifc5ElementIds(rows: readonly Ifc5EntityRow[], kindOf: (row: Ifc5EntityRow) => ElementKind, treeIds: ReadonlySet<number>): Set<number> {
  const ids = new Set<number>();
  for (const row of rows) {
    const kind = kindOf(row);
    if (kind === 'element' || (kind === 'unknown' && treeIds.has(row.expressId))) ids.add(row.expressId);
  }
  return ids;
}

/** Of the elements `written` without parametric data (`ifcxparam::*`), those that have some in the IFCX source (#14872). */
export function parametricDataLeftOut(dataStore: IfcDataStore, written: readonly Ifc5EntityRow[]): Ifc5ElementRef[] {
  const parametric = dataStore.derivedEntities?.parametric;
  if (!parametric?.size) return [];
  return written
    .filter((row) => parametric.has(row.expressId) && !/^ifcproject$/i.test(row.type))
    .map(({ expressId, type, name }) => ({ entityId: expressId, type, name }));
}
