/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Export command registry — the single source of truth for which formats the
 * viewer's ribbon, palette and mobile menu can export.
 *
 * Their export controls derive from `EXPORT_COMMANDS`, so there is one list,
 * one order and one gating rule.
 *
 * Adding a format = adding one entry here. `ExportCommandId` is derived from
 * the array, so every `Record<ExportCommandId, …>` — notably the ribbon icon
 * map — stops compiling until the new format has an icon.
 * `export-ui-ribbon.test.tsx` checks that the live File tab renders every id.
 *
 * Extension-contributed exporters are the registry's runtime half: they are
 * not known until an extension installs them, so `useExportCommands` resolves
 * them from the `exportMenu` slot (`useExtensionExporters`) and every surface
 * renders them after the built-in groups (#5838).
 *
 * Out of scope: exports that belong to a panel rather than a toolbar (IDS
 * reports, BCF, clash BCF, list/schedule tables, compare reports, drawing
 * sheets). Those live in exactly one panel each, outside the toolbar export
 * controls.
 */

import type React from 'react';
import type { TranslationKey } from '@/i18n';
import { isFeatureEnabled, type FeatureId } from '@/lib/features';
import type { ExportSurface } from '@/lib/analytics-export-events';
import { createLazyExportDialog } from './lazy-export-dialog';
import { RenderVideoExportCommand } from '../RenderVideoExportCommand';

const CesiumIonExportDialog = createLazyExportDialog(() => import('../CesiumIonExportDialog').then((m) => ({ default: m.CesiumIonExportDialog })));
const ExportDialog = createLazyExportDialog(() => import('../ExportDialog').then((m) => ({ default: m.ExportDialog })));
const ExportChangesButton = createLazyExportDialog(() => import('../ExportChangesButton').then((m) => ({ default: m.ExportChangesButton })));
const AnonymizedExportDialog = createLazyExportDialog(() => import('../anonymized-export/AnonymizedExportDialog').then((m) => ({ default: m.AnonymizedExportDialog })));
const GLBExportDialog = createLazyExportDialog(() => import('../GLBExportDialog').then((m) => ({ default: m.GLBExportDialog })));
const CityJsonExportCommand = createLazyExportDialog(() => import('../CityJsonExportDialog').then((m) => ({ default: m.CityJsonExportDialog })));
const KmzExportDialog = createLazyExportDialog(() => import('../KmzExportDialog').then((m) => ({ default: m.KmzExportDialog })));
const EnergyModelExportDialog = createLazyExportDialog(() => import('../EnergyModelExportDialog').then((m) => ({ default: m.EnergyModelExportDialog })));
const UsdExportDialog = createLazyExportDialog(() => import('../UsdExportDialog').then((m) => ({ default: m.UsdExportDialog })));
const RhinoExportCommand = createLazyExportDialog(() => import('../RhinoExportDialog').then((m) => ({ default: m.RhinoExportDialog })));
const LandXmlTerrainExportCommand = createLazyExportDialog(() => import('../LandXmlTerrainExportDialog').then((m) => ({ default: m.LandXmlTerrainExportDialog })));
const PdfViewExportDialog = createLazyExportDialog(() => import('../PdfViewExportDialog').then((m) => ({ default: m.PdfViewExportDialog })));
const RenderStillExportDialog = createLazyExportDialog(() => import('../RenderStillExportDialog').then((m) => ({ default: m.RenderStillExportDialog })));

/** The CSV tables the exporter can emit. */
export type CsvExportType = 'entities' | 'properties' | 'quantities' | 'spatial';

/** Every export dialog takes the calling toolbar's own element as its trigger. */
export type ExportDialogComponent = React.ComponentType<{ trigger?: React.ReactNode; surface: ExportSurface }>;

interface ExportCommandBase {
  /** Stable id — also the `data-export-command` attribute both styles render. */
  readonly id: string;
  /**
   * Translation keys, not text — this registry has no React import, so it
   * cannot call `t()` itself (`shared-commands.en.ts` holds the English).
   * Renderers call `t(command.labelKey)` etc; see `AXIS_INFO` in
   * `sectionConstants.ts` for the same pattern.
   *
   * Short label: ribbon buttons, where the icon carries most of the meaning.
   */
  readonly labelKey: TranslationKey;
  /** Long label for command-palette rows, which have no icon context. */
  readonly menuLabelKey: TranslationKey;
  /** Tooltip / accessible name. */
  readonly tooltipKey: TranslationKey;
  /**
   * What has to be loaded first. `model` means any loaded model (federated or
   * legacy single-result); `dataStore` means a parsed entity store; `changes`
   * means at least one model has unexported edits.
   */
  readonly requires: 'model' | 'dataStore' | 'changes';
  /** A feature the command needs on; off hides it from every surface. */
  readonly feature?: FeatureId;
  /**
   * Visual cluster. Consecutive commands sharing a group render as one small
   * button stack in the ribbon. Keep a group at three commands or fewer —
   * that is the ribbon stack's height.
   */
  readonly group: number;
  /**
   * `large` marks the headline command of the Export cluster — the ribbon
   * draws it as a big button; everything else is a small stacked row.
   */
  readonly emphasis: 'large' | 'small';
}

/** A format whose options live in a dialog (the dialog owns the download). */
export interface ExportDialogCommand extends ExportCommandBase {
  readonly kind: 'dialog';
  readonly Dialog: ExportDialogComponent;
}

/** A one-click export handled by `useExportCommands`. */
export interface ExportActionCommand extends ExportCommandBase {
  readonly kind: 'action';
  readonly action: 'json' | 'screenshot';
}

/** A format offered as a menu of tables (CSV). */
export interface ExportTableMenuCommand extends ExportCommandBase {
  readonly kind: 'table-menu';
  readonly items: readonly {
    readonly type: CsvExportType;
    readonly labelKey: TranslationKey;
    /** Draw a separator above this row. */
    readonly separatorBefore: boolean;
  }[];
}

export type ExportCommand =
  | ExportDialogCommand
  | ExportActionCommand
  | ExportTableMenuCommand;

/**
 * The registry. Order and grouping here are the order and grouping the user
 * sees in the ribbon, palette, and mobile export menu.
 */
export const EXPORT_COMMANDS = [
  {
    id: 'ifc',
    kind: 'dialog',
    Dialog: ExportDialog,
    labelKey: 'exportCommands.ifc.label',
    menuLabelKey: 'exportCommands.ifc.menuLabel',
    tooltipKey: 'exportCommands.ifc.tooltip',
    requires: 'model',
    group: 0,
    emphasis: 'large',
  },
  {
    // Own group (a fractional number between 'ifc' and 'glb' — group numbers
    // only need to differ from their neighbours, not be sequential integers):
    // sharing group 0 with 'ifc' would put the ribbon's headline `large`
    // button inside the same small-button stack as this `small` one (the
    // group-of-1-large special case in `RibbonExportGroup` no longer
    // applies once the group has two members).
    id: 'anonymized',
    kind: 'dialog',
    Dialog: AnonymizedExportDialog,
    labelKey: 'exportCommands.anonymized.label',
    menuLabelKey: 'exportCommands.anonymized.menuLabel',
    tooltipKey: 'exportCommands.anonymized.tooltip',
    requires: 'model',
    group: 0.5,
    emphasis: 'small',
  },
  {
    // Every model with unexported edits, edits applied, after a review. The
    // amber toolbar button stays as the standing "you have edits" prompt; this
    // entry is the same dialog reached from the menus and the palette.
    id: 'modified-ifc',
    kind: 'dialog',
    Dialog: ExportChangesButton,
    labelKey: 'exportCommands.modifiedIfc.label',
    menuLabelKey: 'exportCommands.modifiedIfc.menuLabel',
    tooltipKey: 'exportCommands.modifiedIfc.tooltip',
    requires: 'changes',
    group: 0.5,
    emphasis: 'small',
  },
  {
    id: 'glb',
    kind: 'dialog',
    Dialog: GLBExportDialog,
    labelKey: 'exportCommands.glb.label',
    menuLabelKey: 'exportCommands.glb.menuLabel',
    tooltipKey: 'exportCommands.glb.tooltip',
    requires: 'model',
    group: 1,
    emphasis: 'small',
  },
  {
    id: 'kmz',
    kind: 'dialog',
    Dialog: KmzExportDialog,
    labelKey: 'exportCommands.kmz.label',
    menuLabelKey: 'exportCommands.kmz.menuLabel',
    tooltipKey: 'exportCommands.kmz.tooltip',
    requires: 'model',
    group: 1,
    emphasis: 'small',
  },
  {
    id: 'ion',
    kind: 'dialog',
    Dialog: CesiumIonExportDialog,
    labelKey: 'exportCommands.ion.label',
    menuLabelKey: 'exportCommands.ion.menuLabel',
    tooltipKey: 'exportCommands.ion.tooltip',
    requires: 'dataStore',
    group: 1,
    emphasis: 'small',
  },
  {
    id: 'usd',
    kind: 'dialog',
    Dialog: UsdExportDialog,
    labelKey: 'exportCommands.usd.label',
    menuLabelKey: 'exportCommands.usd.menuLabel',
    tooltipKey: 'exportCommands.usd.tooltip',
    requires: 'model',
    group: 2,
    emphasis: 'small',
  },
  {
    // Rhino .3dm, rebuilt from the STEP bytes like USD; the two 3D scene
    // formats share a stack, and energy + terrain move to the next one.
    id: '3dm',
    kind: 'dialog',
    Dialog: RhinoExportCommand,
    labelKey: 'exportCommands.rhino.label',
    menuLabelKey: 'exportCommands.rhino.menuLabel',
    tooltipKey: 'exportCommands.rhino.tooltip',
    requires: 'model',
    group: 2,
    emphasis: 'small',
  },
  {
    id: 'cityjson',
    kind: 'dialog',
    Dialog: CityJsonExportCommand,
    labelKey: 'exportCommands.cityjson.label',
    menuLabelKey: 'exportCommands.cityjson.menuLabel',
    tooltipKey: 'exportCommands.cityjson.tooltip',
    requires: 'model',
    group: 2,
    emphasis: 'small',
  },
  {
    id: 'energy',
    kind: 'dialog',
    Dialog: EnergyModelExportDialog,
    labelKey: 'exportCommands.energy.label',
    menuLabelKey: 'exportCommands.energy.menuLabel',
    tooltipKey: 'exportCommands.energy.tooltip',
    requires: 'model',
    group: 2.5,
    emphasis: 'small',
  },
  {
    // IFC terrain (IfcGeographicElement / IfcSite triangulated surface) as a
    // LandXML 1.2 surface (#7600). Reads the selection and the parsed store,
    // and the dialog only enables Export once the producer accepts it.
    id: 'landxml-terrain',
    kind: 'dialog',
    Dialog: LandXmlTerrainExportCommand,
    labelKey: 'exportCommands.landxmlTerrain.label',
    menuLabelKey: 'exportCommands.landxmlTerrain.menuLabel',
    tooltipKey: 'exportCommands.landxmlTerrain.tooltip',
    requires: 'dataStore',
    group: 2.5,
    emphasis: 'small',
  },
  {
    id: 'csv',
    kind: 'table-menu',
    labelKey: 'exportCommands.csv.label',
    menuLabelKey: 'exportCommands.csv.menuLabel',
    tooltipKey: 'exportCommands.csv.tooltip',
    requires: 'dataStore',
    group: 3,
    emphasis: 'small',
    items: [
      { type: 'entities', labelKey: 'exportCommands.csv.item.entities', separatorBefore: false },
      { type: 'properties', labelKey: 'exportCommands.csv.item.properties', separatorBefore: false },
      { type: 'quantities', labelKey: 'exportCommands.csv.item.quantities', separatorBefore: false },
      { type: 'spatial', labelKey: 'exportCommands.csv.item.spatial', separatorBefore: true },
    ],
  },
  {
    id: 'json',
    kind: 'action',
    action: 'json',
    labelKey: 'exportCommands.json.label',
    menuLabelKey: 'exportCommands.json.menuLabel',
    tooltipKey: 'exportCommands.json.tooltip',
    requires: 'dataStore',
    group: 3,
    emphasis: 'small',
  },
  {
    id: 'screenshot',
    kind: 'action',
    action: 'screenshot',
    labelKey: 'exportCommands.screenshot.label',
    menuLabelKey: 'exportCommands.screenshot.menuLabel',
    tooltipKey: 'exportCommands.screenshot.tooltip',
    requires: 'model',
    group: 3,
    emphasis: 'small',
  },
  {
    // Its own group: group 3 is already at the three-command ceiling the ribbon
    // stack allows, and this is a drawing output rather than a data table.
    id: 'pdf',
    kind: 'dialog',
    Dialog: PdfViewExportDialog,
    labelKey: 'exportCommands.pdf.label',
    menuLabelKey: 'exportCommands.pdf.menuLabel',
    tooltipKey: 'exportCommands.pdf.tooltip',
    requires: 'model',
    group: 4,
    emphasis: 'small',
  },
  {
    // A path-traced still of the current view (#12437), beside the PDF view export.
    id: 'render-still',
    kind: 'dialog',
    Dialog: RenderStillExportDialog,
    labelKey: 'exportCommands.renderStill.label',
    menuLabelKey: 'exportCommands.renderStill.menuLabel',
    tooltipKey: 'exportCommands.renderStill.tooltip',
    requires: 'model',
    feature: 'view.render',
    group: 4,
    emphasis: 'small',
  },
  {
    // A path-traced video of the saved presentation views (#12438).
    id: 'render-video',
    kind: 'dialog',
    Dialog: RenderVideoExportCommand,
    labelKey: 'exportCommands.renderVideo.label',
    menuLabelKey: 'exportCommands.renderVideo.menuLabel',
    tooltipKey: 'exportCommands.renderVideo.tooltip',
    requires: 'model',
    feature: 'view.render',
    group: 4,
    emphasis: 'small',
  },
] as const satisfies readonly ExportCommand[];

/**
 * Derived from the registry, so a new entry immediately widens the union and
 * every exhaustive `Record<ExportCommandId, …>` in the codebase goes red.
 */
export type ExportCommandId = (typeof EXPORT_COMMANDS)[number]['id'];

/**
 * A concrete registry entry (literal types preserved), which is what the
 * toolbar renderers switch on.
 */
export type RegisteredExportCommand = (typeof EXPORT_COMMANDS)[number];

/** Whether a command's feature, if it names one, is on. Every surface reads this. */
export function isExportCommandAvailable(command: ExportCommand): boolean {
  return !command.feature || isFeatureEnabled(command.feature);
}

/** Registry ids in registry order. */
export const EXPORT_COMMAND_IDS: readonly ExportCommandId[] = EXPORT_COMMANDS.map((c) => c.id);

/**
 * An icon per export command, supplied by the ribbon's icon set, plus the
 * one icon every extension-contributed exporter row shares.
 */
export type ExportIconSet = Record<ExportCommandId | 'extension', React.ElementType>;

/** Split a registry-ordered list into its visual groups, preserving order. */
export function groupExportCommands<T>(items: readonly T[], groupOf: (item: T, index: number) => number): T[][] {
  const groups: T[][] = [];
  let current: number | null = null;
  for (const [index, item] of items.entries()) {
    const group = groupOf(item, index);
    if (group !== current) {
      groups.push([]);
      current = group;
    }
    groups[groups.length - 1].push(item);
  }
  return groups;
}
