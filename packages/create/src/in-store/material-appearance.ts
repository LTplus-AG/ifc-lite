/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { effectiveReferencers, effectiveSourceRecord, serializeStepValue } from '@ifc-lite/export/step-records';
import { stepString } from '@ifc-lite/data';
import { iterateEffectiveEntityIds, MutablePropertyView, type IfcAttributeValue, type StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { emitSurfaceStyle, type SurfaceAppearance, type SurfaceStyleColor } from './_emit-helpers.js';
import { asRef, refList, type StyleEntity } from './style-entity-reader.js';

const HEX_COLOR = /^#?(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/** A hex string or channels, refused rather than baked into the file as black when malformed. */
export function parseMaterialColor(color: SurfaceStyleColor | string, op: string): SurfaceStyleColor {
  if (typeof color !== 'string') {
    // Only an absent alpha means "keep the old transparency"; null is not a channel.
    const alpha = color?.alpha === undefined ? 1 : color.alpha;
    if (!color || ![color.red, color.green, color.blue, alpha].every(v => Number.isFinite(v) && v >= 0 && v <= 1)) {
      throw new Error(`${op}: Color channels must be numbers in 0..1`);
    }
    return color;
  }
  const trimmed = color.trim();
  if (!HEX_COLOR.test(trimmed)) throw new Error(`${op}: Color "${color}" is not a hex colour (#rgb, #rrggbb or #rrggbbaa)`);
  let digits = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  if (digits.length === 3) digits = [...digits].map(d => d + d).join('');
  const channel = (i: number) => parseInt(digits.slice(i, i + 2), 16) / 255;
  return { red: channel(0), green: channel(2), blue: channel(4), alpha: digits.length === 8 ? channel(6) : undefined };
}

export function materialRefs(value: unknown): number[] {
  if (value != null && !Array.isArray(value)) {
    throw new Error('setMaterialColorInStore: expected a reference list. Set the list with setPositionalAttribute and an array.');
  }
  return refList(value);
}

export type ReadEntity = (id: number) => StyleEntity | null;
type Definition = { id: number; representations: number[] };
const ref = (id: number) => `#${id}`;
const label = (value: unknown) => typeof value === 'string' ? value : null;
export function materialText(value: unknown): IfcAttributeValue {
  if (typeof value !== 'string') return null;
  return serializeStepValue(value).startsWith("'") ? value : stepString(value);
}

function assertWritableSourceRecord(
  store: IfcDataStore,
  editor: StoreEditor,
  expressId: number,
  schema: string | undefined,
): void {
  const view = editor.getMutationView();
  if (view.hasNewEntity(expressId)) return;
  // @raw-entity-enumeration-ok point lookup of one target source record before writing positional edits
  const sourceRef = store.entityIndex.byId.get(expressId) ?? store.deferredEntityIndex?.get(expressId);
  if (!sourceRef || store.source.byteLength === 0) return;
  const sourceText = store.source.decodeUtf8(sourceRef.byteOffset, sourceRef.byteOffset + sourceRef.byteLength);
  const hasPendingEdit = view.getEntityTypeMutation(expressId) !== null
    || view.getAttributeMutationsForEntity(expressId).length > 0
    || (view.getPositionalMutationsForEntity(expressId)?.size ?? 0) > 0;
  let checkView = view;
  if (!hasPendingEdit) {
    checkView = new MutablePropertyView(null, '');
    checkView.setPositionalAttribute(expressId, 2, null, true);
  }
  if (effectiveSourceRecord(checkView, expressId, sourceText, sourceRef.type, schema).unreadable) {
    throw new Error(
      `setMaterialColorInStore: cannot update source record #${expressId} (${sourceRef.type}) because its STEP argument list does not scan`,
    );
  }
}

/** A material has one definition. Keep unrelated representations and styles. */
export function emitMaterialAppearance(
  editor: StoreEditor,
  schema: string,
  materialId: number,
  name: string | undefined,
  color: SurfaceStyleColor,
  contextId: number,
  replace?: { existing: Definition; read: ReadEntity; store: IfcDataStore },
) {
  let previous: SurfaceAppearance | undefined;
  const representations: string[] = [];
  const existing = replace?.existing;
  if (existing && replace) assertWritableSourceRecord(replace.store, editor, existing.id, schema);
  const copies = new Map<number, number[]>();
  const copied = (source: number, copy: number) => {
    const ids = copies.get(source);
    if (ids) ids.push(copy);
    else copies.set(source, [copy]);
  };
  const replacedReps: number[] = [];
  const replacedItems: number[] = [];
  if (replace) {
    const { read } = replace;
    const remember = (style: StyleEntity) => { previous ??= surfaceAppearance(read, style); };
    for (const id of replace.existing.representations) {
      const retained = withoutSurfaceStyles(
        editor, read, id, contextId, remember, copied,
        repId => replacedReps.push(repId),
        itemId => replacedItems.push(itemId),
      );
      if (retained !== null) representations.push(ref(retained));
    }
  }
  // A material name such as '#42' must stay text, not become a reference.
  const { styleRefId, surfaceStyleId } = emitSurfaceStyle(editor, schema, color, name === undefined ? undefined : stepString(name), previous);
  const layers = replace ? readPresentationLayers(replace.store, editor.getMutationView(), replace.read) : [];
  const itemGroups = groupReplacedItemsByLayer(replacedItems, layers);
  const items = (itemGroups.length ? itemGroups : [[]]).map(group => {
    const item = editor.addEntity('IfcStyledItem', [null, [ref(styleRefId)], null]);
    for (const id of group) copied(id, item.expressId);
    return item.expressId;
  });
  const representation = editor.addEntity('IfcStyledRepresentation', [ref(contextId), 'Style', 'Material', items.map(ref)]);
  representations.unshift(ref(representation.expressId));
  if (existing && replace) {
    editor.setPositionalAttribute(existing.id, 2, representations);
    for (const id of replacedReps) copied(id, representation.expressId);
    const removedSourceLayerIds = reconcileLayerMembership(
      editor, replace.store, replace.read, layers, existing.representations, copies,
    );
    return {
      definitionRepresentationId: existing.id,
      surfaceStyleId,
      ...(removedSourceLayerIds.length && { removedSourceLayerIds }),
    };
  }
  const definition = editor.addEntity('IfcMaterialDefinitionRepresentation', [null, null, representations, ref(materialId)]);
  return { definitionRepresentationId: definition.expressId, surfaceStyleId };
}

interface PresentationLayer {
  expressId: number;
  assigned: number[];
}

function readPresentationLayers(
  store: IfcDataStore,
  view: ReturnType<StoreEditor['getMutationView']>,
  read: ReadEntity,
): PresentationLayer[] {
  const layers: PresentationLayer[] = [];
  for (const type of ['IfcPresentationLayerAssignment', 'IfcPresentationLayerWithStyle']) {
    for (const { expressId } of iterateEffectiveEntityIds(store, view, [type])) {
      layers.push({ expressId, assigned: refList(read(expressId)?.attributes[2]) });
    }
  }
  return layers;
}

// Group replaced items by their sorted presentation-layer set so each distinct
// layer set gets its own IfcStyledItem. Single-layer items keep their own layer,
// and an item already assigned to multiple layers keeps that same membership.
// In IFC4 and IFC4X3, IfcRepresentationItem.LayerAssignment is SET [0:1], so
// keeping a multi-layer item in all of its layers intentionally carries the
// source model's existing cardinality violation forward.
function groupReplacedItemsByLayer(
  replacedItems: readonly number[],
  layers: readonly PresentationLayer[],
): number[][] {
  if (!replacedItems.length) return [];
  const itemLayers = new Map<number, number[]>();
  for (const layer of layers) {
    for (const id of layer.assigned) {
      let list = itemLayers.get(id);
      if (!list) itemLayers.set(id, list = []);
      if (!list.includes(layer.expressId)) list.push(layer.expressId);
    }
  }
  const groups = new Map<string, number[]>();
  for (const itemId of replacedItems) {
    const assignedLayers = itemLayers.get(itemId) ?? [];
    const key = assignedLayers.slice().sort((a, b) => a - b).join(',');
    let group = groups.get(key);
    if (!group) groups.set(key, group = []);
    if (!group.includes(itemId)) group.push(itemId);
  }
  return [...groups.values()];
}

// Carry layer membership from replaced representations/items to their copies
// and detach records that no non-layer entity references anymore.
// AssignedItems is SET [1:?], so an emptied layer cannot export '()'; remove
// emptied session-created layers quietly and report emptied source layers in
// removedSourceLayerIds (this only occurs when every member was broken/deleted).
function reconcileLayerMembership(
  editor: StoreEditor, store: IfcDataStore, read: ReadEntity,
  layers: readonly PresentationLayer[], oldReps: readonly number[], copies: Map<number, number[]>,
): number[] {
  if (!layers.length) return [];
  const view = editor.getMutationView();
  const layerIds = new Set(layers.map(layer => layer.expressId));
  const candidates = new Set<number>(copies.keys());
  for (const repId of oldReps) {
    candidates.add(repId);
    const rep = read(repId);
    if (rep?.type.toUpperCase() === 'IFCSTYLEDREPRESENTATION') {
      for (const itemId of refList(rep.attributes[3])) candidates.add(itemId);
    }
  }
  if (layers.every(layer => !layer.assigned.some(id => candidates.has(id)))) return [];
  const incoming = effectiveReferencers(store, view);
  const detachedReps = new Set<number>();
  const detached = new Set<number>();
  for (const repId of new Set(oldReps)) {
    const rep = read(repId);
    if (!rep) {
      detached.add(repId);
      continue;
    }
    if (incoming(repId).every(parent => layerIds.has(parent))) {
      detachedReps.add(repId);
      detached.add(repId);
    }
    if (rep.type.toUpperCase() !== 'IFCSTYLEDREPRESENTATION') continue;
    for (const itemId of refList(rep.attributes[3])) {
      if (!read(itemId)) detached.add(itemId);
    }
  }
  for (const repId of detachedReps) {
    const rep = read(repId);
    if (rep?.type.toUpperCase() !== 'IFCSTYLEDREPRESENTATION') continue;
    for (const itemId of refList(rep.attributes[3])) {
      if (detached.has(itemId)) continue;
      if (incoming(itemId).every(parent => layerIds.has(parent) || detachedReps.has(parent))) {
        detached.add(itemId);
      }
    }
  }
  const updates: Array<{ expressId: number; assigned: string[] }> = [];
  const removals: number[] = [];
  for (const { expressId, assigned } of layers) {
    const next: number[] = [];
    const seen = new Set<number>();
    let changed = false;
    for (const id of assigned) {
      if (detached.has(id)) {
        changed = true;
      } else if (!seen.has(id)) {
        seen.add(id);
        next.push(id);
      }
      for (const copy of copies.get(id) ?? []) {
        if (seen.has(copy)) continue;
        seen.add(copy);
        next.push(copy);
        changed = true;
      }
    }
    if (!changed) continue;
    if (next.length) {
      updates.push({ expressId, assigned: next.map(ref) });
    } else {
      removals.push(expressId);
    }
  }
  for (const { expressId } of updates) {
    assertWritableSourceRecord(store, editor, expressId, store.schemaVersion);
  }
  for (const { expressId, assigned } of updates) {
    editor.setPositionalAttribute(expressId, 2, assigned);
  }
  const removedSourceLayerIds: number[] = [];
  for (const expressId of removals) {
    if (!view.hasNewEntity(expressId)) removedSourceLayerIds.push(expressId);
    editor.removeEntity(expressId);
  }
  return removedSourceLayerIds;
}

/** Copy only mixed branches. Never mutate or delete potentially shared source records. */
function withoutSurfaceStyles(
  editor: StoreEditor, read: ReadEntity, id: number, contextId: number, remember: (style: StyleEntity) => void,
  copied: (source: number, copy: number) => void,
  replacedRep: (source: number) => void,
  replacedItem: (source: number) => void,
): number | null {
  const rep = read(id);
  if (!rep) return null;
  if (rep.type.toUpperCase() !== 'IFCSTYLEDREPRESENTATION') return id;
  const [context, identifier, type, items] = rep.attributes;
  // A deleted context must not be kept; the copy falls back to the live body context.
  const own = asRef(context);
  const liveContext = own !== null && read(own) ? own : null;
  const kept: string[] = [];
  let changed = liveContext === null;
  let repHadSurface = false;
  for (const itemId of materialRefs(items)) {
    const item = read(itemId);
    if (!item) { changed = true; continue; }
    if (item.type.toUpperCase() !== 'IFCSTYLEDITEM' || asRef(item.attributes[0]) !== null) {
      kept.push(ref(itemId));
      continue;
    }
    const styles = materialRefs(item.attributes[1]);
    let itemHadSurface = false;
    const onSurface = (style: StyleEntity) => {
      itemHadSurface = true;
      remember(style);
    };
    const others = styles.map(style => retainNonSurfaceStyle(editor, read, style, onSurface)).filter(style => style !== null);
    if (itemHadSurface) {
      repHadSurface = true;
      replacedItem(itemId);
    }
    if (styles.length === others.length && styles.every((style, i) => style === others[i])) {
      kept.push(ref(itemId));
      continue;
    }
    changed = true;
    if (others.length) {
      const copy = editor.addEntity('IfcStyledItem', [null, others.map(ref), materialText(item.attributes[2])]);
      copied(itemId, copy.expressId);
      kept.push(ref(copy.expressId));
    }
  }
  if (repHadSurface) replacedRep(id);
  if (!changed) return id;
  if (!kept.length) return null;
  const copy = editor.addEntity('IfcStyledRepresentation', [
    ref(liveContext ?? contextId), materialText(identifier), materialText(type), kept,
  ]);
  copied(id, copy.expressId);
  return copy.expressId;
}

// IFC2X3 requires an assignment. Some IFC4 writers still wrap styles too.
function retainNonSurfaceStyle(
  editor: StoreEditor, read: ReadEntity, id: number, remember: (style: StyleEntity) => void,
): number | null {
  const style = read(id);
  if (!style) return null;
  if (style.type.toUpperCase() === 'IFCSURFACESTYLE') { remember(style); return null; }
  if (style.type.toUpperCase() !== 'IFCPRESENTATIONSTYLEASSIGNMENT') return id;
  const members = materialRefs(style.attributes[0]);
  const others = members.filter(member => {
    const entry = read(member);
    if (!entry) return false;
    if (entry.type.toUpperCase() !== 'IFCSURFACESTYLE') return true;
    remember(entry);
    return false;
  });
  if (others.length === members.length) return id;
  if (!others.length) return null;
  return editor.addEntity('IfcPresentationStyleAssignment', [others.map(ref)]).expressId;
}

// Slots 2..6 hold IfcColourOrFactor (IfcColourRgb or IfcNormalisedRatioMeasure);
// slot 7 holds IfcSpecularHighlightSelect (never an entity reference).
function renderingSelect(read: ReadEntity, value: unknown, allowColourRef: boolean): IfcAttributeValue {
  if (Array.isArray(value) && typeof value[0] === 'string' && typeof value[1] === 'number' && Number.isFinite(value[1])) {
    return { typed: { type: value[0], value: value[1] } };
  }
  if (!allowColourRef) return null;
  const id = asRef(value);
  return id !== null && read(id)?.type.toUpperCase() === 'IFCCOLOURRGB' ? ref(id) : null;
}

function surfaceAppearance(read: ReadEntity, style: StyleEntity): SurfaceAppearance | undefined {
  const side = label(style.attributes[1]) ?? '.BOTH.';
  for (const id of materialRefs(style.attributes[2])) {
    const shading = read(id);
    const type = shading?.type.toUpperCase();
    if (!shading || (type !== 'IFCSURFACESTYLESHADING' && type !== 'IFCSURFACESTYLERENDERING')) continue;
    const attrs = shading.attributes;
    const raw = attrs[1];
    const transparency = typeof raw === 'object' && raw && 'real' in raw ? raw.real : raw;
    const appearance: SurfaceAppearance = { side, transparency: typeof transparency === 'number' ? transparency : null };
    if (type === 'IFCSURFACESTYLERENDERING') {
      // Index explicitly: a truncated record must still yield all six slots.
      appearance.rendering = Array.from({ length: 6 }, (_, i) => renderingSelect(read, attrs[i + 2], i < 5));
      appearance.rendering.push(label(attrs[8]) ?? '.NOTDEFINED.');
    }
    return appearance;
  }
  return undefined;
}
