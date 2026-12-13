/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `IfcRelConnectsElements`: a plain physical connection between two elements
 * (a beam bolted to a column, a panel fixed to a frame), with no joint
 * geometry. The sibling `rel-connects-path.ts` writes the path-element
 * subtype for wall joins.
 *
 *   GlobalId, OwnerHistory?, Name?, Description?, ConnectionGeometry?,
 *   RelatingElement, RelatedElement
 *
 * This op never adds a second connection: it refuses when any live
 * `IfcRelConnectsElements` (or subtype) already links the pair, in either
 * direction, so a pair joined by `IfcRelConnectsPathElements` or
 * `IfcRelConnectsWithRealizingElements` counts as connected.
 * Changing an existing connection is an attribute edit, not a second
 * relationship. (`addRelConnectsPathElementsToStore` does not check; wall
 * joins replace their own relationships.)
 *
 * The schema is the store's; an anchor naming a different one is refused.
 *
 * Pure: writes through the editor only.
 */

import { stepString } from '@ifc-lite/data';
import { generateIfcGuid } from '@ifc-lite/encoding';
import { effectiveReferencers } from '@ifc-lite/export';
import type { StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore, SchemaRegistry } from '@ifc-lite/parser';
import { ownerHistoryRef } from './_emit-helpers.js';
import type { SpatialAnchorSchema } from './anchor.js';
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

/** Write an `IfcRelConnectsElements` between two live elements and return its express id. */
export function addRelConnectsElementsToStore(
  editor: StoreEditor,
  store: IfcDataStore,
  anchor: RelConnectsAnchor,
  params: RelConnectsElementsParams,
): number {
  // One schema for validation, the duplicate scan and the write: the store's.
  const storeSchema = (store.schemaVersion ?? 'IFC4') as SpatialAnchorSchema;
  if (anchor.schema && anchor.schema !== storeSchema) {
    throw new Error(`${OP}: anchor schema ${anchor.schema} does not match the ${storeSchema} store`);
  }
  const registry = schemaRegistry(storeSchema, OP);
  const ownerHistoryId = anchor.ownerHistoryId;
  // getEntityType is undefined for a deleted or missing id.
  if (ownerHistoryId != null && editor.getEntityType(ownerHistoryId)?.toUpperCase() !== 'IFCOWNERHISTORY') {
    throw new Error(`${OP}: #${ownerHistoryId} is not a live IfcOwnerHistory`);
  }
  const { RelatingElement: relating, RelatedElement: related } = params;
  assertConnectableElements(editor, registry, relating, related, OP);
  const existing = findElementConnection(editor, store, registry, relating, related);
  if (existing !== null) {
    throw new Error(`${OP}: #${relating} and #${related} are already connected by #${existing}`);
  }
  const attributes = schemaAttributes(registry, 'IfcRelConnectsElements', {
    GlobalId: generateIfcGuid(anchor.guidRandom),
    OwnerHistory: ownerHistoryRef(ownerHistoryId),
    // IfcLabel / IfcText: '#42' or '$' stay text, not a reference or unset.
    Name: params.Name === undefined ? undefined : stepString(params.Name),
    Description: params.Description === undefined ? undefined : stepString(params.Description),
    RelatingElement: `#${relating}`,
    RelatedElement: `#${related}`,
  }, OP);
  return editor.addEntity('IfcRelConnectsElements', attributes as Parameters<StoreEditor['addEntity']>[1]).expressId;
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
    // Type first: an element's containment or property rels can be large, so decode only connections.
    const type = editor.getEntityType(relId);
    if (!type || !conformsTo(registry, type, 'IfcRelConnectsElements')) continue;
    const rel = reader.entity(relId);
    if (!rel) continue;
    const ends = [asRef(rel.attributes[RELATING_SLOT]), asRef(rel.attributes[RELATED_SLOT])];
    if ((ends[0] === a && ends[1] === b) || (ends[0] === b && ends[1] === a)) return relId;
  }
  return null;
}
