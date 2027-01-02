/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The way back after a click inside the Properties panel replaced the
 * selection (#14722): following a relationship, or picking one element of a
 * multi-selection. In memory only.
 *
 * The history belongs to the selection its last step produced. Selecting
 * anything by another route (3D, hierarchy, search) bumps
 * `selectionRevision`, which retires it.
 */

import { create } from 'zustand';
import { useViewerStore, type ViewerState } from '@/store';
import { entityRefToString, stringToEntityRef } from '@/store/entity-ref';
import { toGlobalIdFromModels } from '@/store/globalId';
import { resolveEntityRef } from '@/store/resolveEntityRef';
import type { CameraViewpoint, EntityRef } from '@/store/types';
import { getLegacySourceMutationView } from '@/sdk/adapters/model-compat';
import { dropDeferredSelectionFrame } from '../heldSelection';
import { effectiveSelectedClass } from './effectiveSelectedClass';

interface PriorSelection {
  primary: EntityRef;
  /** Members of a multi-selection; empty for a single element. */
  members: EntityRef[];
  /** What the 3D view highlighted, as refs: a later model may reuse a removed one's global ids. */
  highlighted: EntityRef[];
  /** The view to return to; null when the camera was on its way somewhere. */
  viewpoint: CameraViewpoint | null;
}

const MAX_STEPS = 50;

const useHistory = create<{ steps: PriorSelection[]; revision: number }>(() => ({ steps: [], revision: -1 }));

function isLive(state: ViewerState, ref: EntityRef): boolean {
  const model = state.models.get(ref.modelId);
  if (!model && ref.modelId !== 'legacy') return false;
  const store = model ? model.ifcDataStore : state.ifcDataStore;
  const view = model ? state.mutationViews.get(ref.modelId) : getLegacySourceMutationView(state);
  return effectiveSelectedClass(store, view, ref.expressId) !== null;
}

const sameRef = (a: EntityRef, b: EntityRef | null) => a.modelId === b?.modelId && a.expressId === b.expressId;

/** Whether restoring `step` would show something other than the current selection. */
function leadsSomewhere(state: ViewerState, step: PriorSelection): boolean {
  if (step.members.length === 0) return isLive(state, step.primary) && !sameRef(step.primary, state.selectedEntity);
  return step.members.some((ref) => !sameRef(ref, state.selectedEntity) && isLive(state, ref));
}

/** Index of the step the arrow returns to, or -1. */
function backIndex(state: ViewerState, { steps, revision }: { steps: PriorSelection[]; revision: number }): number {
  if (revision !== state.selectionRevision) return -1;
  let index = steps.length - 1;
  while (index >= 0 && !leadsSomewhere(state, steps[index])) index--;
  return index;
}

/** Run `select`, which replaces the selection, and remember what was selected before it. */
export function followSelection(select: () => void): void {
  const state = useViewerStore.getState();
  const history = useHistory.getState();
  const steps = history.revision === state.selectionRevision ? history.steps : [];
  const primary = state.selectedEntity;
  const prior: PriorSelection[] = primary ? [{
    primary,
    members: state.selectedEntitiesSet.size > 1 ? [...state.selectedEntitiesSet].map(stringToEntityRef) : [],
    highlighted: [...state.selectedEntityIds].map(resolveEntityRef),
    viewpoint: state.cameraCallbacks.isCameraTweening?.() ? null : state.cameraCallbacks.getViewpoint?.() ?? null,
  }] : [];
  select();
  useHistory.setState({
    steps: [...steps, ...prior].slice(-MAX_STEPS),
    revision: useViewerStore.getState().selectionRevision,
  });
}

function goBack(): void {
  const state = useViewerStore.getState();
  const history = useHistory.getState();
  const index = backIndex(state, history);
  if (index < 0) return;
  const step = history.steps[index];
  const members = step.members.filter((ref) => isLive(state, ref));
  const primary = isLive(state, step.primary) ? step.primary : members[members.length - 1];
  const toGlobalId = (ref: EntityRef) => toGlobalIdFromModels(state.models, ref.modelId, ref.expressId);
  const primaryId = toGlobalId(primary);
  const highlighted = step.highlighted.filter((ref) => isLive(state, ref)).map(toGlobalId);

  // The primary id goes last: the store takes the last id as the primary one.
  state.setSelectedEntityIds([...highlighted.filter((id) => id !== primaryId), primaryId]);
  state.setSelectedEntity(primary);
  useViewerStore.setState({ selectedEntitiesSet: new Set(members.map(entityRefToString)) });
  const revision = useViewerStore.getState().selectionRevision;
  useHistory.setState({ steps: history.steps.slice(0, index), revision });
  window.setTimeout(() => {
    const { cameraCallbacks: { applyViewpoint, frameSelection }, selectionRevision } = useViewerStore.getState();
    if (selectionRevision !== revision) return; // Something else was selected meanwhile.
    if (step.viewpoint && applyViewpoint) {
      // A step followed just before going back frames on its own timer, so it can have queued its frame since.
      dropDeferredSelectionFrame();
      applyViewpoint(step.viewpoint, true);
    } else frameSelection?.();
  }, 50);
}

/** Returns to the previous selection, or null when there is none to return to. */
export function useSelectionBack(): (() => void) | null {
  const history = useHistory();
  // `mutationVersion`: deleting an element edits its model's view in place.
  useViewerStore((s) => s.mutationVersion);
  const available = useViewerStore((s) => backIndex(s, history) >= 0);
  return available ? goBack : null;
}
