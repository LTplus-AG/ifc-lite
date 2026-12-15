/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sheet Slice - Zustand state for drawing sheet configuration
 *
 * Manages:
 * - Paper size selection
 * - Drawing frames
 * - Title blocks with editable fields
 * - Scale bars and north arrows
 * - Sheet templates
 */

import type { StateCreator } from 'zustand';
import type { DrawingSheet } from '@ifc-lite/drawing-2d';
import {
  PAPER_SIZE_REGISTRY,
  FRAME_PRESETS,
  calculateViewportBounds,
  calculateOptimalScaleBarLength,
} from '@ifc-lite/drawing-2d';
import { nextSheetTemplateId } from './sheetSlice.persistence';
import {
  createDefaultSheet,
  getClearedSheetState,
  getDefaultState,
  type SheetSlice,
} from './sheetSlice.defaults.js';
import { createSheetTitleBlockActions } from './sheetSlice.titleBlock.js';

export type { SheetState, SheetSlice } from './sheetSlice.defaults.js';
export { createDefaultSheet, getClearedSheetState } from './sheetSlice.defaults.js';

// ═══════════════════════════════════════════════════════════════════════════
// SLICE CREATOR
// ═══════════════════════════════════════════════════════════════════════════

export const createSheetSlice: StateCreator<SheetSlice, [], [], SheetSlice> = (
  set,
  get
) => ({
  // Initial state
  ...getDefaultState(),

  // ═══════════════════════════════════════════════════════════════════════════
  // SHEET ACTIONS
  // ═══════════════════════════════════════════════════════════════════════════

  createSheet: (options) => {
    const sheet = createDefaultSheet(options);
    set({ activeSheet: sheet, sheetEnabled: true });
  },

  updateSheet: (updates) => {
    const current = get().activeSheet;
    if (!current) return;
    set({ activeSheet: { ...current, ...updates } });
  },

  // Resets the *active* sheet/panel state, not the user's saved template
  // library — same explicit field list `sheetSlice.teardown.ts` uses.
  clearSheet: () => set(getClearedSheetState()),

  setSheetEnabled: (enabled) => {
    if (enabled && !get().activeSheet) {
      get().createSheet();
    }
    set({ sheetEnabled: enabled });
  },

  toggleSheetEnabled: () => {
    const current = get().sheetEnabled;
    get().setSheetEnabled(!current);
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // PAPER/FRAME ACTIONS
  // ═══════════════════════════════════════════════════════════════════════════

  setPaperSize: (paperId) => {
    const current = get().activeSheet;
    if (!current) return;
    const paper = PAPER_SIZE_REGISTRY[paperId];
    if (!paper) return;

    const viewportBounds = calculateViewportBounds(
      paper,
      current.frame,
      current.titleBlock
    );
    set({
      activeSheet: {
        ...current,
        paper,
        viewportBounds,
      },
    });
  },

  setFrameStyle: (style) => {
    const current = get().activeSheet;
    if (!current) return;
    const preset = FRAME_PRESETS[style];
    if (!preset) return;

    const frame = { style, ...preset };
    const viewportBounds = calculateViewportBounds(
      current.paper,
      frame,
      current.titleBlock
    );
    set({
      activeSheet: {
        ...current,
        frame,
        viewportBounds,
      },
    });
  },

  updateFrameMargins: (margins) => {
    const current = get().activeSheet;
    if (!current) return;

    const frame = {
      ...current.frame,
      margins: { ...current.frame.margins, ...margins },
    };
    const viewportBounds = calculateViewportBounds(
      current.paper,
      frame,
      current.titleBlock
    );
    set({
      activeSheet: {
        ...current,
        frame,
        viewportBounds,
      },
    });
  },

  setDrawingScale: (scale) => {
    const current = get().activeSheet;
    if (!current) return;

    const fields = current.titleBlock.fields.map((field) =>
      field.autoPopulate && field.autoPopulateSource === 'drawing.scale'
        ? { ...field, value: `1:${scale.factor}` }
        : field
    );
    const optimalLength = calculateOptimalScaleBarLength(
      scale.factor,
      current.viewportBounds.width * 0.3
    );

    set({
      activeSheet: {
        ...current,
        scale,
        scaleBar: { ...current.scaleBar, totalLengthM: optimalLength },
        titleBlock: { ...current.titleBlock, fields },
      },
    });
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // SCALE BAR ACTIONS
  // ═══════════════════════════════════════════════════════════════════════════

  updateScaleBar: (updates) => {
    const current = get().activeSheet;
    if (!current) return;

    set({
      activeSheet: {
        ...current,
        scaleBar: { ...current.scaleBar, ...updates },
      },
    });
  },

  toggleScaleBar: () => {
    const current = get().activeSheet;
    if (!current) return;

    set({
      activeSheet: {
        ...current,
        scaleBar: { ...current.scaleBar, visible: !current.scaleBar.visible },
      },
    });
  },

  autoCalculateScaleBar: () => {
    const current = get().activeSheet;
    if (!current) return;

    const maxLength = current.viewportBounds.width * 0.3;
    const optimalLength = calculateOptimalScaleBarLength(
      current.scale.factor,
      maxLength
    );

    set({
      activeSheet: {
        ...current,
        scaleBar: { ...current.scaleBar, totalLengthM: optimalLength },
      },
    });
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // NORTH ARROW ACTIONS
  // ═══════════════════════════════════════════════════════════════════════════

  updateNorthArrow: (updates) => {
    const current = get().activeSheet;
    if (!current) return;

    set({
      activeSheet: {
        ...current,
        // A rotation set here is the user's: a plan then stops following the model's TrueNorth (#12571).
        northArrow: { ...current.northArrow, ...updates, ...(updates.rotation !== undefined ? { rotationManual: true } : {}) },
      },
    });
  },

  toggleNorthArrow: () => {
    const current = get().activeSheet;
    if (!current) return;

    const newStyle = current.northArrow.style === 'none' ? 'simple' : 'none';
    set({
      activeSheet: {
        ...current,
        northArrow: { ...current.northArrow, style: newStyle },
      },
    });
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // PANEL VISIBILITY
  // ═══════════════════════════════════════════════════════════════════════════

  setSheetPanelVisible: (visible) => set({ sheetPanelVisible: visible }),
  toggleSheetPanel: () =>
    set((s) => ({ sheetPanelVisible: !s.sheetPanelVisible })),
  setTitleBlockEditorVisible: (visible) =>
    set({ titleBlockEditorVisible: visible }),
  toggleTitleBlockEditor: () =>
    set((s) => ({ titleBlockEditorVisible: !s.titleBlockEditorVisible })),

  // ═══════════════════════════════════════════════════════════════════════════
  // TEMPLATE MANAGEMENT
  // ═══════════════════════════════════════════════════════════════════════════

  saveAsTemplate: (name) => {
    const current = get().activeSheet;
    if (!current) return;
    const template: DrawingSheet = {
      ...current,
      id: nextSheetTemplateId(get().savedSheetTemplates),
      name,
    };
    set((s) => ({
      savedSheetTemplates: [...s.savedSheetTemplates, template],
    }));
  },

  loadTemplate: (templateId) => {
    const template = get().savedSheetTemplates.find(
      (t) => t.id === templateId
    );
    if (!template) return;

    set({
      activeSheet: { ...template, id: `sheet-${Date.now()}` },
      sheetEnabled: true,
    });
  },

  deleteTemplate: (templateId) => {
    set((s) => ({
      savedSheetTemplates: s.savedSheetTemplates.filter(
        (t) => t.id !== templateId
      ),
    }));
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // TITLE BLOCK & AUTO-POPULATE ACTIONS
  // ═══════════════════════════════════════════════════════════════════════════

  ...createSheetTitleBlockActions(set, get),
});
