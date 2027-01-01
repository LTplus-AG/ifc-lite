/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Static commands shared by palette, ribbon, context menu and mobile (#5870). */

import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Building2, ChevronsUpDown,
  Crosshair, FolderOpen, Home, Layers3, Maximize2, Orbit, Save,
  SquareStack, Sun, Tag, Mountain, Droplets, Globe,
} from 'lucide-react';
import { commandWordsEn } from '@/i18n/catalogues/command-words.en';
import { resolve as t, resolveEnglish } from '@/i18n/registry';
import { panelTitleKey } from '@/lib/panels/registry';
import { setStudyEnabled } from '@/lib/solar-enable';
import { toggleWorldContext } from '@/lib/geo/toggle-world';
import { useViewerStore } from '@/store';
import { goHomeFromStore } from '@/store/homeView';
import { applyLevelDisplayMode } from '@/store/levelDisplay';
import { openSettings } from '@/lib/settings/open-settings';
import { handleChunkImportError } from '@/lib/lazy-chunk';
import type { Command } from './commandPaletteSearch';
import { CAMERA_ORIENTATION_COMMANDS } from './surface-commands-camera-orientations';
import { LOAD_SURFACE_COMMANDS } from './surface-commands-load';
import { MODEL_EDIT_SURFACE_COMMANDS } from './surface-commands-model-edit';
import { DESTINATION_SURFACE_COMMANDS } from './surface-commands-destinations';
import { TOOL_SURFACE_COMMANDS } from './surface-commands-tools';
import { PANEL_SURFACE_COMMANDS } from './surface-commands-panels';
import { WORKSPACE_SURFACE_COMMANDS } from './surface-commands-workspace';
import { RIBBON_VIEW_SURFACE_COMMANDS } from './surface-commands-view-ribbon';
import { VISIBILITY_SURFACE_COMMANDS } from './surface-commands-visibility';
import { RIBBON_FILE_SURFACE_COMMANDS } from './surface-commands-file-ribbon';
import { RIBBON_ELEMENTS_SURFACE_COMMANDS } from './surface-commands-elements-ribbon';
import { RIBBON_AUTHOR_SURFACE_COMMANDS } from './surface-commands-author-ribbon';
import { MOBILE_SURFACE_COMMANDS } from './surface-commands-mobile';
import { CONTEXT_SURFACE_COMMANDS, runContextOr } from './surface-commands-context';
import { runSurfaceCommand } from './surface-command-run';
export type { CommandSurface, SurfaceCommandContext, SurfaceCommandDefinition, SurfaceCommandState } from './surface-command-types';
import type { CommandSurface, SurfaceCommandContext, SurfaceCommandDefinition, SurfaceCommandState } from './surface-command-types';

// Both the welcome screen and the registry must reach the picker in the click gesture.
export function openFederationSetup(): void {
  window.dispatchEvent(new CustomEvent('ifc-lite:open-federation-setup'));
}

