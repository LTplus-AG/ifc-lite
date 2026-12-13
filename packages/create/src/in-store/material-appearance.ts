/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { effectiveReferencers, serializeStepValue } from '@ifc-lite/export/step-records';
import { stepString } from '@ifc-lite/data';
import { iterateEffectiveEntityIds, type IfcAttributeValue, type StoreEditor } from '@ifc-lite/mutations';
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
  const copies = new Map<number, number[]>();
  const copiedItems = new Set<number>();
  const copied = (source: number, copy: number, isItem = false) => {
    const ids = copies.get(source);
    if (ids) ids.push(copy);
    else copies.set(source, [copy]);
    if (isItem) copiedItems.add(copy);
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
  const item = editor.addEntity('IfcStyledItem', [null, [ref(styleRefId)], null]);
  const representation = editor.addEntity('IfcStyledRepresentation', [ref(contextId), 'Style', 'Material', [ref(item.expressId)]]);
  representations.unshift(ref(representation.expressId));
  if (existing && replace) {
    editor.setPositionalAttribute(existing.id, 2, representations);
    for (const id of replacedReps) copied(id, representation.expressId);
    for (const id of replacedItems) copied(id, item.expressId, true);
    reconcileLayerMembership(
      editor, schema, replace.store, replace.read, existing.representations, copies, copiedItems,
    );
    return { definitionRepresentationId: existing.id, surfaceStyleId };
  }
  const definition = editor.addEntity('IfcMaterialDefinitionRepresentation', [null, null, representations, ref(materialId)]);
  return { definitionRepresentationId: definition.expressId, surfaceStyleId };
}

// Carry layer membership from replaced representations/items to their copies
// and detach records that no non-layer entity references anymore.
function reconcileLayerMembership(
  editor: StoreEditor, schema: string, store: IfcDataStore, read: ReadEntity,
  oldReps: readonly number[], copies: Map<number, number[]>, copiedItems: ReadonlySet<number>,
): void {
  const view = editor.getMutationView();
  const layers: { expressId: number; assigned: number[] }[] = [];
  const layerIds = new Set<number>();
  for (const type of ['IfcPresentationLayerAssignment', 'IfcPresentationLayerWithStyle']) {
    for (const { expressId } of iterateEffectiveEntityIds(store, view, [type])) {
      layerIds.add(expressId);
      layers.push({ expressId, assigned: refList(read(expressId)?.attributes[2]) });
    }
  }
  if (!layers.length) return;
  const candidates = new Set<number>(copies.keys());
  for (const repId of oldReps) {
    candidates.add(repId);
    const rep = read(repId);
    if (rep?.type.toUpperCase() === 'IFCSTYLEDREPRESENTATION') {
      for (const itemId of refList(rep.attributes[3])) candidates.add(itemId);
    }
  }
  if (layers.every(layer => !layer.assigned.some(id => candidates.has(id)))) return;
  if (schema.toUpperCase() !== 'IFC2X3') {
    const itemLayers = new Map<number, Set<number>>();
    for (const layer of layers) {
      for (const id of layer.assigned) {
        for (const copy of copies.get(id) ?? []) {
          if (!copiedItems.has(copy)) continue;
          let target = itemLayers.get(copy);
          if (!target) itemLayers.set(copy, target = new Set());
          target.add(layer.expressId);
        }
      }
    }
    for (const target of itemLayers.values()) {
      if (target.size > 1) {
        const ids = [...target].map(ref).join(', ');
        throw new Error(
          `setMaterialColorInStore: replaced styled items belong to multiple presentation layers (${ids}); `
          + `IfcRepresentationItem permits at most one layer assignment in ${schema}`,
        );
      }
    }
  }
  const incoming = effectiveReferencers(store, view);
  const detachedReps = new Set<number>();
  const detached = new Set<number>();
  for (const repId of new Set(oldReps)) {
    if (!read(repId)) continue;
    if (incoming(repId).every(parent => layerIds.has(parent))) {
      detachedReps.add(repId);
      detached.add(repId);
    }
  }
  for (const repId of detachedReps) {
    const rep = read(repId);
    if (rep?.type.toUpperCase() !== 'IFCSTYLEDREPRESENTATION') continue;
    for (const itemId of refList(rep.attributes[3])) {
      if (!read(itemId)) continue;
      if (incoming(itemId).every(parent => layerIds.has(parent) || detachedReps.has(parent))) {
        detached.add(itemId);
      }
    }
  }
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
    if (next.length) editor.setPositionalAttribute(expressId, 2, next.map(ref));
    else editor.removeEntity(expressId);
  }
}

/** Copy only mixed branches. Never mutate or delete potentially shared source records. */
function withoutSurfaceStyles(
  editor: StoreEditor, read: ReadEntity, id: number, contextId: number, remember: (style: StyleEntity) => void,
  copied: (source: number, copy: number, isItem?: boolean) => void,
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
      copied(itemId, copy.expressId, true);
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
      appearance.rendering = [
        renderingSelect(read, attrs[2], true),
        renderingSelect(read, attrs[3], true),
        renderingSelect(read, attrs[4], true),
        renderingSelect(read, attrs[5], true),
        renderingSelect(read, attrs[6], true),
        renderingSelect(read, attrs[7], false),
        label(attrs[8]) ?? '.NOTDEFINED.',
      ];
    }
    return appearance;
  }
  return undefined;
}
