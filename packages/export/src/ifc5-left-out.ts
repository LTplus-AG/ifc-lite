/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which rows of a model are its elements, and what an IFCX export leaves out of them (#14869). An element is written
 * wherever it hangs, or reported here with a reason: elements of the source = written + reported.
 */

import { getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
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
   * `type`: a type object named in `isolatedEntityIds`; the file holds occurrences only.
   */
  reason: 'opening' | 'type';
}

type ElementKind = 'element' | 'opening' | 'type' | 'other';

/** Tells what each row is: a product, group or project (`element`), an opening, a type, or none of these. */
export function ifc5ElementKinds(dataStore: IfcDataStore, effective: EffectiveEntityIndex): (row: Ifc5EntityRow) => ElementKind {
  const byClass = new Map<string, ElementKind>();
  const ofClass = (type: string): ElementKind => {
    const known = byClass.get(type);
    if (known) return known;
    const chain = getInheritanceChainAcrossSchemas(type);
    const is = (name: string): boolean => chain.includes(name);
    // Every classed node of an IFCX file is an object, also with a class no schema has.
    const kind: ElementKind = is('IfcFeatureElementSubtraction') ? 'opening'
      : is('IfcProduct') || is('IfcGroup') || is('IfcProject') || (chain.length === 0 && dataStore.schemaVersion === 'IFC5') ? 'element'
        : is('IfcTypeObject') ? 'type' : 'other';
    byClass.set(type, kind);
    return kind;
  };
  return (row) => {
    if (dataStore.derivedEntities?.retyped.has(row.expressId)) return 'type'; // the file calls the type of its windows IfcWindow
    return ofClass(row.type === 'IFCUNCLASSIFIED' ? effective.typeOf(row.expressId) ?? row.type : row.type);
  };
}

const PARAMETRIC = 'ifcxparam::';

/** Written elements whose parametric data (`ifcxparam::*`) in the IFCX source is not in the export (#14872). */
export function parametricDataLeftOut(dataStore: IfcDataStore, written: readonly Ifc5EntityRow[]): Ifc5ElementRef[] {
  if (dataStore.schemaVersion !== 'IFC5' || dataStore.source.byteLength === 0) return [];
  const text = dataStore.source.decodeUtf8(0, dataStore.source.byteLength);
  if (!text.includes(PARAMETRIC)) return [];
  let nodes: unknown;
  try {
    nodes = (JSON.parse(text) as { data?: unknown }).data;
  } catch {
    return []; // the source is no IFCX document, so it states no parametric data
  }
  if (!Array.isArray(nodes)) return [];
  const parametric = new Set<string>();
  for (const node of nodes as Array<{ path?: unknown; attributes?: object } | null>) {
    if (typeof node?.path === 'string' && Object.keys(node.attributes ?? {}).some((key) => key.startsWith(PARAMETRIC))) parametric.add(node.path);
  }
  return written
    .filter((row) => parametric.has(row.globalId) && !/^ifcproject$/i.test(row.type))
    .map(({ expressId, type, name }) => ({ entityId: expressId, type, name }));
}
