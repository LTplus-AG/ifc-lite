/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { uuidV5 } from '@ifc-lite/encoding';
import type { ComposedNode } from '../types.js';
import type { EmbeddedDefinition, EmbeddedDefinitionReader } from './embedded-definitions.js';
import { PARAM_BAKED, PARAM_DERIVED, PARAM_REF, paramRecord } from './inputs-hash.js';

/** uuidV5(URL namespace, 'urn:ifcx-param:identity:1'); pinned in baked-path.test.ts. */
export const IDENTITY_NAMESPACE = '6694cf7f-4e93-5e1a-b699-8a6a365d411b';
const USE_STEP = /^[A-Za-z][A-Za-z0-9_]*(?::[A-Za-z0-9_.-]{1,64})*$/;
const GENERATED_PATH = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Whether the path of a child is the one the parent's definition gives a child it generates under this name. */
function hasGeneratedPath(parentPath: string, name: string, childPath: string): boolean {
  if (!GENERATED_PATH.test(childPath) || !name.split('~').every(step => USE_STEP.test(step))) return false;
  return uuidV5(IDENTITY_NAMESPACE, `${parentPath}/${name.replaceAll(/[:~]/g, '/')}`) === childPath;
}

/**
 * Whether a child is made by a definition: its name is a `use` that the parent's record names, or it ends in the id of
 * an `element` op of the definition around it, or its path is the one that a child of this name is given.
 *
 * @param enclosing the definition of the parent, or of the nearest element above it that has one.
 */
export function isGeneratedChild(
  parent: ComposedNode, name: string, childPath: string, enclosing: EmbeddedDefinition | undefined, getDefinition: EmbeddedDefinitionReader,
): boolean {
  const uses = paramRecord(paramRecord(paramRecord(parent.attributes.get(PARAM_DERIVED))?.dependencies)?.uses) ?? {};
  if (Object.hasOwn(uses, name.replaceAll('~', '/')) || hasGeneratedPath(parent.path, name, childPath)) return true;
  // The steps before the last one name a use within the parent, whose definition then holds the op.
  const steps = name.split('~');
  const before = steps.slice(0, -1).join('/');
  let definition: EmbeddedDefinition | Error | undefined = enclosing;
  if (before) {
    const digest = Object.hasOwn(uses, before) ? uses[before] : undefined;
    definition = typeof digest === 'string' ? getDefinition(digest)?.document : undefined;
  }
  return !!definition && !(definition instanceof Error) && definition.elementOps.has(steps[steps.length - 1].split(':')[0]);
}

/** Identify shared-use edges by the spec's generated UUID, including unbaked children. */
export function generatedUseMembers(composed: ReadonlyMap<string, ComposedNode>): Set<string> {
  const members = new Set<string>();
  for (const parent of composed.values()) {
    if (!parent.attributes.has(PARAM_REF)) continue;
    for (const [name, child] of parent.children) {
      if (!child.attributes.has(PARAM_BAKED) && hasGeneratedPath(parent.path, name, child.path)) {
        members.add(parent.path);
        members.add(child.path);
      }
    }
  }
  return members;
}
