/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which void relationships the demesher prune may strip. A simplified host
 * mesh already contains the cuts its source relationships describe, so only a
 * relationship that pending edits left as it was is redundant. One that was
 * moved to another host, or given another opening, carries the user's edit.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { effectiveSingleRef } from './effective-index-refs.js';

const VOIDS = 'IfcRelVoidsElement';

/**
 * Classify the source `IfcRelVoidsElement` `relId` (`attributes` are its
 * source values) against the products whose geometry was replaced.
 *
 * Returns `undefined` when the relationship must be left alone, otherwise the
 * opening to strip along with it (`null` when it names none). A relationship
 * kept because of a pending edit is reported in `warnings`.
 */
export function strippableOpening(
  view: MutablePropertyView | null,
  relId: number,
  attributes: readonly unknown[] | undefined,
  replacedHosts: { has(id: number): boolean },
  schema: string | undefined,
  warnings: string[],
): number | null | undefined {
  const sourceHost = sourceRef(attributes?.[4]);
  const sourceOpening = sourceRef(attributes?.[5]);
  const sourceHostReplaced = sourceHost !== undefined && replacedHosts.has(sourceHost);
  if (!view) return sourceHostReplaced ? sourceOpening ?? null : undefined;

  if (view.isDeleted?.(relId)) {
    // Deleting only the relationship keeps the opening. When both are deleted,
    // the opening's remaining geometry is still the sweep's to collect.
    return sourceHostReplaced && sourceOpening !== undefined && view.isDeleted(sourceOpening)
      ? sourceOpening
      : undefined;
  }
  const retype = view.getEntityTypeMutation?.(relId)?.newType;
  if (retype && retype.toUpperCase() !== VOIDS.toUpperCase()) return undefined;

  const host = effectiveSingleRef(view, relId, VOIDS, 'RelatingBuildingElement', sourceHost, undefined, schema);
  const opening = effectiveSingleRef(view, relId, VOIDS, 'RelatedOpeningElement', sourceOpening, undefined, schema);
  if (host === sourceHost && opening === sourceOpening) return sourceHostReplaced ? sourceOpening ?? null : undefined;

  if (sourceHostReplaced) {
    warnings.push(
      `${VOIDS} #${relId} has a pending edit and was kept; the simplified shape of #${sourceHost} `
      + 'may still contain the cut from before that edit',
    );
  }
  if (host !== undefined && opening !== undefined && replacedHosts.has(host)) {
    warnings.push(
      `${VOIDS} #${relId} has a pending edit and was kept; opening #${opening} still cuts the simplified shape of #${host}`,
    );
  }
  return undefined;
}

function sourceRef(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}
