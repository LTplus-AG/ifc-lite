/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { linearDeterminant, reverseTriangles, type LinearMap } from '@ifc-lite/geometry/linear-map';

interface OrderedTemplate {
  indices: Uint32Array;
  /** From `DecodedInstancedShard.ownOrder`. */
  ownOrder?: boolean;
}

/** The reversed order of a template, made once and shared by its mirrored copies. */
const reversedOf = new WeakMap<OrderedTemplate, { from: Uint32Array; indices: Uint32Array }>();

/**
 * The indices of one occurrence of `template` under `linear`: the order the
 * engine gives that occurrence as a mesh of its own.
 *
 * A mirroring matrix turns every triangle over. Where the shard says that its
 * templates are in their own order, a mirrored copy therefore has them
 * reversed. A shard without that mark (stored by an earlier version) does not
 * say, and its copies keep the template's order.
 */
export function occurrenceIndices(template: OrderedTemplate, linear: LinearMap): Uint32Array {
  if (!template.ownOrder || !(linearDeterminant(linear) < 0)) return template.indices;
  let reversed = reversedOf.get(template);
  if (reversed?.from !== template.indices) {
    reversed = { from: template.indices, indices: reverseTriangles(template.indices.slice()) };
    reversedOf.set(template, reversed);
  }
  return reversed.indices;
}
