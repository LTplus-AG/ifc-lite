/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Slices that call into OTHER slices through the combined `get()` (the
 * cross-slice views, `crossSliceViews.ts`) must reach the real member. Each
 * slice is built alone in a real vanilla store next to spies standing in for
 * the slice that owns the member. These pin the casts removed in the #13379
 * cleanup.
 */

import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from 'zustand/vanilla';
import { createAnnotationsSlice, type Annotation, type AnnotationsSlice } from './annotationsSlice.js';
import type { CollabBridgeView, MeasureGestureView, SectionVisibilityView, WorkspaceView } from './crossSliceViews.js';
import { createSectionSlice, type SectionSlice } from './sectionSlice.js';
import { createUISlice, type UICrossSliceState, type UISlice } from './uiSlice.js';

describe('cross-slice views', () => {
  it('section: every action that puts a cut on screen shows the section', () => {
    const setSectionVisible = mock.fn((_visible: boolean) => {});
    const store = createStore<SectionSlice & SectionVisibilityView>()((set, get, api) => ({
      ...createSectionSlice(set, get, api),
      setSectionVisible,
    }));
    store.getState().setSectionPlaneEnabled(true);
    assert.deepEqual(setSectionVisible.mock.calls.map((c) => c.arguments), [[true]]);
    assert.ok(store.getState().duplicateSectionPlane(store.getState().sectionPlane.id));
    assert.deepEqual(setSectionVisible.mock.calls.map((c) => c.arguments), [[true], [true]]);
  });

  it('annotations: a committed pin carries the collab identity and is mirrored; a removal is mirrored', () => {
    const mirrorAnnotationUpsert = mock.fn((_annotation: Annotation) => {});
    const mirrorAnnotationDelete = mock.fn((_id: string) => {});
    const store = createStore<AnnotationsSlice & CollabBridgeView>()((set, get, api) => ({
      ...createAnnotationsSlice(set, get, api),
      collabIdentity: { id: 'peer-1', name: 'Ada', color: '#123456' },
      mirrorAnnotationUpsert,
      mirrorAnnotationDelete,
    }));
    store.getState().beginDraft({ x: 1, y: 2, z: 3 }, 7, 'model-a');
    const id = store.getState().commitDraft('check this beam');
    assert.ok(id);
    assert.equal(mirrorAnnotationUpsert.mock.callCount(), 1);
    const [mirrored] = mirrorAnnotationUpsert.mock.calls[0].arguments;
    assert.equal(mirrored.id, id);
    assert.equal(mirrored.authorId, 'peer-1');
    assert.equal(mirrored.authorName, 'Ada');
    store.getState().removeAnnotation(id);
    assert.deepEqual(mirrorAnnotationDelete.mock.calls.map((c) => c.arguments), [[id]]);
  });

  it('ui: crossing into or out of Measure resets the measure gesture; edit mode enters the Model workspace', () => {
    const resetMeasureGesture = mock.fn(() => {});
    const enterModelWorkspace = mock.fn(() => true);
    const store = createStore<UISlice & UICrossSliceState & WorkspaceView & MeasureGestureView>()((set, get, api) => ({
      ...createUISlice(set, get, api),
      models: new Map(),
      geometryResult: null,
      cesiumPlacementEditMode: false,
      cesiumPlacementDraftModelId: null,
      cesiumPlacementDraft: null,
      resetMeasureGesture,
      canCollabEdit: () => true,
      workspaceMode: 'view',
      enterModelWorkspace,
      exitModelWorkspace: () => {},
    }));
    store.getState().setActiveTool('measure');
    store.getState().setActiveTool('select');
    assert.equal(resetMeasureGesture.mock.callCount(), 2);
    store.getState().setEditEnabled(true);
    assert.equal(enterModelWorkspace.mock.callCount(), 1);
  });
});