const alwaysEnabled = (_state: SurfaceCommandState): boolean => true;
const paletteAndRibbon = ['palette', 'ribbon'] as const;
const paletteOnly = ['palette'] as const;
const FILE_AND_VIEW_SURFACE_COMMANDS = [
  {
    id: 'file:open', labelKey: 'commandPalette.file.open.label', ribbonLabelKey: 'common.open', ribbonTooltipKey: 'ribbon.file.openTooltip',
    keywords: 'ifc ifcx glb load model browse',
    category: 'File', icon: FolderOpen, surfaces: ['palette', 'mobile', 'ribbon'], enabled: alwaysEnabled,
    mobileLabelKey: () => 'shellChrome.mobileToolbar.openFileAriaLabel',
    immediate: true,
    run: ({ openFiles }: SurfaceCommandContext) => {
      if (openFiles) openFiles();
      else window.dispatchEvent(new CustomEvent('ifc-lite:open-files'));
    },
  },
  {
    id: 'file:save-federation-setup', labelKey: 'commandPalette.file.saveFederationSetup.label',
    keywords: 'federation setup save export portable models order alignment anchor',
    category: 'File', icon: Save, surfaces: paletteAndRibbon, enabled: alwaysEnabled,
    run: () => { window.dispatchEvent(new CustomEvent('ifc-lite:save-federation-setup')); },
  },
  {
    id: 'file:open-federation-setup', labelKey: 'commandPalette.file.openFederationSetup.label',
    keywords: 'federation setup restore reopen import portable models order alignment anchor',
    category: 'File', icon: FolderOpen, surfaces: paletteAndRibbon, enabled: alwaysEnabled,
    immediate: true,
    run: openFederationSetup,
  },
  {
    id: 'file:model-tags', labelKey: 'commandPalette.file.modelTags.label',
    keywords: 'model tags label discipline federation organise organize',
    category: 'File', icon: Tag, surfaces: paletteAndRibbon, enabled: alwaysEnabled,
    run: () => { window.dispatchEvent(new CustomEvent('ifc-lite:edit-model-tags')); },
  },
  {
    id: 'view:home', labelKey: 'commandPalette.view.home.label', ribbonLabelKey: 'ribbon.home.home', ribbonTooltipKey: 'ribbon.home.homeTooltip',
    searchLabel: 'Home', keywords: 'isometric fit camera', category: 'View', icon: Home,
    surfaces: ['palette', 'mobile', 'ribbon'], enabled: alwaysEnabled, shortcut: 'camera.home',
    mobileLabelKey: () => 'shellChrome.mobileToolbar.homeAriaLabel',
    run: () => { goHomeFromStore(); },
  },
  {
    id: 'view:fit', labelKey: 'commandPalette.view.fit.label', ribbonLabelKey: 'cameraCommands.fitAll.label', ribbonTooltipKey: 'cameraCommands.fitAll.tooltip',
    searchLabel: 'Fit All', keywords: 'zoom extents entire model', category: 'View', icon: Maximize2,
    surfaces: ['palette', 'mobile', 'ribbon'], enabled: alwaysEnabled, shortcut: 'camera.fitAll',
    mobileLabelKey: () => 'shellChrome.mobileToolbar.fitAllAriaLabel',
    run: () => { useViewerStore.getState().cameraCallbacks.fitAll?.(); },
  },
  {
    id: 'view:frame', labelKey: 'commandPalette.view.frame.label', ribbonLabelKey: 'ribbon.elements.frame', ribbonTooltipKey: 'ribbon.elements.frameTooltip',
    searchLabel: 'Frame Selection', keywords: 'zoom focus selected', category: 'View', icon: Crosshair,
    surfaces: ['palette', 'mobile', 'context', 'ribbon'], enabled: alwaysEnabled, shortcut: 'camera.frameSelection',
    mobileLabelKey: () => 'shellChrome.mobileToolbar.frameSelection',
    contextLabelKey: 'entityContextMenu.frameSelection',
    contextIcon: Maximize2,
    run: (context: SurfaceCommandContext) => runContextOr(context, () => {
      useViewerStore.getState().cameraCallbacks.frameSelection?.();
    }),
  },
  {
    id: 'view:stacked', labelKey: 'commandPalette.view.stacked.label',
    searchLabel: 'Level — Stacked', keywords: 'level display mode stacked default storey storeys',
    category: 'View', icon: Layers3, surfaces: paletteOnly, enabled: alwaysEnabled,
    run: () => { applyLevelDisplayMode('stacked'); },
  },
  {
    id: 'view:exploded', labelKey: 'commandPalette.view.exploded.label',
    searchLabel: 'Level — Exploded', keywords: 'level display mode exploded explode lift storey storeys gap',
    category: 'View', icon: ChevronsUpDown, surfaces: paletteOnly, enabled: alwaysEnabled,
    run: () => { applyLevelDisplayMode('exploded'); },
  },
  {
    id: 'view:solo', labelKey: 'commandPalette.view.solo.label',
    searchLabel: 'Level — Solo', keywords: 'level display mode solo isolate storey single only top',
    category: 'View', icon: SquareStack, surfaces: paletteOnly, enabled: alwaysEnabled,
    run: () => { applyLevelDisplayMode('solo'); },
  },
  {
    id: 'view:projection', labelKey: 'commandPalette.view.projection.label', ribbonLabelKey: 'ribbon.view.orthographic', ribbonTooltipKey: 'ribbon.view.orthographicTooltip',
    searchLabel: 'Projection', keywords: 'perspective orthographic ortho toggle switch',
    category: 'View', icon: Orbit, surfaces: ['palette', 'mobile', 'ribbon'], enabled: alwaysEnabled,
    mobileLabelKey: (state: SurfaceCommandState) => state.projectionMode === 'orthographic'
      ? 'shellChrome.mobileToolbar.perspective' : 'shellChrome.mobileToolbar.orthographic',
    run: () => { useViewerStore.getState().toggleProjectionMode(); },
  },
  {
    id: 'view:top', labelKey: 'commandPalette.view.top.label', ribbonLabelKey: 'cameraCommands.viewTop.label', ribbonTooltipKey: 'cameraCommands.viewTop.tooltip',
    searchLabel: 'Top View', keywords: 'camera plan', category: 'View', icon: ArrowUp,
    surfaces: paletteAndRibbon, enabled: alwaysEnabled, shortcut: 'camera.viewTop',
    run: () => { useViewerStore.getState().cameraCallbacks.setPresetView?.('top'); },
  },
  {
    id: 'view:bottom', labelKey: 'commandPalette.view.bottom.label', ribbonLabelKey: 'cameraCommands.viewBottom.label', ribbonTooltipKey: 'cameraCommands.viewBottom.tooltip',
    searchLabel: 'Bottom View', keywords: 'camera', category: 'View', icon: ArrowDown,
    surfaces: paletteAndRibbon, enabled: alwaysEnabled, shortcut: 'camera.viewBottom',
    run: () => { useViewerStore.getState().cameraCallbacks.setPresetView?.('bottom'); },
  },
  {
    id: 'view:front', labelKey: 'commandPalette.view.front.label', ribbonLabelKey: 'cameraCommands.viewFront.label', ribbonTooltipKey: 'cameraCommands.viewFront.tooltip',
    searchLabel: 'Front View', keywords: 'camera elevation', category: 'View', icon: ArrowRight,
    surfaces: paletteAndRibbon, enabled: alwaysEnabled, shortcut: 'camera.viewFront',
    run: () => { useViewerStore.getState().cameraCallbacks.setPresetView?.('front'); },
  },
  {
    id: 'view:back', labelKey: 'commandPalette.view.back.label', ribbonLabelKey: 'cameraCommands.viewBack.label', ribbonTooltipKey: 'cameraCommands.viewBack.tooltip',
    searchLabel: 'Back View', keywords: 'camera', category: 'View', icon: ArrowLeft,
    surfaces: paletteAndRibbon, enabled: alwaysEnabled, shortcut: 'camera.viewBack',
    run: () => { useViewerStore.getState().cameraCallbacks.setPresetView?.('back'); },
  },
  {
    id: 'view:left', labelKey: 'commandPalette.view.left.label', ribbonLabelKey: 'cameraCommands.viewLeft.label', ribbonTooltipKey: 'cameraCommands.viewLeft.tooltip',
    searchLabel: 'Left View', keywords: 'camera', category: 'View', icon: ArrowLeft,
    surfaces: paletteAndRibbon, enabled: alwaysEnabled, shortcut: 'camera.viewLeft',
    run: () => { useViewerStore.getState().cameraCallbacks.setPresetView?.('left'); },
  },
  {
    id: 'view:right', labelKey: 'commandPalette.view.right.label', ribbonLabelKey: 'cameraCommands.viewRight.label', ribbonTooltipKey: 'cameraCommands.viewRight.tooltip',
    searchLabel: 'Right View', keywords: 'camera', category: 'View', icon: ArrowRight,
    surfaces: paletteAndRibbon, enabled: alwaysEnabled, shortcut: 'camera.viewRight',
    run: () => { useViewerStore.getState().cameraCallbacks.setPresetView?.('right'); },
  },
  {
    id: 'view:world', labelKey: 'commandPalette.view.world.label', ribbonLabelKey: 'ribbon.view.world',
    searchLabel: 'Toggle 3D World Context',
    keywords: 'cesium globe earth satellite terrain georeference basemap context site',
    category: 'View', icon: Building2, surfaces: paletteAndRibbon,
    enabled: (state: SurfaceCommandState) => state.cesiumAvailable === true,
    run: toggleWorldContext,
  },
  {
    id: 'view:sun-study', labelKey: 'viewportLighting.sunSkyPanel.sunStudy.title',
    searchLabel: 'Sun study', keywords: 'sunlight shadows solar date time daylight roof',
    category: 'View', icon: Sun, surfaces: paletteAndRibbon, enabled: alwaysEnabled,
    run: ({ surface }: SurfaceCommandContext) => {
      const state = useViewerStore.getState();
      setStudyEnabled(true);
      state.openWorkspacePanel('environment', surface);
    },
  },
  {
    id: 'view:lighting', labelKey: panelTitleKey('environment'), ribbonTooltipKey: 'ribbon.view.lightingTooltip',
    keywords: 'sun sky lighting shadow solar daylight study environment preset hdri panel',
    category: 'View', icon: Sun, surfaces: paletteAndRibbon, enabled: alwaysEnabled,
    run: ({ surface }: SurfaceCommandContext) => {
      useViewerStore.getState().toggleWorkspacePanel('environment', surface);
    },
  },
  {
    id: 'view:spacemouse', labelKey: 'commandPalette.view.spacemouse.label', ribbonLabelKey: 'ribbon.view.spaceMouse', ribbonTooltipKey: 'ribbon.view.spaceMouseTooltip',
    searchLabel: 'SpaceMouse',
    keywords: '3dconnexion space mouse navigator webhid 3d input device controller preferences settings',
    category: 'View', icon: Orbit, surfaces: paletteAndRibbon, enabled: alwaysEnabled,
    run: () => { openSettings('display'); },
  },
  {
    id: 'view:site', labelKey: 'ribbon.view.siteGroup',
    keywords: 'site location georeference coordinate system placement map context layers environment',
    category: 'View', icon: Globe, surfaces: paletteAndRibbon, enabled: alwaysEnabled,
    run: ({ surface }: SurfaceCommandContext) => {
      void import('@/lib/site-context/site-context-command')
        .then(({ openSiteWorkspace }) => openSiteWorkspace('location', surface))
        .catch((error: unknown) => handleChunkImportError(error, 'site-context-command'));
    },
  },
  {
    id: 'view:site-context', labelKey: 'siteContext.palette.label', ribbonLabelKey: 'siteContext.ribbon.label', ribbonTooltipKey: 'siteContext.ribbon.tooltip',
    keywords: 'site context terrain parcel cadastre swisstopo swiss gis surroundings neighbours buildings georeference', category: 'View', icon: Mountain,
    surfaces: paletteAndRibbon, enabled: alwaysEnabled,
    run: ({ surface }: SurfaceCommandContext) => {
      void import('@/lib/site-context/site-context-command')
        .then(({ openSiteContext }) => openSiteContext(surface))
        .catch((error: unknown) => handleChunkImportError(error, 'site-context-command'));
    },
  },
  {
    id: 'view:flood-check', labelKey: 'floodCheck.palette.label', ribbonLabelKey: 'floodCheck.ribbon.label', ribbonTooltipKey: 'floodCheck.ribbon.tooltip',
    keywords: 'flood surface runoff overland flow water hazard rain bafu swiss gis check', category: 'View', icon: Droplets,
    surfaces: paletteAndRibbon, enabled: alwaysEnabled,
    run: ({ surface }: SurfaceCommandContext) => {
      void import('@/lib/site-context/site-context-command')
        .then(({ openFloodCheck }) => openFloodCheck(surface))
        .catch((error: unknown) => handleChunkImportError(error, 'site-context-command'));
    },
  },
] as const satisfies readonly SurfaceCommandDefinition[];
type SurfaceCommandEntry =
  | (typeof FILE_AND_VIEW_SURFACE_COMMANDS)[number]
  | (typeof CAMERA_ORIENTATION_COMMANDS)[number]
  | (typeof LOAD_SURFACE_COMMANDS)[number]
  | (typeof MODEL_EDIT_SURFACE_COMMANDS)[number]
  | (typeof DESTINATION_SURFACE_COMMANDS)[number]
  | (typeof TOOL_SURFACE_COMMANDS)[number]
  | (typeof PANEL_SURFACE_COMMANDS)[number]
  | (typeof WORKSPACE_SURFACE_COMMANDS)[number]
  | (typeof RIBBON_VIEW_SURFACE_COMMANDS)[number]
  | (typeof RIBBON_FILE_SURFACE_COMMANDS)[number]
  | (typeof RIBBON_ELEMENTS_SURFACE_COMMANDS)[number]
  | (typeof RIBBON_AUTHOR_SURFACE_COMMANDS)[number]
  | (typeof MOBILE_SURFACE_COMMANDS)[number]
  | (typeof CONTEXT_SURFACE_COMMANDS)[number]
  | (typeof VISIBILITY_SURFACE_COMMANDS)[number];
