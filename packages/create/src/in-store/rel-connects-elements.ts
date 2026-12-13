/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `IfcRelConnectsElements`: a plain connection between two elements, with no
 * joint geometry. Refuses when any live `IfcRelConnectsElements` or subtype
 * already links the pair in either direction; edit that one instead.
 * (`addRelConnectsPathElementsToStore` does not check: wall joins replace
 * their own relationships.)
 */

import { stepString } from '@ifc-lite/data';
import { generateIfcGuid } from '@ifc-lite/encoding';
import { effectiveReferencers, serializeStepValue } from '@ifc-lite/export';
import type { StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore, SchemaRegistry } from '@ifc-lite/parser';
import { ownerHistoryRef } from './_emit-helpers.js';
import type { SpatialAnchorSchema } from './anchor.js';
import { requireEntityType } from './cost-reference-validation.js';
import { assertConnectableElements, type RelConnectsAnchor } from './rel-connects-path.js';
import { AnchorEntityReader } from './resolve-anchor.js';
import { conformsTo, schemaAttributes, schemaRegistry } from './schema-attributes.js';
import { asRef } from './style-entity-reader.js';

export interface RelConnectsElementsParams {
  RelatingElement: number;
  RelatedElement: number;
  Name?: string;
  Description?: string;
}

/** RelatingElement / RelatedElement slots, the same in IFC2X3, IFC4 and IFC4X3. */
const RELATING_SLOT = 5;
const RELATED_SLOT = 6;

const OP = 'addRelConnectsElementsToStore';

/** IfcLabel is STRING(255) from IFC4 on, counted in characters; IFC2X3 leaves it unbounded. */
const IFC4_LABEL_WIDTH = 255;

/** IfcLabel / IfcText: '#42' or '$' stay text, not a reference or unset. */
const text = (value: string | undefined) => (value === undefined ? undefined : stepString(value));

/** Write an `IfcRelConnectsElements` between two live elements and return its express id. */
export function addRelConnectsElementsToStore(
  editor: StoreEditor,
  store: IfcDataStore,
  anchor: RelConnectsAnchor,
  params: RelConnectsElementsParams,
): number {
  if (!editor.isForStore(store)) throw new Error(`${OP}: store does not match the editor`);
  const storeSchema = (store.schemaVersion ?? 'IFC4') as SpatialAnchorSchema;
  if (anchor.schema && anchor.schema !== storeSchema) {
    throw new Error(`${OP}: anchor schema ${anchor.schema} does not match the ${storeSchema} store`);
  }
  const registry = schemaRegistry(storeSchema, OP);
  if (storeSchema !== 'IFC2X3' && params.Name !== undefined && Array.from(params.Name).length > IFC4_LABEL_WIDTH) {
    throw new Error(`${OP}: Name must be an IfcLabel of at most ${IFC4_LABEL_WIDTH} characters`);
  }
  const ownerHistoryId = anchor.ownerHistoryId;
  if (ownerHistoryId != null) requireEntityType(editor, ownerHistoryId, 'IfcOwnerHistory', 'OwnerHistory', OP);
  const { RelatingElement: relating, RelatedElement: related } = params;
  assertConnectableElements(editor, registry, relating, related, OP);
  const existing = findElementConnection(editor, store, registry, relating, related);
  if (existing !== null) {
    throw new Error(`${OP}: #${relating} and #${related} are already connected by #${existing}`);
  }
  const attributes = schemaAttributes(registry, 'IfcRelConnectsElements', {
    GlobalId: generateIfcGuid(anchor.guidRandom),
    OwnerHistory: ownerHistoryRef(ownerHistoryId),
    Name: text(params.Name),
    Description: text(params.Description),
    RelatingElement: `#${relating}`,
    RelatedElement: `#${related}`,
  }, OP);
  return editor.addEntity('IfcRelConnectsElements', attributes as Parameters<StoreEditor['addEntity']>[1]).expressId;
}

function endpoint(value: unknown): number | null {
  return asRef(typeof value === 'string' ? serializeStepValue(value) : value);
}

/**
 * The live `IfcRelConnectsElements` (or subtype) linking `a` and `b` in either
 * direction, or null. Reads the overlay, so a connection authored earlier in
 * the session, or a deleted source one, is seen as the next export writes it.
 */
function findElementConnection(
  editor: StoreEditor, store: IfcDataStore, registry: SchemaRegistry, a: number, b: number,
): number | null {
  const view = editor.getMutationView();
  const reader = new AnchorEntityReader(store, view);
  for (const relId of effectiveReferencers(store, view)(a)) {
    // Untouched source rels are decoded only when they are connections.
    const type = editor.getEntityType(relId);
    if (!type || !conformsTo(registry, type, 'IfcRelConnectsElements')) continue;
    const rel = reader.entity(relId);
    if (!rel) continue;
    const ends = [endpoint(rel.attributes[RELATING_SLOT]), endpoint(rel.attributes[RELATED_SLOT])];
    if ((ends[0] === a && ends[1] === b) || (ends[0] === b && ends[1] === a)) return relId;
  }
  return null;
}
