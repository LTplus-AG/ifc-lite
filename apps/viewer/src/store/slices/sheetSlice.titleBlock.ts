/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Title-block, revision, and auto-population actions for the drawing sheet slice.
 */

import type { StateCreator } from 'zustand';
import { TITLE_BLOCK_PRESETS, calculateViewportBounds } from '@ifc-lite/drawing-2d';
import { keepsAutoText } from '@/lib/drawing/title-block-ownership';
import type { SheetSlice } from './sheetSlice.defaults.js';

type SheetSet = Parameters<StateCreator<SheetSlice, [], [], SheetSlice>>[0];
type SheetGet = Parameters<StateCreator<SheetSlice, [], [], SheetSlice>>[1];

export type SheetTitleBlockActions = Pick<
  SheetSlice,
  | 'setTitleBlockLayout'
  | 'updateTitleBlockField'
  | 'addTitleBlockField'
  | 'removeTitleBlockField'
  | 'setTitleBlockLogo'
  | 'addRevision'
  | 'removeRevision'
  | 'autoPopulateTitleBlock'
>;

export function createSheetTitleBlockActions(
  set: SheetSet,
  get: SheetGet,
): SheetTitleBlockActions {
  return {
    setTitleBlockLayout: (layout) => {
      const current = get().activeSheet;
      if (!current) return;
      const preset = TITLE_BLOCK_PRESETS[layout];
      if (!preset) return;

      const titleBlock = {
        ...current.titleBlock,
        ...preset,
      };
      const viewportBounds = calculateViewportBounds(
        current.paper,
        current.frame,
        titleBlock
      );
      set({
        activeSheet: {
          ...current,
          titleBlock,
          viewportBounds,
        },
      });
    },

    updateTitleBlockField: (fieldId, value) => {
      const current = get().activeSheet;
      if (!current) return;

      const fields = current.titleBlock.fields.map((f) => (f.id === fieldId ? { ...f, value, manual: true } : f));
      set({
        activeSheet: {
          ...current,
          titleBlock: { ...current.titleBlock, fields },
        },
      });
    },

    addTitleBlockField: (field) => {
      const current = get().activeSheet;
      if (!current) return;

      set({
        activeSheet: {
          ...current,
          titleBlock: {
            ...current.titleBlock,
            fields: [...current.titleBlock.fields, field],
          },
        },
      });
    },

    removeTitleBlockField: (fieldId) => {
      const current = get().activeSheet;
      if (!current) return;

      set({
        activeSheet: {
          ...current,
          titleBlock: {
            ...current.titleBlock,
            fields: current.titleBlock.fields.filter((f) => f.id !== fieldId),
          },
        },
      });
    },

    setTitleBlockLogo: (logo) => {
      const current = get().activeSheet;
      if (!current) return;

      set({
        activeSheet: {
          ...current,
          titleBlock: { ...current.titleBlock, logo },
        },
      });
    },

    addRevision: (revision) => {
      const current = get().activeSheet;
      if (!current) return;

      set({
        activeSheet: {
          ...current,
          revisions: [revision, ...current.revisions],
        },
      });
    },

    removeRevision: (index) => {
      const current = get().activeSheet;
      if (!current) return;

      set({
        activeSheet: {
          ...current,
          revisions: current.revisions.filter((_, i) => i !== index),
        },
      });
    },

    autoPopulateTitleBlock: (metadata) => {
      const current = get().activeSheet;
      if (!current) return;

      const fields = current.titleBlock.fields.map((field) => {
        if (!field.autoPopulate || !field.autoPopulateSource || keepsAutoText(field)) return field; // typed text stays (#12572)

        // Handle special sources
        if (field.autoPopulateSource === 'date.today') {
          return { ...field, value: new Date().toLocaleDateString(), manual: false };
        }

        if (field.autoPopulateSource === 'drawing.scale') {
          return { ...field, value: `1:${current.scale.factor}`, manual: false };
        }

        // Navigate metadata path
        const path = field.autoPopulateSource.split('.');
        let value: unknown = metadata;
        for (const key of path) {
          if (value && typeof value === 'object' && key in value) {
            value = (value as Record<string, unknown>)[key];
          } else {
            value = undefined;
            break;
          }
        }

        if (typeof value === 'string') {
          return { ...field, value, manual: false };
        }
        return field;
      });

      set({
        activeSheet: {
          ...current,
          titleBlock: { ...current.titleBlock, fields },
        },
      });
    },
  };
}
