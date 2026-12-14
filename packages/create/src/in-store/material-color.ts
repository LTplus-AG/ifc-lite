/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { effectiveReferencers } from '@ifc-lite/export/step-records';
import { type MutablePropertyView, type StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { SurfaceStyleColor } from './_emit-helpers.js';
import { emitMaterialAppearance, materialRefs, parseMaterialColor, type ReadEntity } from './material-appearance.js';
import { assertWritableSourceRecord } from './material-appearance-layers.js';
import { resolveBodyContextId } from './resolve-anchor.js';
import { schemaRegistry } from './schema-attributes.js';
import { asRef, createStyleEntityReader, iterateExportedEntityIds, refList } from './style-entity-reader.js';

interface SourceDefinitionIndex {
  store: IfcDataStore;
  revision: number;
  // material id -> source definition ids
  ids: Map<number, number[]>;
}

const MDR = 'IfcMaterialDefinitionRepresentation';
const sourceIndexes = new WeakMap<MutablePropertyView, SourceDefinitionIndex>();

/**
 * Source definitions only change through overrides, which advance the
 * revision, so their index is cached. Created definitions can be edited in
 * place through an escaped attribute array without a revision bump, so they
 * are read fresh on every call. That is one pass over the created
 * definitions, or over every created row once a created row is retyped.
 */
function definitionsOf(store: IfcDataStore, view: MutablePropertyView, read: ReadEntity, materialId: number): number[] {
  const revision = view.getMutationRevision();
  let index = sourceIndexes.get(view);
  if (index?.store !== store || index.revision !== revision) {
    const ids = new Map<number, number[]>();
    for (const { expressId } of iterateExportedEntityIds(store, view, [MDR])) {
      if (view.hasNewEntity(expressId)) continue;
      const target = asRef(read(expressId)?.attributes[3]);
      if (target === null) continue;
      let list = ids.get(target);
      if (!list) ids.set(target, list = []);
      list.push(expressId);
    }
    index = { store, revision, ids };
    sourceIndexes.set(view, index);
  }
  const found = [...(index.ids.get(materialId) ?? [])];
  // No source ids: only created rows, by effective type and without deleted ones.
  for (const { expressId } of iterateExportedEntityIds(store, view, [MDR], [])) {
    if (asRef(read(expressId)?.attributes[3]) === materialId) found.push(expressId);
  }
  return found;
}

/**
 * Change one live IfcMaterial by express ID, including materials authored in
 * this session. All associations stay intact. Geometry styles still take
 * precedence. Replace the appearance at the definition boundary because even
 * a whole styled representation can be shared with another material.
 *
 * Replaced representations are grouped by effective context (the body
 * context when theirs is gone), layer set and effective appearance set.
 * Within each representation, replaced styled items are grouped by layer set
 * and effective appearance. Each styled item keeps the side, rendering and,
 * unless the new colour sets alpha, transparency of its first style with
 * shading or rendering, or of its first side-only style when it has none.
 * Styled item groups with equal layer set and effective appearance share one
 * IfcStyledItem, and groups with equal appearance share one surface style. With no
 * replaced representation, one new `.BOTH.` style goes on the body context.
 * `surfaceStyleId` is the first emitted style.
 *
 * `removedSourceLayerIds` is present only when the edit emptied and removed
 * presentation layers of the loaded model (AssignedItems is SET [1:?]).
 */
export function setMaterialColorInStore(
  editor: StoreEditor,
  store: IfcDataStore,
  materialId: number,
  color: SurfaceStyleColor | string,
): { definitionRepresentationId: number; surfaceStyleId: number; removedSourceLayerIds?: number[] } {
  const op = 'setMaterialColorInStore';
  schemaRegistry(store.schemaVersion, op);
  const parsed = parseMaterialColor(color, op);
  const read = createStyleEntityReader(store, editor, 'exported');
  const material = read(materialId);
  if (material?.type.toUpperCase() !== 'IFCMATERIAL') {
    throw new Error(`${op}: #${materialId} is not a live IfcMaterial`);
  }
  const view = editor.getMutationView();
  const definitions = definitionsOf(store, view, read, materialId);
  if (definitions.length > 1) throw new Error(`${op}: IfcMaterial #${materialId} has multiple definition representations`);
  const id = definitions[0];
  // Check definition writability before reading slot 2 so an unreadable
  // source record with a non-list slot 2 still reports the scan error.
  if (id !== undefined) assertWritableSourceRecord(store, editor, id, store.schemaVersion);
  const existing = id === undefined ? undefined : { id, representations: materialRefs(read(id)?.attributes[2]) };
  const contextId = resolveBodyContextId(store, view);
  if (contextId === null) throw new Error(`${op}: Color needs a geometric representation context, and the model has none`);
  // The reader has already unwrapped literal markers.
  const name = typeof material.attributes[0] === 'string' ? material.attributes[0] : undefined;
  const result = editor.runAtomic(draft => {
    const live = createStyleEntityReader(store, draft, 'exported');
    const appearance = emitMaterialAppearance(draft, store.schemaVersion, materialId, name, parsed, contextId, existing && { existing, read: live, store });
    if (existing) removeDetachedAppearance(draft, store, live, existing.representations);
    return appearance;
  });
  // Our write never moves a source definition to another material, so the
  // source index survives it; any outside edit, deletion or undo rebuilds it.
  const index = sourceIndexes.get(view);
  if (index) index.revision = view.getMutationRevision();
  return result;
}

// Follow only the material appearance chain, parent first. Reading the
// current links also handles styles authored by addMaterialToStore, shared
// tails and undo. Each expanded row is removed before following its children.
function removeDetachedAppearance(editor: StoreEditor, store: IfcDataStore, read: ReadEntity, representations: number[]): void {
  const view = editor.getMutationView();
  let incoming: ReturnType<typeof effectiveReferencers> | undefined;
  const pending = [...representations];
  while (pending.length) {
    const id = pending.pop()!;
    if (!view.hasNewEntity(id)) continue;
    incoming ??= effectiveReferencers(store, view);
    if (incoming(id).some(parent => !view.isDeleted(parent))) continue;
    const row = read(id);
    if (!row) continue;
    const attrs = row.attributes;
    let children: number[];
    switch (row.type.toUpperCase()) {
      case 'IFCSTYLEDREPRESENTATION': children = refList(attrs[3]); break;
      case 'IFCSTYLEDITEM':
        if (asRef(attrs[0]) !== null) continue;
        children = refList(attrs[1]);
        break;
      case 'IFCPRESENTATIONSTYLEASSIGNMENT': children = refList(attrs[0]); break;
      case 'IFCSURFACESTYLE': children = refList(attrs[2]); break;
      case 'IFCSURFACESTYLESHADING':
      case 'IFCSURFACESTYLERENDERING': children = refList([attrs[0]]); break;
      case 'IFCCOLOURRGB': children = []; break;
      default: continue;
    }
    editor.removeEntity(id);
    for (const child of children) pending.push(child);
  }
}
