/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Synchronous XSD primitive-type lookup for IFC entity attributes, isolated
 * from `./index.ts` so callers that only need async schema queries or entity
 * tables do not bundle the 345 KB generated attribute table eagerly.
 */

import {
  getAttributesIfc2x3,
  getAttributesIfc4,
  getAttributesIfc4x3,
} from './generated/attributes.js';
import type { IfcAttributeInfo, IfcSchemaVersion } from './types.js';

const ATTRIBUTES_BY_VERSION: Record<
  IfcSchemaVersion,
  () => readonly IfcAttributeInfo[]
> = {
  IFC2X3: getAttributesIfc2x3,
  IFC4: getAttributesIfc4,
  IFC4X3: getAttributesIfc4x3,
  IFC4X3_ADD2: getAttributesIfc4x3,
};

/**
 * Look up the XSD primitive types accepted by an attribute slot on a
 * specific entity. Returns the union of `xs:integer`, `xs:double`,
 * `xs:string`, `xs:boolean`, `xs:date`, `xs:dateTime`, `xs:duration`
 * across every schema declaration of the (entity, attribute) pair —
 * the IDS validator treats a literal as valid if it casts under any
 * one of these types. Returns `undefined` when the attribute isn't
 * known on that entity in the requested IFC version.
 *
 * Backed by a per-version lazy index so the validator's tight loop
 * stays O(1) regardless of attribute-table size.
 */
export function getAttributeXsdTypes(
  v: IfcSchemaVersion,
  entityType: string,
  attrName: string,
): readonly string[] | undefined {
  const index = getAttributeXsdIndex(v);
  if (!index) return undefined;
  const slot = index.get(entityType.toUpperCase());
  if (!slot) return undefined;
  return slot.get(attrName.toLowerCase());
}

type AttributeXsdIndex = Map<string, Map<string, readonly string[]>>;

const attributeXsdIndexCache = new Map<IfcSchemaVersion, AttributeXsdIndex>();

function getAttributeXsdIndex(v: IfcSchemaVersion): AttributeXsdIndex | undefined {
  if (!Object.hasOwn(ATTRIBUTES_BY_VERSION, v)) return undefined;
  const cached = attributeXsdIndexCache.get(v);
  if (cached) return cached;
  const list = ATTRIBUTES_BY_VERSION[v]();

  const index: AttributeXsdIndex = new Map();
  for (const attr of list) {
    const attrLower = attr.name.toLowerCase();
    for (const [entityUpper, types] of Object.entries(attr.xsdTypesByEntity)) {
      if (!types || types.length === 0) continue;
      let slot = index.get(entityUpper);
      if (!slot) {
        slot = new Map();
        index.set(entityUpper, slot);
      }
      const existing = slot.get(attrLower);
      if (existing) {
        const merged = new Set<string>(existing);
        for (const t of types) merged.add(t);
        slot.set(attrLower, [...merged].sort());
      } else {
        slot.set(attrLower, types);
      }
    }
  }
  attributeXsdIndexCache.set(v, index);
  return index;
}
