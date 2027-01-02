/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One symbol per function: the ribbon, the right edge, the panel menus and the command search all
 * draw from here. Kept out of `lib/panels/registry` because that also ships in the viewer-embed
 * bundle, which cannot resolve `@/icons`. A panel or command without a house icon keeps the one
 * from its registry.
 */
import type { ElementType } from 'react';
import {
  AddFile, Annotate, Appearance, BackView, BottomView, Centreline, Changes, ChangeSets, Chart, Check, Clash, Class, ClassVisibility,
  CloudSources, CollabsRoom, CollectionVisibility, Coloring, Compare, CopyGuid, Cost, DisplayAll, Document, Drawing,
  EditElement, EditProperty, ElementTooltips, EntityActions, Extension, FitAll, FloodCheck, FloorPlan, Flow, FocusSelected,
  FollowWork, FrontView, Group, HideSelected, Home, HoverOutline, IdsStudio, ImportData, IsolateSelected, Issue, Layer, LeftView,
  LifeCycle, Lighting, LinkedRecords, List, LoadReport, Material, Measure, ModelTags, Move, Opacity, OpenFederationSetup,
  OpenFile, Orthographic, Profiles, Properties, Redo, Refresh, Render, Reposition, ResetColors, ResetTransparency, Review,
  RightView, RotateLeft, RotateRight, SaveFederationSetup, Schedule, Script, Search, Section, Select, Settings, Share,
  SiteContext, Spatial, SunStudy, TopView, Transparent, Type, Undo, Viewpoint, Walk, World, Zones, ZoomIn, ZoomOut,
} from '@/icons';
import { getPanelDef, type WorkspacePanelId } from '@/lib/panels/registry';
import type { SurfaceCommandDefinition, SurfaceCommandId } from './surface-command-registry';

const PANEL_ICONS: Partial<Record<WorkspacePanelId, ElementType>> = {
  hierarchy: Spatial, properties: Properties, review: Review, bcf: Issue, lists: List, measurements: Measure,
  validation: Check, idsStudio: IdsStudio, clash: Clash, compare: Compare, loadReport: LoadReport, lens: Coloring,
  cost: Cost, lca: LifeCycle, gantt: Schedule, charts: Chart, zones: Zones,
  drawing: Drawing, document: Document, appearance: Appearance, presentation: Viewpoint, render: Render,
  site: World, placement: Reposition, environment: Lighting, solarAnalysis: SunStudy,
  script: Script, flow: Flow, extensions: Extension,
  collab: CollabsRoom, sources: CloudSources, layers: Layer, semantic: LinkedRecords, changes: Changes, changeSets: ChangeSets,
};

const COMMAND_ICONS: Partial<Record<SurfaceCommandId, ElementType>> = {
  'file:open': OpenFile, 'file:add-model': AddFile, 'file:refresh': Refresh, 'file:share': Share,
  'file:model-tags': ModelTags, 'file:save-federation-setup': SaveFederationSetup, 'file:open-federation-setup': OpenFederationSetup,
  'model:reposition': Reposition, 'model:plan': FloorPlan,
  'author:undo': Undo, 'author:redo': Redo, 'author:bulk-properties': EditProperty, 'author:import-data': ImportData,
  'panel:parametric': Script, 'extensions:flavors': Profiles,
  'tool:edit-mode': EditElement, 'tool:select': Select, 'tool:walk': Walk, 'tool:measure': Measure, 'tool:section': Section, 'tool:annotate': Annotate,
  'view:home': Home, 'view:fit': FitAll, 'view:frame': FocusSelected, 'view:projection': Orthographic,
  'view:top': TopView, 'view:bottom': BottomView, 'view:front': FrontView, 'view:back': BackView, 'view:left': LeftView, 'view:right': RightView,
  'view:zoom-in': ZoomIn, 'view:zoom-out': ZoomOut, 'view:rotate-left': RotateLeft, 'view:rotate-right': RotateRight,
  'view:save-host-view': Viewpoint, 'view:lighting': Lighting, 'view:sun-study': SunStudy, 'view:render': Render,
  'view:centreline': Centreline, 'view:world': World, 'view:move-georef': Move, 'view:site': World, 'view:site-context': SiteContext,
  'view:flood-check': FloodCheck, 'view:follow-work': FollowWork,
  'vis:show': DisplayAll, 'vis:hide': HideSelected, 'vis:isolate': IsolateSelected, 'vis:transparent': Transparent,
  'vis:opacity-menu': Opacity, 'vis:reset-transparency': ResetTransparency, 'vis:toggle-presentation': Viewpoint,
  'vis:toggle-iso': CollectionVisibility, 'vis:reset-colors': ResetColors,
  'context:copy-global-id': CopyGuid,
  'elements:entity-actions': EntityActions, 'elements:class-filter': ClassVisibility, 'elements:search': Search,
  'elements:spatial': Spatial, 'elements:class': Class, 'elements:type': Type, 'elements:materials': Material,
  'elements:groups': Group, 'elements:presentation-layers': Layer,
  'pref:settings': Settings, 'pref:tooltips': ElementTooltips, 'pref:hover-outline': HoverOutline,
};

/** The symbol of a panel, wherever it is named. */
export function panelIcon(id: WorkspacePanelId): ElementType | undefined {
  return PANEL_ICONS[id] ?? getPanelDef(id)?.Icon;
}

/** The symbol of a command: its own, its panel's, or the one from the registry. */
export function commandIcon(command: Pick<SurfaceCommandDefinition, 'panelId' | 'icon'> & { id: string }): ElementType {
  return COMMAND_ICONS[command.id as SurfaceCommandId]
    ?? (command.panelId && PANEL_ICONS[command.panelId])
    ?? command.icon;
}
