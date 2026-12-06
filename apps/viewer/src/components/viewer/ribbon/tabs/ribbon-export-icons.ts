/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The ribbon's icon per export format. Exhaustive over `ExportCommandId`, so
 * adding a format to `toolbar/export-commands.ts` fails to compile until the
 * ribbon has an icon for it — the ribbon can never silently skip a format.
 *
 * Isolated in its own module because `@/icons` resolves through the
 * `unplugin-icons` Vite plugin: keeping the import out of `RibbonExportGroup`
 * lets the node test runner render that component.
 */

import { EditProperty, Extension, FileCityjson, FileCsv, FileGlb, FileHbjson, FileIfc, FileJson, FileKmz, FilePdf, FileUsd, HideSelected, Layer, Render, Screenshot } from '@/icons';
import { CesiumIonUpload } from '@/icons';
import { Clapperboard } from 'lucide-react';
import type { ExportIconSet } from '../../toolbar/export-commands';

export const RIBBON_EXPORT_ICONS: ExportIconSet = {
  ifc: FileIfc,
  // No dedicated anonymized-export glyph exists in `src/icons/`; reused
  // rather than adding a new SVG asset for one small ribbon button — the
  // "hide/isolate" mark reads correctly for "export a hidden-away subset".
  anonymized: HideSelected,
  'modified-ifc': EditProperty,
  glb: FileGlb,
  kmz: FileKmz,
  cityjson: FileCityjson,
  ion: CesiumIonUpload,
  usd: FileUsd,
  // No Rhino glyph in `src/icons/`; the layer mark reads as the layered scene
  // the export writes, and avoids a new SVG asset for one small button.
  '3dm': Layer,
  energy: FileHbjson,
  // No terrain/LandXML glyph in `src/icons/`; the layer mark reads as a
  // surface, and reusing it avoids a new SVG asset for one small button.
  'landxml-terrain': Layer,
  csv: FileCsv,
  json: FileJson,
  screenshot: Screenshot,
  pdf: FilePdf,
  // The View tab's Render mode mark: the export is that mode's image.
  'render-still': Render,
  // No video mark in the icon set; the Presentation panel uses the same one.
  'render-video': Clapperboard,
  extension: Extension,
};
