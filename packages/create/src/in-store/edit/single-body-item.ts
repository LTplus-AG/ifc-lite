/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single-item `Body` representation lookup shared by the slab, wall, and linear
 * element edit readers (#15605). Refuses multi-item `Body.Items` lists and
 * multiple `Body` representations instead of silently operating on `Items[0]`.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { asExpressIdRef, readAttributes } from './placement-core.js';

/**
 * Resolve the unique `Body` representation's sole item expressId from a
 * product's `Representation` (`IfcProductDefinitionShape`) id.
 *
 * Returns `null` when the shape has no readable representations, when more than
 * one representation is tagged `'Body'`, when no representation is tagged
 * `'Body'` among multiple representations, or when the chosen representation's
 * `Items` list does not contain exactly one readable item.
 */
export function readSingleBodyItemId(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor,
  productShapeId: number,
): number | null {
  const productShapeAttrs = readAttributes(dataStore, view, editor, productShapeId);
  if (!productShapeAttrs) return null;
  const reps = productShapeAttrs[2];
  if (!Array.isArray(reps) || reps.length === 0) return null;

  const repIds: number[] = [];
  for (const raw of reps) {
    const id = asExpressIdRef(raw);
    if (id === null) return null;
    repIds.push(id);
  }

  let bodyRepAttrs: unknown[] | null = null;
  let bodyCount = 0;
  let firstRepAttrs: unknown[] | null = null;
  for (let i = 0; i < repIds.length; i++) {
    const attrs = readAttributes(dataStore, view, editor, repIds[i]);
    if (!attrs) return null;
    if (i === 0) firstRepAttrs = attrs;
    if (attrs[1] === 'Body') {
      bodyCount++;
      if (bodyCount > 1) return null;
      bodyRepAttrs = attrs;
    }
  }

  const shapeRepAttrs = bodyCount === 1 ? bodyRepAttrs : repIds.length === 1 ? firstRepAttrs : null;
  if (!shapeRepAttrs) return null;
  const items = shapeRepAttrs[3];
  if (!Array.isArray(items) || items.length !== 1) return null;
  return asExpressIdRef(items[0]);
}
