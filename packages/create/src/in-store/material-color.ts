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
 * are read fresh on every call; a session creates few of them.
 */
function definitionsOf(store: IfcDataStore, view: MutablePropertyView, read: ReadEntity, materialId: number): number[] {
  const revision = view.getMutationRevision();
  let index = sourceIndexes.get(view);
  if (index?.store !== store || index.revision !== revision) {
    const ids = new Map<number, number[]>();
    for (const { expressId } of iterateEffectiveEntityIds(store, view, [MDR])) {
      if (view.hasNewEntity(expressId)) continue;
      const target = asRef(read(expressId)?.attributes[3]);
      if (target !== null) ids.set(target, [...(ids.get(target) ?? []), expressId]);
    }
    index = { store, revision, ids };
    sourceIndexes.set(view, index);
  }
  const found = [...(index.ids.get(materialId) ?? [])];
  // Created rows are indexed by authored type. A retype into the class must
  // count too; `read` applies retypes, so one away from it is filtered out.
  const created = new Set<number>();
  for (const row of view.readNewEntitiesOfType(MDR)) created.add(row.expressId);
  for (const id of view.getTypeMutations().keys()) if (view.hasNewEntity(id)) created.add(id);
  for (const id of created) {
    if (view.isDeleted(id)) continue;
    const live = read(id);
    if (live?.type.toUpperCase() === MDR.toUpperCase() && asRef(live.attributes[3]) === materialId) found.push(id);
  }
  return found;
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
  const definitions = definitionsOf(store, view, read, materialId);
  if (definitions.length > 1) throw new Error(`${op}: IfcMaterial #${materialId} has multiple definition representations`);
  const id = definitions[0];
  const existing = id === undefined ? undefined : { id, representations: refList(read(id)?.attributes[2]) };
  const contextId = resolveBodyContextId(store, view);
  if (contextId === null) throw new Error(`${op}: Color needs a geometric representation context, and the model has none`);
  const rawName = material.attributes[0];
  const name = typeof rawName === 'string' ? rawName
    : rawName && typeof rawName === 'object' && 'literal' in rawName && typeof rawName.literal === 'string' ? rawName.literal : undefined;
  const result = editor.runAtomic(draft => {
    const live = createStyleEntityReader(store, draft);
    const appearance = emitMaterialAppearance(draft, store.schemaVersion, materialId, name, parsed, contextId, existing, live);
    if (existing) removeDetachedAppearance(draft, live, existing.representations);
    return appearance;
  });
  // Our write never moves a source definition to another material, so the
  // source index survives it; any outside edit, deletion or undo rebuilds it.
  const index = sourceIndexes.get(view);
  if (index) index.revision = view.getMutationRevision();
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
