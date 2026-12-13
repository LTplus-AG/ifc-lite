/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-component MergeOp emission for three-way merge, revert, and resolution application.
 */

import type { ComponentAttributes, ComponentKey, MergeOp } from './types.js';

/**
 * Ops that move one component from its ancestor value to the new value.
 *
 * The emitted node applies on top of the TARGET stack, where composition
 * is per-attribute LWW — setting the surviving attributes alone would
 * leave stale opinions (an attribute the candidate removed, or one ours
 * added inside a component being resolved to theirs) shining through.
 * Every key visible on the ancestor or ours side that `next` no longer
 * carries is therefore explicitly nulled.
 */
export function opsForComponentChange(
  path: string,
  componentKey: ComponentKey,
  ancestor: ComponentAttributes | undefined,
  next: ComponentAttributes | undefined,
  oursVisible?: ComponentAttributes
): MergeOp[] {
  if (componentKey.startsWith('child:')) {
    const name = componentKey.slice('child:'.length);
    if (next === undefined) return [{ op: 'remove-child', path, name }];
    return [{ op: 'set-child', path, name, child: String(next.child) }];
  }
  if (componentKey.startsWith('inherit:')) {
    const name = componentKey.slice('inherit:'.length);
    if (next === undefined) return [{ op: 'remove-inherit', path, name }];
    return [{ op: 'set-inherit', path, name, target: String(next.inherit) }];
  }
  if (next === undefined) {
    const nulled: ComponentAttributes = {};
    for (const attr of Object.keys(ancestor ?? {})) nulled[attr] = null;
    for (const attr of Object.keys(oursVisible ?? {})) nulled[attr] = null;
    return [{ op: 'tombstone-component', path, componentKey, attributes: nulled }];
  }
  const attributes: ComponentAttributes = {};
  for (const attr of Object.keys(ancestor ?? {})) {
    if (!(attr in next)) attributes[attr] = null;
  }
  for (const attr of Object.keys(oursVisible ?? {})) {
    if (!(attr in next)) attributes[attr] = null;
  }
  Object.assign(attributes, next);
  return [{ op: 'set-component', path, componentKey, attributes }];
}
