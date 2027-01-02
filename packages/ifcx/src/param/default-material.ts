/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ATTR, type ComposedNode } from '../types.js';
import type { EmbeddedDefinition } from './embedded-definitions.js';
import { parseBakedName } from './export-meshes.js';
import type { ExportMesh } from './export-scene-types.js';
import { definitionKeyOf, paramRecord } from './inputs-hash.js';

/** What the drawn solids of a body are made of (spec/hashes-records.md, Material partition). */
interface BodyMaterials {
  /** The material inputs that they name. */
  inputs: ReadonlySet<string>;
  /** Whether a merged child can bring in solids with materials of its own. */
  child: boolean;
}

/**
 * An operand is not drawn, and neither is an op with `emit: false` or what stands in one. A `place` or a `mirror` draws
 * what it names. A shared `use` and an `element` make a child with a body of its own.
 */
function drawnMaterials(ops: unknown): BodyMaterials {
  const byId = new Map<unknown, unknown>();
  const named = new Set<unknown>();
  const all = [ops];
  for (const value of all) {
    const op = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
    if (op.op === 'element') continue;
    if (op.id !== undefined) byId.set(op.id, op);
    if (Array.isArray(op.of)) for (const id of op.of) named.add(id);
    for (const member of Object.values(op)) all.push(member);
  }

  const inputs = new Set<string>();
  let child = false;
  const drawn = [ops];
  for (const value of drawn) {
    const op = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
    // No expression gives a material: it is a bare reference to an input.
    const material = paramRecord(op.material)?.args;
    if (op.op === 'element' || (op.op === 'use' && op.shared === true)) continue;
    if (op.op === 'use') child = true;
    else if (op.op === 'place' || op.op === 'mirror') {
      for (const id of Array.isArray(op.of) ? op.of : []) {
        drawn.push(byId.get(id));
        // Once is enough, and it may name itself.
        byId.delete(id);
      }
    } else if (Array.isArray(material)) inputs.add(String(material[0]));
    else for (const member of Object.values(op)) {
      const { emit, id } = paramRecord(member) ?? {};
      if (emit !== false && !named.has(id)) drawn.push(member);
    }
  }
  return { inputs, child };
}

const NONE: BodyMaterials = { inputs: new Set(), child: false };
const read = new WeakMap<EmbeddedDefinition, Map<string, BodyMaterials>>();

/** Reads a definition once, since thousands of instances can have the same. */
function bodyMaterials(definition: EmbeddedDefinition, view: string): BodyMaterials {
  let byView = read.get(definition);
  if (!byView) {
    byView = new Map();
    for (const entry of Array.isArray(definition.representations) ? definition.representations : []) {
      const { identifier, targetView = 'MODEL_VIEW', ops } = paramRecord(entry) ?? {};
      if (identifier === 'Body') byView.set(String(targetView), drawnMaterials(ops));
    }
    read.set(definition, byView);
  }
  return byView.get(view) ?? NONE;
}

/**
 * The material of a baked body, as far as its definition says it. A bake writes no `material` edge where the material is
 * the one of the default, so `material` is the node that the value of the input names, when that has the URI of the
 * default.
 *
 * @param inputs what the export reads as the inputs of the element.
 */
export function definedMaterial(
  bakedName: string, definition: EmbeddedDefinition | undefined, inputs: ReadonlyMap<string, unknown>, composed: ReadonlyMap<string, ComposedNode>,
): Pick<ExportMesh, 'material' | 'ownMaterial'> {
  const { identifier, view = 'MODEL_VIEW', part } = parseBakedName(bakedName) ?? {};
  if (identifier !== 'Body') return {};
  const { inputs: named, child } = definition ? bodyMaterials(definition, view) : NONE;
  // Only a solid with a material is in a part, so that holds without a definition too.
  if (part === undefined && child) return { ownMaterial: 'possible' };
  if (part === undefined && !named.size) return {};
  if (!definition || child) return { ownMaterial: 'stated' };
  // A part is named after its input. A body in one piece has the input of its solids.
  const input = part ?? (named.size === 1 ? [...named][0] : undefined);
  const node = input !== undefined && named.has(input)
    ? paramRecord(inputs.get(`ifcxparam::value::${definitionKeyOf(definition.id)}::${input}`))?.ref : undefined;
  const uri = input === undefined ? undefined : paramRecord(paramRecord(definition.inputs[input])?.default)?.uri;
  const isDefault = typeof node === 'string' && typeof uri === 'string' && paramRecord(composed.get(node)?.attributes.get(ATTR.MATERIAL))?.uri === uri;
  return { ownMaterial: 'stated', ...(isDefault && { material: node }) };
}
