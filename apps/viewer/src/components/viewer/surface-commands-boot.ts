/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single source of truth for the ten surface commands mounted on initial
 * desktop boot (`RibbonToolbar` header + `HomeTab`). Re-used inside the full
 * command arrays in `surface-command-registry.ts` so every command is defined
 * once while keeping palette-only and non-Home tab command definitions off the
 * cold startup bundle.
 */

import {
  Crosshair, Home, MapPin, MousePointer2, PenLine, PersonStanding, Ruler, Scissors, Settings, StickyNote,
} from 'lucide-react';
import { useViewerStore } from '@/store';
import { goHomeFromStore } from '@/store/homeView';
import { openSettings } from '@/lib/settings/open-settings';
import { openRepositionModels } from '@/lib/model-placement/commands';
import { toggleWalkStartPick } from './walk/walkStart';
import { registerSurfaceCommands } from './surface-command-lookup';
import type { SurfaceCommandDefinition, SurfaceCommandState } from './surface-command-types';

const alwaysEnabled = (_state: SurfaceCommandState): boolean => true;
const editable = (state: SurfaceCommandState): boolean => state.canEditInSession;
const paletteMobileRibbon = ['palette', 'mobile', 'ribbon'] as const;

export const BOOT_VIEW_HOME_COMMAND = {
  id: 'view:home', labelKey: 'commandPalette.view.home.label', ribbonLabelKey: 'ribbon.home.home', ribbonTooltipKey: 'ribbon.home.homeTooltip',
  searchLabel: 'Home', keywords: 'isometric fit camera', category: 'View', icon: Home,
  surfaces: ['palette', 'mobile', 'ribbon'] as const, enabled: alwaysEnabled, shortcut: 'camera.home' as const,
  mobileLabelKey: () => 'shellChrome.mobileToolbar.homeAriaLabel' as const,
  run: () => { goHomeFromStore(); },
} as const satisfies SurfaceCommandDefinition;

export const BOOT_PREF_SETTINGS_COMMAND = {
  id: 'pref:settings', labelKey: 'commandPalette.pref.settings.label', ribbonLabelKey: 'ribbon.view.settings', ribbonTooltipKey: 'ribbon.view.settingsTooltip',
  keywords: 'settings preferences options configure theme toolbar spacemouse',
  category: 'Preferences', icon: Settings, surfaces: ['palette', 'ribbon', 'mobile'] as const, enabled: alwaysEnabled,
  run: () => { openSettings(); },
} as const satisfies SurfaceCommandDefinition;

export const BOOT_TOOL_START_COMMANDS = [
  {
    id: 'tool:select', labelKey: 'commandPalette.tool.select.label', ribbonLabelKey: 'ribbon.home.select',
    searchLabel: 'Select', keywords: 'pick click pointer', category: 'Tools', icon: MousePointer2,
    surfaces: paletteMobileRibbon, enabled: alwaysEnabled, shortcut: 'tool.select',
    mobileLabelKey: () => 'shellChrome.mobileToolbar.selectTool',
    run: () => { useViewerStore.getState().setActiveTool('select'); },
  },
  {
    id: 'tool:walk', labelKey: 'commandPalette.tool.walk.label', ribbonLabelKey: 'ribbon.home.walk',
    searchLabel: 'Walk', keywords: 'first person navigate wasd', category: 'Tools', icon: PersonStanding,
    surfaces: paletteMobileRibbon, enabled: alwaysEnabled, shortcut: 'tool.walk',
    mobileLabelKey: () => 'shellChrome.mobileToolbar.walkMode',
    run: ({ surface }) => {
      const state = useViewerStore.getState();
      state.setActiveTool(surface === 'mobile' && state.activeTool === 'walk' ? 'select' : 'walk');
    },
  },
  {
    // Pick a spot on the model, then walk from there (#12224).
    id: 'tool:walkFromPoint', labelKey: 'commandPalette.tool.walkFromPoint.label', ribbonLabelKey: 'ribbon.home.walkFromPoint', ribbonTooltipKey: 'ribbon.home.walkFromPointTooltip',
    searchLabel: 'Walk from a point', keywords: 'first person place start spot click walkthrough', category: 'Tools', icon: MapPin,
    surfaces: ['palette', 'ribbon'], enabled: alwaysEnabled,
    run: () => { toggleWalkStartPick(); },
  },
  {
    id: 'model:reposition', labelKey: 'commandPalette.tool.reposition.label', ribbonLabelKey: 'ribbon.home.reposition', ribbonTooltipKey: 'ribbon.home.repositionTooltip',
    searchLabel: 'Reposition models', keywords: 'move align pointcloud origin offset translate',
    category: 'Tools', icon: Crosshair, surfaces: ['palette', 'ribbon'], enabled: alwaysEnabled,
    run: () => { openRepositionModels(); },
  },
  {
    id: 'tool:measure', labelKey: 'commandPalette.tool.measure.label', ribbonLabelKey: 'ribbon.home.measure',
    searchLabel: 'Measure', keywords: 'distance ruler dimension', category: 'Tools', icon: Ruler,
    surfaces: paletteMobileRibbon, enabled: alwaysEnabled, shortcut: 'tool.measure',
    mobileLabelKey: () => 'shellChrome.mobileToolbar.measureTool',
    run: () => { useViewerStore.getState().setActiveTool('measure'); },
  },
  {
    id: 'tool:section', labelKey: 'commandPalette.tool.section.label', ribbonLabelKey: 'ribbon.home.section',
    searchLabel: 'Section', keywords: 'clip cut plane', keywordsKey: 'commandPalette.paths.section', detailKey: 'commandPalette.paths.section', category: 'Tools', icon: Scissors,
    surfaces: paletteMobileRibbon, enabled: alwaysEnabled, shortcut: 'tool.section',
    mobileLabelKey: () => 'shellChrome.mobileToolbar.sectionTool',
    run: () => { useViewerStore.getState().setActiveTool('section'); },
  },
  {
    id: 'tool:annotate', labelKey: 'commandPalette.tool.annotate.label', ribbonLabelKey: 'ribbon.home.annotate',
    searchLabel: 'Annotate', keywords: 'pin note comment marker', category: 'Tools', icon: StickyNote,
    surfaces: ['palette', 'ribbon'], enabled: alwaysEnabled, shortcut: 'tool.annotate',
    run: () => { useViewerStore.getState().setActiveTool('annotate'); },
  },
] as const satisfies readonly SurfaceCommandDefinition[];

export const BOOT_EDIT_MODE_COMMAND = {
  id: 'tool:edit-mode', labelKey: 'commandPalette.tool.editMode.label', ribbonLabelKey: 'ribbon.author.editMode',
  searchLabel: 'Toggle Edit Mode', keywords: 'edit mode pen unlock readonly properties geometry author modify',
  category: 'Tools', icon: PenLine, surfaces: ['palette', 'ribbon'] as const, enabled: editable,
  shortcut: 'edit.toggleEditMode' as const,
  run: () => { useViewerStore.getState().toggleEditEnabled(); },
} as const satisfies SurfaceCommandDefinition;

export const BOOT_SURFACE_COMMANDS = [
  BOOT_VIEW_HOME_COMMAND,
  BOOT_PREF_SETTINGS_COMMAND,
  ...BOOT_TOOL_START_COMMANDS,
  BOOT_EDIT_MODE_COMMAND,
] as const satisfies readonly SurfaceCommandDefinition[];

registerSurfaceCommands(BOOT_SURFACE_COMMANDS);
