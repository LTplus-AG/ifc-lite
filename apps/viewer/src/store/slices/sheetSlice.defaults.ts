/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sheet Slice defaults and state types shared across slice actions and teardown.
 */

import type {
  DrawingSheet,
  TitleBlockField,
  TitleBlockLogo,
  RevisionEntry,
  SheetCreationOptions,
  FrameStyle,
  TitleBlockLayout,
  ScaleBarConfig,
  NorthArrowConfig,
  FrameMargins,
  DrawingScale,
} from '@ifc-lite/drawing-2d';
import {
  PAPER_SIZE_REGISTRY,
  FRAME_PRESETS,
  TITLE_BLOCK_PRESETS,
  DEFAULT_TITLE_BLOCK_FIELDS,
  DEFAULT_SCALE_BAR,
  DEFAULT_NORTH_ARROW,
  COMMON_SCALES,
  calculateViewportBounds,
  calculateOptimalScaleBarLength,
} from '@ifc-lite/drawing-2d';

// ═══════════════════════════════════════════════════════════════════════════
// STATE TYPES
// ═══════════════════════════════════════════════════════════════════════════

export interface SheetState {
  /** Current active sheet configuration */
  activeSheet: DrawingSheet | null;
  /** Sheet enabled for export (vs raw drawing) */
  sheetEnabled: boolean;
  /** Sheet setup panel visibility */
  sheetPanelVisible: boolean;
  /** Title block editor visibility */
  titleBlockEditorVisible: boolean;
  /** Saved sheet templates */
  savedSheetTemplates: DrawingSheet[];
}

export interface SheetSlice extends SheetState {
  // Sheet Actions
  createSheet: (options?: SheetCreationOptions) => void;
  updateSheet: (updates: Partial<DrawingSheet>) => void;
  clearSheet: () => void;
  setSheetEnabled: (enabled: boolean) => void;
  toggleSheetEnabled: () => void;

  // Paper/Frame Actions
  setPaperSize: (paperId: string) => void;
  setFrameStyle: (style: FrameStyle) => void;
  updateFrameMargins: (margins: Partial<FrameMargins>) => void;
  setDrawingScale: (scale: DrawingScale) => void;

  // Title Block Actions
  setTitleBlockLayout: (layout: TitleBlockLayout) => void;
  updateTitleBlockField: (fieldId: string, value: string) => void;
  addTitleBlockField: (field: TitleBlockField) => void;
  removeTitleBlockField: (fieldId: string) => void;
  setTitleBlockLogo: (logo: TitleBlockLogo | null) => void;
  addRevision: (revision: RevisionEntry) => void;
  removeRevision: (index: number) => void;

  // Scale Bar Actions
  updateScaleBar: (updates: Partial<ScaleBarConfig>) => void;
  toggleScaleBar: () => void;
  autoCalculateScaleBar: () => void;

  // North Arrow Actions
  updateNorthArrow: (updates: Partial<NorthArrowConfig>) => void;
  toggleNorthArrow: () => void;

  // Panel Visibility
  setSheetPanelVisible: (visible: boolean) => void;
  toggleSheetPanel: () => void;
  setTitleBlockEditorVisible: (visible: boolean) => void;
  toggleTitleBlockEditor: () => void;

  // Template Management
  saveAsTemplate: (name: string) => void;
  loadTemplate: (templateId: string) => void;
  deleteTemplate: (templateId: string) => void;

  // Auto-populate from model metadata
  autoPopulateTitleBlock: (metadata: Record<string, unknown>) => void;
}

// ═══════════════════════════════════════════════════════════════════════════
// HELPER FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════════

export function createDefaultSheet(options?: SheetCreationOptions): DrawingSheet {
  const paper = PAPER_SIZE_REGISTRY[options?.paperId || 'A3_LANDSCAPE'];
  const frameStyle = (options?.frameStyle || 'professional') as FrameStyle;
  const framePreset = FRAME_PRESETS[frameStyle];
  const titleBlockLayout = (options?.titleBlockLayout || 'standard') as TitleBlockLayout;
  const titleBlockPreset = TITLE_BLOCK_PRESETS[titleBlockLayout];
  const scale = options?.scale || COMMON_SCALES.find((s) => s.factor === 100) || COMMON_SCALES[6];

  const frame = { style: frameStyle, ...framePreset };
  const titleBlock = {
    ...titleBlockPreset,
    fields: DEFAULT_TITLE_BLOCK_FIELDS.map((f) => ({ ...f })),
    logo: null,
  };

  const viewportBounds = calculateViewportBounds(paper, frame, titleBlock);

  return {
    id: `sheet-${Date.now()}`,
    name: 'Drawing Sheet',
    paper,
    frame,
    titleBlock,
    scaleBar: {
      ...DEFAULT_SCALE_BAR,
      totalLengthM: calculateOptimalScaleBarLength(scale.factor, viewportBounds.width * 0.3),
    },
    scale,
    northArrow: { ...DEFAULT_NORTH_ARROW },
    viewportBounds,
    revisions: [],
  };
}

/** Active-sheet fields a clear or a session teardown destroys. `savedSheetTemplates`
 *  is deliberately absent: the user's template library outlives both, and
 *  `set(getDefaultState())` here once wiped it (issue #2802, confirmed bug #1). */
export const getClearedSheetState = (): Omit<SheetState, 'savedSheetTemplates'> => ({
  activeSheet: null,
  sheetEnabled: false,
  sheetPanelVisible: false,
  titleBlockEditorVisible: false,
});

export function getDefaultState(): SheetState {
  return { ...getClearedSheetState(), savedSheetTemplates: [] };
}
