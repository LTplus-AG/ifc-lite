/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { modelUnavailable } from '@/store/mutation-permission';
import { editRefusalError } from '@/lib/edit-refusals';
import { RefusalError, type Refusal } from '@/lib/refusal';
import { readStoreyInventory, readTopAttachment, setTopConstraintInStore, type TopConstraint } from '@ifc-lite/create';
import { PropertyValueType } from '@ifc-lite/data';
import { noteSentTogether } from '@/lib/collab/sent-edits';
import { useViewerStore } from '@/store';
import { modelEditTarget, recordModellingEdit } from '@/store/slices/mutation-modelling-records';
import { modelStoreys, storeyAbove, storeyRise } from '@/lib/commands/modeling/workspace-storeys';
import { effectiveStoreyId } from '@/lib/effective-storey';
import { commitElementSize } from '@/lib/element-size-commit';
import { runInspectorEdit } from './inspector-edits';

export function attachWallTop(modelId: string, wallId: number, constraint: TopConstraint, onError?: (refused: Refusal) => void): boolean {
  return runInspectorEdit(modelId, tx => {
    const remesh = recordModellingEdit(useViewerStore, modelId, (_methods, draft) => {
      const store = tx.store.models.get(modelId)?.ifcDataStore;
      if (!store) throw new RefusalError(modelUnavailable(modelId));
      return setTopConstraintInStore(store, draft, wallId, constraint).remesh;
    }, tx.batchId);
    // Native graph publication covers geometry. Attachment properties are
    // overlay mutations and use the same property mirror as inspector fields.
    const view = useViewerStore.getState().mutationViews.get(modelId);
    noteSentTogether(() => {
      for (const name of ['TopConstraint', 'TopBinding']) {
        const value = view?.getPropertyValue(wallId, 'IfcLite_StoreyAttachment', name);
        if (value !== undefined && value !== null) tx.store.mirrorPropertyEdit(modelId, wallId, 'IfcLite_StoreyAttachment', name, value, PropertyValueType.Label);
      }
    });
    return remesh;
  }, onError);
}

/** Endpoints are in the home storey's frame, in metres. */
export function wallOffsets(modelId: string, wallId: number) {
  const s = useViewerStore.getState(), target = modelEditTarget(s, modelId);
  const wall = s.readWallEndpoints(modelId, wallId);
  if (!target || !wall) return null;
  const levels = modelStoreys(s, modelId);
  const home = levels.find(level => level.expressId === effectiveStoreyId(target.dataStore, target.view, wallId));
  const attachment = readTopAttachment(readStoreyInventory(target.dataStore, target.view), wallId);
  const above = attachment?.binding === 'relative' && home
    ? storeyAbove(levels, home)
    : levels.find(level => level.expressId === attachment?.targetStoreyId);
  const top = attachment?.kind === 'storey' && above && home
    ? wall.start[2] + wall.height - storeyRise(home, above) : null;
  return { base: wall.start[2], top, attached: !!attachment, wall };
}

export function setWallOffset(modelId: string, wallId: number, kind: 'top' | 'base', value: number, onError?: (refused: Refusal) => void): boolean {
  return runInspectorEdit(modelId, tx => {
    if (!Number.isFinite(value)) throw editRefusalError('editRefusal.finiteOffset');
    const offsets = wallOffsets(modelId, wallId);
    if (!offsets || kind === 'top' && offsets.top === null) throw editRefusalError('editRefusal.storeyTopRequired');
    const delta = value - (kind === 'top' ? offsets.top! : offsets.base);
    const height = offsets.wall.height + (kind === 'top' ? delta : offsets.attached ? -delta : 0);
    if (height < 0.1) throw editRefusalError('editRefusal.wallMinHeight', { height: '0.1' });
    // Keep the attachment; unlike typing Height, this edits its implicit offset.
    const sized = commitElementSize(useViewerStore, modelId, wallId, { kind: 'wall', height });
    if (!sized.ok) throw new RefusalError(sized);
    if (kind === 'base') {
      const moved = tx.store.translateEntity(modelId, wallId, [0, 0, delta], tx.batchId);
      if (!moved.ok) throw new RefusalError(moved);
    }
    return [wallId, ...sized.remesh];
  }, onError);
}
