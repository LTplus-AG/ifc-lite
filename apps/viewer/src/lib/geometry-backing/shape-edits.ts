/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether a model was edited in a way that can change what is drawn, since a file of it was started (#14770).
 *
 * In a shared session the property edits of other people arrive all the time. They change no shape, so they must not
 * refuse a file. Everything that is not on the lists below counts as a change of shape: a new kind of edit refuses a
 * file until someone decides here that it cannot change what is drawn.
 */

import { MutablePropertyView, snapshotOverlay, type MutationType, type OverlaySnapshotV1 } from '@ifc-lite/mutations';
import type { ViewerState } from '@/store';

/** The kinds of edit that change no shape. SESSION_EDIT is local history only. */
const SHAPELESS_KINDS: ReadonlySet<MutationType> = new Set([
  'CREATE_PROPERTY', 'UPDATE_PROPERTY', 'DELETE_PROPERTY', 'CREATE_PROPERTY_SET', 'DELETE_PROPERTY_SET', 'DETACH_PROPERTY_SET',
  'CREATE_QUANTITY', 'UPDATE_QUANTITY', 'DELETE_QUANTITY', 'DELETE_QUANTITY_SET', 'DETACH_QUANTITY_SET', 'SESSION_EDIT',
]);
/** Where the edit state keeps those. It is compared too, because an undo leaves no record of its own in the journal. */
const SHAPELESS_STATE: ReadonlySet<string> = new Set<keyof OverlaySnapshotV1['state']>(
  ['properties', 'quantities', 'createdSets', 'deletedSets', 'detachedSets']);
/** The attributes that change no shape, and where every entity with a GlobalId has them. */
const SHAPELESS_ATTRIBUTES: ReadonlySet<string> = new Set(['Name', 'Description']);
const SHAPELESS_POSITIONS: ReadonlySet<number> = new Set([2, 3]);

type State = Pick<ViewerState, 'getMutationView' | 'models'>;

/** The edits of a model at one moment, for {@link shapesEditedSince}. */
export interface EditsThen {
  view: MutablePropertyView | undefined;
  revision: number;
  /** A copy: the edits go on in the view. Undefined when there were none. */
  readonly copy: MutablePropertyView | undefined;
  key?: string;
}

export function editsNow(state: State, modelId: string): EditsThen {
  const view = state.getMutationView(modelId) ?? undefined;
  return { view, revision: view?.getMutationRevision() ?? 0, copy: view?.snapshotForInspection() };
}

/** Everything in the edits that can change a shape, as text. */
function shapeKey(state: State, modelId: string, view = new MutablePropertyView(null, modelId)): string {
  const entities = state.models.get(modelId)?.ifcDataStore?.entities;
  const shapeless = (entityId: number, attribute: string | number) => typeof attribute === 'string' ? SHAPELESS_ATTRIBUTES.has(attribute)
    : SHAPELESS_POSITIONS.has(attribute) && Boolean(entities?.getGlobalId(entityId));
  // The hash names the source a stored snapshot belongs to; this one is only compared.
  const { state: edits, journal }: OverlaySnapshotV1 = JSON.parse(snapshotOverlay(view, { sourceContentHash: '0'.repeat(64) }));
  return JSON.stringify([
    Object.entries({
      ...edits,
      attributes: edits.attributes.filter(([entityId, name]) => !shapeless(entityId, name)),
      positional: edits.positional.filter(([entityId, index]) => !shapeless(entityId, index)),
    }).filter(([section]) => !SHAPELESS_STATE.has(section)),
    journal.filter(({ type, entityId, attributeName = '' }) => !SHAPELESS_KINDS.has(type)
      // A positional edit is recorded as `@index`.
      && !(type === 'UPDATE_ATTRIBUTE' && shapeless(entityId, attributeName))
      && !(type === 'UPDATE_POSITIONAL_ATTRIBUTE' && shapeless(entityId, Number(attributeName.slice(1))))).map(({ id }) => id),
  ]);
}

/**
 * Whether an edit since `then` can have changed a shape. An edit is known here before its shape is drawn: a deleted
 * element of a reopened model changes nothing else, and a new shape can still be on its way from the mesher.
 */
export function shapesEditedSince(then: EditsThen, state: State, modelId: string): boolean {
  const view = state.getMutationView(modelId) ?? undefined, revision = view?.getMutationRevision() ?? 0;
  if (view === then.view && revision === then.revision) return false;
  try {
    then.key ??= shapeKey(state, modelId, then.copy);
    if (shapeKey(state, modelId, view) !== then.key) return true;
  } catch (error) {
    console.warn('[ifc-lite] the edits could not be compared, so the file is refused', error);
    return true;
  }
  then.view = view; // no need to compare these edits again
  then.revision = revision;
  return false;
}
