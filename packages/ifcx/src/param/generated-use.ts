/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { uuidV5 } from '@ifc-lite/encoding';
import type { ComposedNode } from '../types.js';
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

/** Whether the child comes from the parent's definition: by its path, or as a `use` the parent's record names. */
export function isGeneratedChild(parent: ComposedNode | undefined, name: string, childPath: string): boolean {
  if (!parent?.attributes.has(PARAM_REF)) return false;
  const uses = paramRecord(paramRecord(paramRecord(parent.attributes.get(PARAM_DERIVED))?.dependencies)?.uses) ?? {};
  return Object.hasOwn(uses, name.replaceAll('~', '/')) || hasGeneratedPath(parent.path, name, childPath);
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
