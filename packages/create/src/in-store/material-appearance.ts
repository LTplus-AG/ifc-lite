/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { serializeStepValue } from '@ifc-lite/export';
import { stepString } from '@ifc-lite/data';
import type { IfcAttributeValue, StoreEditor } from '@ifc-lite/mutations';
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
    throw new Error('setMaterialColorInStore: expected a reference list. Use a positional array for material styles.');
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
  replace?: { existing: Definition; read: ReadEntity },
) {
  let previous: SurfaceAppearance | undefined;
  const representations: string[] = [];
  const existing = replace?.existing;
  if (replace) {
    const { read } = replace;
    const remember = (style: StyleEntity) => { previous ??= surfaceAppearance(read, style); };
    for (const id of replace.existing.representations) {
      const retained = withoutSurfaceStyles(editor, read, id, contextId, remember);
      if (retained !== null) representations.push(ref(retained));
    }
  }
  // A material name such as '#42' must stay text, not become a reference.
  const { styleRefId, surfaceStyleId } = emitSurfaceStyle(editor, schema, color, name === undefined ? undefined : stepString(name), previous);
  const item = editor.addEntity('IfcStyledItem', [null, [ref(styleRefId)], null]);
  const representation = editor.addEntity('IfcStyledRepresentation', [ref(contextId), 'Style', 'Material', [ref(item.expressId)]]);
  representations.unshift(ref(representation.expressId));
  if (existing) {
    editor.setPositionalAttribute(existing.id, 2, representations);
    return { definitionRepresentationId: existing.id, surfaceStyleId };
  }
  const definition = editor.addEntity('IfcMaterialDefinitionRepresentation', [null, null, representations, ref(materialId)]);
  return { definitionRepresentationId: definition.expressId, surfaceStyleId };
}

/** Copy only mixed branches. Never mutate or delete potentially shared source records. */
function withoutSurfaceStyles(
  editor: StoreEditor, read: ReadEntity, id: number, contextId: number, remember: (style: StyleEntity) => void,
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
  for (const itemId of materialRefs(items)) {
    const item = read(itemId);
    if (!item) { changed = true; continue; }
    if (item.type.toUpperCase() !== 'IFCSTYLEDITEM' || asRef(item.attributes[0]) !== null) {
      kept.push(ref(itemId));
      continue;
    }
    const styles = materialRefs(item.attributes[1]);
    const others = styles.map(style => retainNonSurfaceStyle(editor, read, style, remember)).filter(style => style !== null);
    if (styles.length === others.length && styles.every((style, i) => style === others[i])) {
      kept.push(ref(itemId));
      continue;
    }
    changed = true;
    if (others.length) {
      const copy = editor.addEntity('IfcStyledItem', [null, others.map(ref), materialText(item.attributes[2])]);
      kept.push(ref(copy.expressId));
    }
  }
  if (!changed) return id;
  if (!kept.length) return null;
  return editor.addEntity('IfcStyledRepresentation', [
    ref(liveContext ?? contextId), materialText(identifier), materialText(type), kept,
  ]).expressId;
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

// STEP parses a SELECT as [type, value] or a numeric reference. The editor
// writes a typed token or '#id', including on a second edit before export.
function renderingSelect(read: ReadEntity, value: unknown): IfcAttributeValue {
  if (Array.isArray(value) && typeof value[0] === 'string' && typeof value[1] === 'number') {
    return { typed: { type: value[0], value: value[1] } };
  }
  if (value && typeof value === 'object' && 'typed' in value) return value as IfcAttributeValue;
  const id = asRef(value);
  return id !== null && read(id) ? ref(id) : null;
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
      appearance.rendering = attrs.slice(2, 8).map(value => renderingSelect(read, value));
      appearance.rendering.push(label(attrs[8]) ?? '.NOTDEFINED.');
    }
    return appearance;
  }
  return undefined;
}
