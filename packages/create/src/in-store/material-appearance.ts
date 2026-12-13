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

type RetainedItem = { keep: number } | { source: number; styles: Array<number | number[]>; name: IfcAttributeValue };
type RetainedRep = { keep: number } | {
  source: number; context: number; identifier: IfcAttributeValue; type: IfcAttributeValue; items: RetainedItem[];
};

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
  const retainedPlans: RetainedRep[] = [];
  if (replace) {
    const remember = (style: StyleEntity) => { previous ??= surfaceAppearance(replace.read, style); };
    for (const id of replace.existing.representations) {
      const plan = planWithoutSurfaceStyles(replace.read, id, contextId, remember, id => replacedReps.push(id), id => replacedItems.push(id));
      if (plan !== null) retainedPlans.push(plan);
    }
  }
  const layers = replace ? readPresentationLayers(replace.store, editor.getMutationView(), replace.read) : [];
  const detached = existing && replace
    ? prepareLayerReconciliation(editor, replace.store, replace.read, schema, layers, existing.id, existing.representations, retainedPlans, replacedReps, replacedItems)
    : new Set<number>();
  for (const plan of retainedPlans) representations.push(ref(emitRetainedRepresentation(editor, plan, copied)));
  // A material name such as '#42' must stay text, not become a reference.
  const { styleRefId, surfaceStyleId } = emitSurfaceStyle(editor, schema, color, name === undefined ? undefined : stepString(name), previous);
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
      editor, layers, detached, copies,
    );
    return { definitionRepresentationId: existing.id, surfaceStyleId, ...(removedSourceLayerIds.length && { removedSourceLayerIds }) };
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

function styledRepItems(rep: StyleEntity | null): number[] {
  return rep?.type.toUpperCase() === 'IFCSTYLEDREPRESENTATION' ? refList(rep.attributes[3]) : [];
}

// Verify affected source layers can be written before emitting any entities, and
// compute detached representations/items that will lose all non-layer parents.
function prepareLayerReconciliation(
  editor: StoreEditor, store: IfcDataStore, read: ReadEntity, schema: string,
  layers: readonly PresentationLayer[], definitionId: number, oldReps: readonly number[],
  retainedPlans: readonly RetainedRep[], replacedReps: readonly number[], replacedItems: readonly number[],
): Set<number> {
  if (!layers.length) return new Set();
  const keptReps = new Set<number>();
  const keptItemsInCopiedReps = new Set<number>();
  const willHaveCopy = new Set<number>([...replacedReps, ...replacedItems]);
  for (const plan of retainedPlans) {
    if ('keep' in plan) { keptReps.add(plan.keep); continue; }
    willHaveCopy.add(plan.source);
    for (const item of plan.items) {
      if ('keep' in item) keptItemsInCopiedReps.add(item.keep);
      else willHaveCopy.add(item.source);
    }
  }
  const candidates = new Set<number>(willHaveCopy);
  for (const repId of oldReps) {
    candidates.add(repId);
    for (const itemId of styledRepItems(read(repId))) candidates.add(itemId);
  }
  if (layers.every(layer => !layer.assigned.some(id => candidates.has(id)))) return new Set();
  const view = editor.getMutationView();
  const layerIds = new Set(layers.map(layer => layer.expressId));
  const incoming = effectiveReferencers(store, view);
  const detachedReps = new Set<number>();
  const detached = new Set<number>();
  for (const repId of new Set(oldReps)) {
    const rep = read(repId);
    if (!rep) { detached.add(repId); continue; }
    if (!keptReps.has(repId) && incoming(repId).every(parent => layerIds.has(parent) || parent === definitionId)) {
      detachedReps.add(repId);
      detached.add(repId);
    }
    for (const itemId of styledRepItems(rep)) { if (!read(itemId)) detached.add(itemId); }
  }
  for (const repId of detachedReps) {
    for (const itemId of styledRepItems(read(repId))) {
      if (detached.has(itemId) || keptItemsInCopiedReps.has(itemId)) continue;
      if (incoming(itemId).every(parent => layerIds.has(parent) || detachedReps.has(parent))) detached.add(itemId);
    }
  }
  for (const { expressId, assigned } of layers) {
    const changed = assigned.some(id => detached.has(id) || willHaveCopy.has(id));
    if (changed && assigned.some(id => !detached.has(id) || willHaveCopy.has(id))) {
      assertWritableSourceRecord(store, editor, expressId, schema);
    }
  }
  return detached;
}

