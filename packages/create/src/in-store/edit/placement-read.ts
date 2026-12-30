/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reads of an entity's effective attributes, without the edits of
 * `placement-core.ts`. Those reach walls, roofs and storeys, and the viewer
 * reads placements while it starts, so this module has to stay small.
 */

import { EntityExtractor, resolveEffectiveEntityRecord, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';

/** Synchronous source decoding for headless edits. The viewer may override
 * this reader at boot; overlay reads never require a source buffer. */
export type SourceAttrsReader = (
  dataStore: IfcDataStore,
  expressId: number,
) => unknown[] | null;

let configuredSourceReader: SourceAttrsReader | null = (store, id) => {
  // @raw-entity-enumeration-ok source baseline; readAttributes applies positional overlay edits
  const byId = store.entityIndex?.byId;
  if (!store.source?.length || !byId) return null;
  const ref = byId.get(id);
  return ref ? new EntityExtractor(store.source).extractEntity(ref)?.attributes ?? null : null;
};

/**
 * Override the parser-backed source reader at app boot.
 * Pass `null` to disable source reads (used by tests).
 */
export function setSourceAttrsReader(reader: SourceAttrsReader | null): void {
  configuredSourceReader = reader;
}

export type EntityAttrs = unknown[];
export type PlacementEditor = Pick<StoreEditor, 'getNewEntity'> & Partial<Pick<StoreEditor, 'readNewEntity'>>;

/** Shared source callback baseline; effective placement reads add no decoder. */
function baseAttributes(dataStore: IfcDataStore, editor: PlacementEditor, expressId: number): EntityAttrs | null {
  const overlay = editor.readNewEntity ? editor.readNewEntity(expressId) : editor.getNewEntity(expressId);
  if (overlay) return overlay.attributes.slice();
  if (!configuredSourceReader) {
    // No source reader configured and no overlay entry — typical in
    // unit tests that don't wire `setSourceAttrsReader`. Treat as
    // "unknown entity" so callers fall back gracefully.
    return null;
  }
  const attrs = configuredSourceReader(dataStore, expressId)
    ?? dataStore.sharedFile?.records.get(expressId)?.attributes;
  return attrs ? attrs.slice() : null;
}

/** #7315: only native placement owners use current named/retyped fields.
 * The general body/profile reader retains its existing positional contract. */
export function readPlacementAttributes(dataStore: IfcDataStore, view: MutablePropertyView, editor: PlacementEditor & Partial<Pick<StoreEditor, 'getEntityType'>>, expressId: number): EntityAttrs | null {
  if (view.isDeleted(expressId)) return null;
  const attributes = baseAttributes(dataStore, editor, expressId);
  if (!attributes) return null;
  const type = editor.getNewEntity(expressId)?.type
    ?? dataStore.getEntity(expressId)?.type
    ?? dataStore.sharedFile?.records.get(expressId)?.type
    ?? editor.getEntityType?.(expressId);
  if (!type) return null;
  return resolveEffectiveEntityRecord({ type, attributes }, {
    retype: view.getEntityTypeMutation(expressId)?.newType,
    named: view.getAttributeMutationsForEntity(expressId).map(({ name, value }) => [name, value] as const),
    positional: view.getPositionalMutationsForEntity(expressId) ?? [],
  }, dataStore.sharedFile?.schemaVersion ?? dataStore.schemaVersion).attributes;
}

/**
 * Read the effective attribute list for an express id. Overlay-only
 * entities come from the StoreEditor; source entities come from the
 * original buffer. Positional-mutation overrides are layered on top so
 * a previously-translated point reads back its mutated coords.
 */
export function readAttributes(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  /** Only its overlay lookup is read, so the view itself will do. */
  editor: Pick<StoreEditor, 'getNewEntity'>,
  expressId: number,
): EntityAttrs | null {
  let attrs = baseAttributes(dataStore, editor, expressId);
  if (!attrs) return null;
  // Apply positional mutations so a partially-edited entity reflects
  // its current state (relevant when the user translates the same
  // entity twice — the second read must see the first delta).
  const mutated = view.getPositionalMutationsForEntity(expressId);
  if (mutated) {
    for (const [index, value] of mutated.entries()) {
      attrs[index] = value;
    }
  }
  return attrs;
}

/**
 * The attributes of a relationship as the next export writes them: `readAttributes`
 * leaves out an attribute edited by name and a changed class. Only a record with
 * such an edit pays for the full read, since a caller can go over every
 * relationship of a file.
 */
export function readRelationAttributes(dataStore: IfcDataStore, view: MutablePropertyView, editor: PlacementEditor, expressId: number): EntityAttrs | null {
  return view.getEntityTypeMutation(expressId) || view.getAttributeMutationsForEntity(expressId).length > 0
    ? readPlacementAttributes(dataStore, view, editor, expressId)
    : readAttributes(dataStore, view, editor, expressId);
}
