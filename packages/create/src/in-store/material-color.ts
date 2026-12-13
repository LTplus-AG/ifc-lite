/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { iterateEffectiveEntityIds, type MutablePropertyView, type StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { SurfaceStyleColor } from './_emit-helpers.js';
import { emitMaterialAppearance, parseMaterialColor } from './material-appearance.js';
import { resolveBodyContextId } from './resolve-anchor.js';
import { schemaRegistry } from './schema-attributes.js';
import { asRef, createStyleEntityReader, refList } from './style-entity-reader.js';

type ReadEntity = ReturnType<typeof createStyleEntityReader>;
interface DefinitionIndex {
  store: IfcDataStore;
  revision: number;
  // null means the material has competing definitions.
  ids: Map<number, number | null>;
}

const indexes = new WeakMap<MutablePropertyView, DefinitionIndex>();

function indexDefinitions(store: IfcDataStore, view: MutablePropertyView, read: ReadEntity): DefinitionIndex {
  const revision = view.getMutationRevision();
  const cached = indexes.get(view);
  if (cached?.store === store && cached.revision === revision) return cached;
  const ids = new Map<number, number | null>();
  for (const { expressId } of iterateEffectiveEntityIds(store, view, ['IfcMaterialDefinitionRepresentation'])) {
    const materialId = asRef(read(expressId)?.attributes[3]);
    if (materialId !== null) ids.set(materialId, ids.has(materialId) ? null : expressId);
  }
  const index = { store, revision, ids };
  indexes.set(view, index);
  return index;
}

/**
 * Change one live IfcMaterial by express ID, including materials authored in
 * this session. All associations stay intact. Geometry styles still take
 * precedence. Replace the appearance at the definition boundary because even
 * a whole styled representation can be shared with another material.
 */
export function setMaterialColorInStore(
  editor: StoreEditor,
  store: IfcDataStore,
  materialId: number,
  color: SurfaceStyleColor | string,
): { definitionRepresentationId: number; surfaceStyleId: number } {
  const op = 'setMaterialColorInStore';
  schemaRegistry(store.schemaVersion, op);
  const parsed = parseMaterialColor(color, op);
  const read = createStyleEntityReader(store, editor);
  const material = read(materialId);
  if (material?.type.toUpperCase() !== 'IFCMATERIAL') {
    throw new Error(`${op}: #${materialId} is not a live IfcMaterial`);
  }
  const view = editor.getMutationView();
  const index = indexDefinitions(store, view, read);
  const id = index.ids.get(materialId);
  if (id === null) throw new Error(`${op}: IfcMaterial #${materialId} has multiple definition representations`);
  const existing = id === undefined ? undefined : { id, representations: refList(read(id)?.attributes[2]) };
  const contextId = resolveBodyContextId(store, view);
  if (contextId === null) throw new Error(`${op}: Color needs a geometric representation context, and the model has none`);
  const name = typeof material.attributes[0] === 'string' ? material.attributes[0] : undefined;
  const result = editor.runAtomic(draft => {
    const live = createStyleEntityReader(store, draft);
    const appearance = emitMaterialAppearance(draft, store.schemaVersion, materialId, name, parsed, contextId, existing, live);
    if (existing) removeDetachedAppearance(draft, live, existing.representations);
    return appearance;
  });
  // Only this material's definition could have changed. Carry the index across
  // our own writes, and rebuild after any outside edit, deletion or undo.
  index.ids.set(materialId, result.definitionRepresentationId);
  index.revision = view.getMutationRevision();
  return result;
}

// New IDs are above the source watermark. Incoming edges can only come from
// creations or overrides. A positional edit can supersede a creation's refs.
function referenced(view: MutablePropertyView, read: ReadEntity, id: number): boolean {
  const candidates = new Set(view.getAttributeOverrideReferenceCandidates(id));
  for (const row of view.getNewEntitiesReferencing(id)) candidates.add(row.expressId);
  for (const candidate of candidates) {
    const attrs = read(candidate)?.attributes;
    if (attrs?.some(value => asRef(value) === id || refList(value).includes(id))) return true;
  }
  return false;
}

// Follow only the material appearance chain, parent first. Reading the
// current links also handles styles authored by addMaterialToStore, shared
// tails and undo. Each expanded row is removed before following its children.
function removeDetachedAppearance(editor: StoreEditor, read: ReadEntity, representations: number[]): void {
  const view = editor.getMutationView();
  const pending = [...representations];
  while (pending.length) {
    const id = pending.pop()!;
    if (!view.hasNewEntity(id) || referenced(view, read, id)) continue;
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
