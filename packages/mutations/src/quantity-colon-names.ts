/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { historyForEntity } from './indexed-mutation-history.js';
import { elementAnswers } from './overlay-change-tracker.js';
import type { QuantityOverlayContext } from './quantity-overlay-ops.js';

const colon = (name: unknown): boolean => typeof name === 'string' && name.includes(':');
const memberHasColon = (members: unknown): boolean => Array.isArray(members) && members.some((member: { name?: unknown } | null) => colon(member?.name));

/**
 * Whether a quantity set or quantity of the element has a ":" in its name. A
 * row's key joins both names with ":", so such a row can belong to two sets:
 * `Q` with `Part:Net` and `Q:Part` with `Net`. These elements keep the
 * behaviour from before #14826 and #14827 until each row has its own key
 * (#14841). The journal counts too: an undo can bring back a row whose names
 * are gone.
 */
export function hasColonName(ctx: QuantityOverlayContext, entityId: number, ...names: string[]): boolean {
  if (names.some(colon)
    || ctx.getBaseQuantitiesForEntity(entityId).some(set => colon(set.name) || memberHasColon(set.quantities))) return true;
  const answers = elementAnswers(ctx.view);
  let answer = answers.get(entityId);
  if (answer === undefined) answers.set(entityId, answer = editsHaveColon(ctx, entityId));
  return answer;
}

/** @internal Reads every row and journal record of the element, so its answer is remembered until the element changes. */
export function editsHaveColon(ctx: Pick<QuantityOverlayContext, 'quantityKeysByEntity' | 'mutationHistory'>, entityId: number): boolean {
  for (const key of ctx.quantityKeysByEntity.get(entityId) ?? []) if (key.split(':').length > 3) return true;
  return historyForEntity(ctx.mutationHistory, entityId).some(row => row.type.includes('QUANTITY')
    && (colon(row.psetName) || colon(row.propName) || memberHasColon(row.newValue)));
}

/**
 * Call it right before a quantity is written or deleted, and its result right
 * after. The change drops the remembered answer, but touches no row with
 * another name, so the answer still holds unless one of its own names has a
 * ":". Without this, each of many writes would read all the ones before it.
 */
export function colonAnswerKeeper(ctx: QuantityOverlayContext, entityId: number, ...names: string[]): () => void {
  const answer = elementAnswers(ctx.view).get(entityId);
  return answer === undefined || names.some(colon) ? () => {} : () => { elementAnswers(ctx.view).set(entityId, answer); };
}
