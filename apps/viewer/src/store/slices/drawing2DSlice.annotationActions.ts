/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Annotation-tool actions of the 2D drawing slice: the active annotation
 * tool, polygon areas, tags, text boxes, revision clouds, selection /
 * delete / move, and the bulk clear. Spread into
 * `createDrawing2DSlice` the same way `createDxfUnderlayActions` and
 * `createDimension2DActions` are.
 */

import type { StateCreator } from 'zustand';
import { isDegenerateArea, isDegenerateCloud } from './drawing2DDegenerateGuards';
import { getDefaultDimension2DState, moveDimension2D } from './drawing2DDimensions';
import type {
  CloudAnnotation2D,
  Drawing2DSlice,
  Drawing2DState,
  PolygonArea2DResult,
} from './drawing2DSlice.types';

type Annotation2DActions = Pick<Drawing2DSlice,
  | 'setAnnotation2DActiveTool'
  | 'setAnnotation2DCursorPos'
  | 'addPolygonArea2DPoint'
  | 'completePolygonArea2D'
  | 'cancelPolygonArea2D'
  | 'removePolygonArea2DResult'
  | 'clearPolygonArea2DResults'
  | 'addTagAnnotation2D'
  | 'updateTagAnnotation2D'
  | 'addTextAnnotation2D'
  | 'updateTextAnnotation2D'
  | 'removeTextAnnotation2D'
  | 'setTextAnnotation2DEditing'
  | 'clearTextAnnotations2D'
  | 'addCloudAnnotation2DPoint'
  | 'completeCloudAnnotation2D'
  | 'cancelCloudAnnotation2D'
  | 'removeCloudAnnotation2D'
  | 'clearCloudAnnotations2D'
  | 'setSelectedAnnotation2D'
  | 'deleteSelectedAnnotation2D'
  | 'moveAnnotation2D'
  | 'clearAllAnnotations2D'
>;