// Carry layer membership from replaced representations/items to their copies
// and apply the detached set. prepareLayerReconciliation decides detachment
// (and checks layer writability) before any write; this only applies it.
// AssignedItems is SET [1:?], so an emptied layer cannot export '()'; remove
// emptied session-created layers quietly and report emptied source layers in
// removedSourceLayerIds (this only occurs when every member was broken/deleted).
function reconcileLayerMembership(
  editor: StoreEditor, layers: readonly PresentationLayer[], detached: ReadonlySet<number>, copies: Map<number, number[]>,
): number[] {
  if (!layers.length) return [];
  const view = editor.getMutationView();
  const removedSourceLayerIds: number[] = [];
  for (const { expressId, assigned } of layers) {
    const next: number[] = [];
    const seen = new Set<number>();
    let changed = false;
    for (const id of assigned) {
      if (detached.has(id)) changed = true;
      else if (!seen.has(id)) { seen.add(id); next.push(id); }
      for (const copy of copies.get(id) ?? []) {
        if (seen.has(copy)) continue;
        seen.add(copy);
        next.push(copy);
        changed = true;
      }
    }
    if (!changed) continue;
    if (next.length) editor.setPositionalAttribute(expressId, 2, next.map(ref));
    else {
      if (!view.hasNewEntity(expressId)) removedSourceLayerIds.push(expressId);
      editor.removeEntity(expressId);
    }
  }
  return removedSourceLayerIds;
}

/** Plan retained branches read-only so writability checks can run before any write. */
function planWithoutSurfaceStyles(
  read: ReadEntity, id: number, contextId: number, remember: (style: StyleEntity) => void,
  replacedRep: (source: number) => void, replacedItem: (source: number) => void,
): RetainedRep | null {
  const rep = read(id);
  if (!rep) return null;
  if (rep.type.toUpperCase() !== 'IFCSTYLEDREPRESENTATION') return { keep: id };
  const [context, identifier, type, items] = rep.attributes;
  // A deleted context must not be kept; the copy falls back to the live body context.
  const own = asRef(context);
  const liveContext = own !== null && read(own) ? own : null;
  const kept: RetainedItem[] = [];
  let changed = liveContext === null;
  let repHadSurface = false;
  for (const itemId of materialRefs(items)) {
    const item = read(itemId);
    if (!item) { changed = true; continue; }
    if (item.type.toUpperCase() !== 'IFCSTYLEDITEM' || asRef(item.attributes[0]) !== null) {
      kept.push({ keep: itemId });
      continue;
    }
    const styles = materialRefs(item.attributes[1]);
    let itemHadSurface = false;
    const others = styles
      .map(style => retainNonSurfaceStyle(read, style, s => { itemHadSurface = true; remember(s); }))
      .filter(style => style !== null);
    if (itemHadSurface) { repHadSurface = true; replacedItem(itemId); }
    if (styles.length === others.length && others.every((style, i) => style === styles[i])) {
      kept.push({ keep: itemId });
      continue;
    }
    changed = true;
    if (others.length) kept.push({ source: itemId, styles: others, name: materialText(item.attributes[2]) });
  }
  if (repHadSurface) replacedRep(id);
  if (!changed) return { keep: id };
  if (!kept.length) return null;
  return {
    source: id, context: liveContext ?? contextId,
    identifier: materialText(identifier), type: materialText(type), items: kept,
  };
}

function emitRetainedRepresentation(
  editor: StoreEditor, plan: RetainedRep, copied: (source: number, copy: number) => void,
): number {
  if ('keep' in plan) return plan.keep;
  const kept = plan.items.map(item => {
    if ('keep' in item) return ref(item.keep);
    const styles = item.styles.map(style => Array.isArray(style)
      ? ref(editor.addEntity('IfcPresentationStyleAssignment', [style.map(ref)]).expressId) : ref(style));
    const copy = editor.addEntity('IfcStyledItem', [null, styles, item.name]);
    copied(item.source, copy.expressId);
    return ref(copy.expressId);
  });
  const copy = editor.addEntity('IfcStyledRepresentation', [ref(plan.context), plan.identifier, plan.type, kept]);
  copied(plan.source, copy.expressId);
  return copy.expressId;
}

// IFC2X3 requires an assignment. Some IFC4 writers still wrap styles too.
function retainNonSurfaceStyle(
  read: ReadEntity, id: number, remember: (style: StyleEntity) => void,
): number | number[] | null {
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
  return others.length ? others : null;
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