export type SurfaceCommandId = SurfaceCommandEntry['id'];
/** The ids whose definition declares `surface`, resolved at compile time (#5878). */
export type SurfaceCommandIdFor<Surface extends CommandSurface> = SurfaceCommandEntry extends infer Entry
  ? Entry extends { readonly id: infer Id; readonly surfaces: readonly (infer Declared)[] }
    ? (Surface extends Declared ? Id : never) : never
  : never;
export const SURFACE_COMMANDS: readonly (SurfaceCommandDefinition & { id: SurfaceCommandId })[] = [
  ...FILE_AND_VIEW_SURFACE_COMMANDS,
  ...CAMERA_ORIENTATION_COMMANDS,
  ...LOAD_SURFACE_COMMANDS,
  ...DESTINATION_SURFACE_COMMANDS,
  ...TOOL_SURFACE_COMMANDS,
  ...MODEL_EDIT_SURFACE_COMMANDS,
  ...PANEL_SURFACE_COMMANDS,
  ...WORKSPACE_SURFACE_COMMANDS,
  ...RIBBON_VIEW_SURFACE_COMMANDS,
  ...RIBBON_FILE_SURFACE_COMMANDS,
  ...RIBBON_ELEMENTS_SURFACE_COMMANDS,
  ...RIBBON_AUTHOR_SURFACE_COMMANDS,
  ...MOBILE_SURFACE_COMMANDS,
  ...CONTEXT_SURFACE_COMMANDS,
  ...VISIBILITY_SURFACE_COMMANDS,
];