export const createAnnotation2DActions = (
  set: Parameters<StateCreator<Drawing2DSlice>>[0],
  get: Parameters<StateCreator<Drawing2DSlice>>[1],
): Annotation2DActions => ({
  setAnnotation2DActiveTool: (tool) => {
    // Cancel any in-progress work from previous tool
    const resetState: Partial<Drawing2DState> = {
      annotation2DActiveTool: tool,
      annotation2DCursorPos: null,
      // Keep measure2DMode in sync for backward compatibility
      measure2DMode: tool === 'measure',
      // Clear in-progress state from all tools
      measure2DStart: null,
      measure2DCurrent: null,
      measure2DShiftLocked: false,
      measure2DLockedAxis: null,
      measure2DSnapPoint: null,
      polygonArea2DPoints: [],
      cloudAnnotation2DPoints: [],
      dimension2DPoints: [],
      textAnnotation2DEditing: null,
      selectedAnnotation2D: null,
    };
    set(resetState);
  },

  setAnnotation2DCursorPos: (pos) => set({ annotation2DCursorPos: pos }),

  // Polygon Area Actions
  addPolygonArea2DPoint: (point) => set((state) => ({
    polygonArea2DPoints: [...state.polygonArea2DPoints, point],
  })),

  completePolygonArea2D: (area, perimeter) => {
    const state = get();
    if (state.polygonArea2DPoints.length < 3) return;

    if (isDegenerateArea(area)) { set({ polygonArea2DPoints: [], annotation2DCursorPos: null }); return; } // near-zero-area guard (#4197)
    const result: PolygonArea2DResult = {
      id: `poly-area-${crypto.randomUUID()}`,
      points: [...state.polygonArea2DPoints],
      area,
      perimeter,
    };

    set({
      polygonArea2DResults: [...state.polygonArea2DResults, result],
      polygonArea2DPoints: [],
      annotation2DCursorPos: null,
    });
  },

  cancelPolygonArea2D: () => set({
    polygonArea2DPoints: [],
    annotation2DCursorPos: null,
  }),

  removePolygonArea2DResult: (id) => set((state) => ({
    polygonArea2DResults: state.polygonArea2DResults.filter((r) => r.id !== id),
  })),

  clearPolygonArea2DResults: () => set({ polygonArea2DResults: [] }),

  addTagAnnotation2D: tag => set(state => ({ tagAnnotations2D: [...state.tagAnnotations2D, tag] })),
  updateTagAnnotation2D: (id, offset) => set(state => ({ tagAnnotations2D: state.tagAnnotations2D.map(tag => tag.id === id ? { ...tag, offset } : tag) })),

  // Text Annotation Actions
  addTextAnnotation2D: (annotation) => set((state) => ({
    textAnnotations2D: [...state.textAnnotations2D, annotation],
  })),

  updateTextAnnotation2D: (id, updates) => set((state) => ({
    textAnnotations2D: state.textAnnotations2D.map((a) =>
      a.id === id ? { ...a, ...updates } : a
    ),
  })),

  removeTextAnnotation2D: (id) => set((state) => ({
    textAnnotations2D: state.textAnnotations2D.filter((a) => a.id !== id),
    textAnnotation2DEditing: state.textAnnotation2DEditing === id ? null : state.textAnnotation2DEditing,
  })),

  setTextAnnotation2DEditing: (id) => set({ textAnnotation2DEditing: id }),

  clearTextAnnotations2D: () => set({
    textAnnotations2D: [],
    textAnnotation2DEditing: null,
  }),

  // Cloud Annotation Actions
  addCloudAnnotation2DPoint: (point) => set((state) => ({
    cloudAnnotation2DPoints: [...state.cloudAnnotation2DPoints, point],
  })),

  completeCloudAnnotation2D: (label = '') => {
    const state = get();
    if (state.cloudAnnotation2DPoints.length < 2) return;

    if (isDegenerateCloud(state.cloudAnnotation2DPoints)) { set({ cloudAnnotation2DPoints: [], annotation2DCursorPos: null }); return; } // near-zero-size guard (#4197)
    const result: CloudAnnotation2D = {
      id: `cloud-${crypto.randomUUID()}`,
      points: [...state.cloudAnnotation2DPoints],
      color: '#E53935',
      label,
    };

    set({
      cloudAnnotations2D: [...state.cloudAnnotations2D, result],
      cloudAnnotation2DPoints: [],
      annotation2DCursorPos: null,
    });
  },

  cancelCloudAnnotation2D: () => set({
    cloudAnnotation2DPoints: [],
    annotation2DCursorPos: null,
  }),

  removeCloudAnnotation2D: (id) => set((state) => ({
    cloudAnnotations2D: state.cloudAnnotations2D.filter((a) => a.id !== id),
  })),

  clearCloudAnnotations2D: () => set({ cloudAnnotations2D: [] }),

  // Selection Actions
  setSelectedAnnotation2D: (sel) => set({ selectedAnnotation2D: sel }),

  deleteSelectedAnnotation2D: () => {
    const state = get();
    const sel = state.selectedAnnotation2D;
    if (!sel) return;

    switch (sel.type) {
      case 'tag':
        set({ tagAnnotations2D: state.tagAnnotations2D.filter(tag => tag.id !== sel.id), selectedAnnotation2D: null });
        break;
      case 'measure':
        set({ measure2DResults: state.measure2DResults.filter((r) => r.id !== sel.id), selectedAnnotation2D: null });
        break;
      case 'polygon':
        set({ polygonArea2DResults: state.polygonArea2DResults.filter((r) => r.id !== sel.id), selectedAnnotation2D: null });
        break;
      case 'text':
        set({
          textAnnotations2D: state.textAnnotations2D.filter((a) => a.id !== sel.id),
          selectedAnnotation2D: null,
          textAnnotation2DEditing: state.textAnnotation2DEditing === sel.id ? null : state.textAnnotation2DEditing,
        });
        break;
      case 'cloud':
        set({ cloudAnnotations2D: state.cloudAnnotations2D.filter((a) => a.id !== sel.id), selectedAnnotation2D: null });
        break;
      case 'dimension':
        get().removeDimension2D(sel.id);
        set({ selectedAnnotation2D: null });
        break;
    }
  },

  moveAnnotation2D: (sel, newOrigin) => {
    const state = get();
    switch (sel.type) {
      case 'measure': {
        const result = state.measure2DResults.find((r) => r.id === sel.id);
        if (!result) return;
        const dx = newOrigin.x - result.start.x;
        const dy = newOrigin.y - result.start.y;
        set({ measure2DResults: state.measure2DResults.map((r) =>
          r.id === sel.id ? { ...r, start: { x: r.start.x + dx, y: r.start.y + dy }, end: { x: r.end.x + dx, y: r.end.y + dy } } : r
        ) });
        break;
      }
      case 'polygon': {
        const result = state.polygonArea2DResults.find((r) => r.id === sel.id);
        if (!result) return;
        const dx = newOrigin.x - result.points[0].x;
        const dy = newOrigin.y - result.points[0].y;
        set({ polygonArea2DResults: state.polygonArea2DResults.map((r) =>
          r.id === sel.id ? { ...r, points: r.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) } : r
        ) });
        break;
      }
      case 'text': {
        set({ textAnnotations2D: state.textAnnotations2D.map((a) =>
          a.id === sel.id ? { ...a, position: newOrigin } : a
        ) });
        break;
      }
      case 'cloud': {
        const cloud = state.cloudAnnotations2D.find((a) => a.id === sel.id);
        if (!cloud || cloud.points.length < 2) return;
        const dx = newOrigin.x - cloud.points[0].x;
        const dy = newOrigin.y - cloud.points[0].y;
        set({ cloudAnnotations2D: state.cloudAnnotations2D.map((a) =>
          a.id === sel.id ? { ...a, points: a.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) } : a
        ) });
        break;
      }
      case 'dimension':
        set({ dimensions2D: moveDimension2D(state.dimensions2D, sel.id, newOrigin) });
        break;
    }
  },

  // Bulk Actions
  clearAllAnnotations2D: () => set({
    measure2DResults: [],
    measure2DStart: null,
    measure2DCurrent: null,
    measure2DShiftLocked: false,
    measure2DLockedAxis: null,
    measure2DSnapPoint: null,
    polygonArea2DPoints: [],
    polygonArea2DResults: [],
    tagAnnotations2D: [],
    textAnnotations2D: [],
    textAnnotation2DEditing: null,
    cloudAnnotation2DPoints: [],
    cloudAnnotations2D: [],
    ...getDefaultDimension2DState(),
    annotation2DCursorPos: null,
    selectedAnnotation2D: null,
  }),
});
