/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { serializeStepValue } from '@ifc-lite/export/step-records';
import { stepString } from '@ifc-lite/data';
import { type IfcAttributeValue, type StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { emitSurfaceStyle, type SurfaceAppearance, type SurfaceStyleColor } from './_emit-helpers.js';
import {
  appearanceKey, assertWritableSourceRecord, groupReplacedItems, groupReplacedRepresentations, indexMemberLayers,
  mergeSurfaceAppearance, prepareLayerReconciliation, readPresentationLayers, reconcileLayerMembership,
  type ReadEntity, type ReplacedItem, type ReplacedItemGroup, type ReplacedRep, type ReplacedRepGroup, type RetainedItem, type RetainedRep,
} from './material-appearance-layers.js';
import { asRef, refList, type StyleEntity } from './style-entity-reader.js';

export type { ReadEntity };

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
  const representations: string[] = [];
  const existing = replace?.existing;
  if (existing && replace) assertWritableSourceRecord(replace.store, editor, existing.id, schema);
  const copies = new Map<number, number[]>();
  const copied = (source: number, copy: number) => {
    const ids = copies.get(source);
    if (!ids) copies.set(source, [copy]);
    else if (!ids.includes(copy)) ids.push(copy);
  };
  const replacedReps: ReplacedRep[] = [];
  const retainedPlans: RetainedRep[] = [];
  if (replace) {
    for (const id of replace.existing.representations) {
      const plan = planWithoutSurfaceStyles(replace.read, id, contextId, rep => replacedReps.push(rep));
      if (plan !== null) retainedPlans.push(plan);
    }
  }
  const layers = replace ? readPresentationLayers(replace.store, editor.getMutationView(), replace.read) : [];
  const memberLayers = indexMemberLayers(layers);
  const replacedRepIds = replacedReps.map(rep => rep.id);
  const replacedItemIds = replacedReps.flatMap(rep => rep.items.map(item => item.id));
  const detached = existing && replace
    ? prepareLayerReconciliation(editor, replace.store, replace.read, schema, layers, existing.id, existing.representations, retainedPlans, replacedRepIds, replacedItemIds)
    : new Set<number>();
  for (const plan of retainedPlans) representations.push(ref(emitRetainedRepresentation(editor, plan, copied)));
  // A material name such as '#42' must stay text, not become a reference.
  const styleName = name === undefined ? undefined : stepString(name);
  const repGroups = groupReplacedRepresentations(replacedReps, memberLayers, color);
  const replacementSpecs: ReplacedRepGroup[] = repGroups.length
    ? repGroups
    : [{ context: contextId, reps: [], items: [] }];
  const emittedStyles = new Map<string, { styleRefId: number; surfaceStyleId: number }>();
  const emittedItems = new Map<string, number>();
  let surfaceStyleId = 0;
  const replacementRefs: string[] = [];
  for (const group of replacementSpecs) {
    const itemGroups = groupReplacedItems(group.items, memberLayers, color);
    const itemSpecs: ReplacedItemGroup[] = itemGroups.length
      ? itemGroups
      : [{ key: `|${appearanceKey(undefined, color)}`, ids: [] }];
    const items = itemSpecs.map(itemGroup => {
      let itemId = emittedItems.get(itemGroup.key);
      if (itemId === undefined) {
        const key = appearanceKey(itemGroup.appearance, color);
        let emitted = emittedStyles.get(key);
        if (!emitted) {
          emitted = emitSurfaceStyle(editor, schema, color, styleName, itemGroup.appearance);
          emittedStyles.set(key, emitted);
          if (surfaceStyleId === 0) surfaceStyleId = emitted.surfaceStyleId;
        }
        itemId = editor.addEntity('IfcStyledItem', [null, [ref(emitted.styleRefId)], null]).expressId;
        emittedItems.set(itemGroup.key, itemId);
      }
      for (const id of itemGroup.ids) copied(id, itemId);
      return itemId;
    });
    const representation = editor.addEntity('IfcStyledRepresentation', [ref(group.context), 'Style', 'Material', items.map(ref)]);
    for (const id of group.reps) copied(id, representation.expressId);
    replacementRefs.push(ref(representation.expressId));
  }
  representations.unshift(...replacementRefs);
  if (existing && replace) {
    editor.setPositionalAttribute(existing.id, 2, representations);
    const removedSourceLayerIds = reconcileLayerMembership(
      editor, layers, detached, copies,
    );
    return { definitionRepresentationId: existing.id, surfaceStyleId, ...(removedSourceLayerIds.length && { removedSourceLayerIds }) };
  }
  const definition = editor.addEntity('IfcMaterialDefinitionRepresentation', [null, null, representations, ref(materialId)]);
  return { definitionRepresentationId: definition.expressId, surfaceStyleId };
}

/** Plan retained branches read-only so writability checks can run before any write. */
function planWithoutSurfaceStyles(
  read: ReadEntity, id: number, contextId: number, replacedRep: (rep: ReplacedRep) => void,
): RetainedRep | null {
  const rep = read(id);
  if (!rep) return null;
  if (rep.type.toUpperCase() !== 'IFCSTYLEDREPRESENTATION') return { keep: id };
  const [context, identifier, type, items] = rep.attributes;
  // A deleted context must not be kept; the copy falls back to the live body context.
  const own = asRef(context);
  const liveContext = own !== null && read(own) ? own : null;
  const effectiveContext = liveContext ?? contextId;
  const kept: RetainedItem[] = [];
  let changed = liveContext === null;
  const repReplacedItems: ReplacedItem[] = [];
  for (const itemId of materialRefs(items)) {
    const item = read(itemId);
    if (!item) { changed = true; continue; }
    if (item.type.toUpperCase() !== 'IFCSTYLEDITEM' || asRef(item.attributes[0]) !== null) {
      kept.push({ keep: itemId });
      continue;
    }
    const styles = materialRefs(item.attributes[1]);
    let itemHadSurface = false;
    let itemAppearance: SurfaceAppearance | undefined;
    const remember = (style: StyleEntity) => {
      itemHadSurface = true;
      if (itemAppearance !== undefined && itemAppearance.transparency !== undefined) return;
      itemAppearance = mergeSurfaceAppearance(itemAppearance, surfaceAppearance(read, style));
    };
    const others = styles
      .map(style => retainNonSurfaceStyle(read, style, remember))
      .filter(style => style !== null);
    if (itemHadSurface) {
      repReplacedItems.push({ id: itemId, ...(itemAppearance !== undefined && { appearance: itemAppearance }) });
    }
    if (styles.length === others.length && others.every((style, i) => style === styles[i])) {
      kept.push({ keep: itemId });
      continue;
    }
    changed = true;
    if (others.length) kept.push({ source: itemId, styles: others, name: materialText(item.attributes[2]) });
  }
  if (repReplacedItems.length) {
    replacedRep({ id, context: effectiveContext, items: repReplacedItems });
  }
  if (!changed) return { keep: id };
  if (!kept.length) return null;
  return {
    source: id, context: effectiveContext,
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

function surfaceAppearance(read: ReadEntity, style: StyleEntity): SurfaceAppearance {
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
  return { side, transparency: undefined };
}