export function surfaceCommand<const Id extends SurfaceCommandId>(
  id: Id,
  surface: CommandSurface,
): SurfaceCommandDefinition & { readonly id: Id };
export function surfaceCommand(id: SurfaceCommandId, surface: CommandSurface): SurfaceCommandDefinition {
  const definition = SURFACE_COMMANDS.find((command) => command.id === id);
  if (!definition) throw new Error(`Unknown surface command: ${id}`);
  if (!definition.surfaces.some((registered) => registered === surface)) throw new Error(`${id} is not registered for ${surface}`);
  return definition;
}

const hasWords = (key: string): key is keyof typeof commandWordsEn => Object.hasOwn(commandWordsEn, key);

/** What people type for this command besides its name, in the active language. */
function wordsFor(id: string): string | undefined {
  const key = `commandPalette.words.${id}`;
  return hasWords(key) ? t(key) : undefined;
}

/** One row projection for the palette and mobile command menus. */
export function commandRowFromDefinition(
  command: SurfaceCommandDefinition,
  context: SurfaceCommandContext,
): Command {
  return {
    id: command.id,
    label: command.searchLabel ?? resolveEnglish(command.labelKey),
    labelKey: command.labelKey,
    detailKey: command.detailKey,
    keywords: command.keywordsKey ? `${command.keywords} ${t(command.keywordsKey)}` : command.keywords,
    words: wordsFor(command.id),
    category: command.category,
    icon: command.icon,
    shortcut: command.shortcut,
    immediate: command.immediate,
    registryOwned: true,
    action: () => runSurfaceCommand(command, context),
  };
}
