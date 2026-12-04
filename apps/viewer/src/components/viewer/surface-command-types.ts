/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Type-only command contract shared by the catalogue and its surface adapters (#5870). */

import type { TranslationKey, TranslationParameters } from '@/i18n';
import type { BottomPanelId } from '@/lib/panels/bottom-panels';
import type { PanelGroup, WorkspacePanelId } from '@/lib/panels/registry';
import type { ThemeMode } from '@/store/slices/uiSlice';
import type { ProjectionMode } from '@/store/types';
import type { Command } from './commandPaletteSearch';
import type { RightPanel } from './commandPaletteCommandsTypes';
import type { ExportRequest } from './useExportRunner';

export type CommandSurface = 'palette' | 'ribbon' | 'context' | 'mobile';

export interface SurfaceCommandContext {
  surface: CommandSurface;
  execute?: (code: string) => void;
  resetColors?: () => void;
  activateRightPanel?: (panel: RightPanel) => void;
  activateBottomPanel?: (panel: BottomPanelId) => void;
  runExport?: (request: ExportRequest) => void;
  /** Reject a row captured before the mounted file owner was replaced/unmounted. */
  fileHostIsCurrent?: () => boolean;
  openFiles?: () => void;
  addModel?: () => void;
  /** The phone's activity tray dialog (#6925); the status bar hosts it elsewhere. */
  openActivity?: () => void;
  refreshModels?: () => Promise<void>;
  openShareDialog?: () => void;
  startBlank?: () => void;
  loadRecovery?: import('@/hooks/loadRecoveryActions').LoadRecoveryBinding;
  /** The context menu owns the current entity and supplies its target-specific action. */
  contextAction?: () => void;
  /** Explicit focus return target for the selected-entity destination. */
  entityActionsLauncher?: () => HTMLElement | null;
  addSectionPlane?: (kind: import('./tools/sectionAddActions').AddKind) => boolean;
  sectionAddUnavailable?: (kind: import('./tools/sectionAddActions').AddKind) => TranslationKey | undefined;
  toolHostIsCurrent?: () => boolean;
  openBulkProperties?: (launcher?: HTMLElement | null) => void;
  openImportData?: (launcher?: HTMLElement | null) => void;
  openClassFilter?: (launcher?: HTMLElement | null) => void;
  /** The structural derivation's review dialog (#9668). */
  openStructuralDerivation?: (launcher?: HTMLElement | null) => void;
}

export interface SurfaceCommandState {
  canEditInSession: boolean;
  cesiumAvailable?: boolean;
  renderActive?: boolean;
  collabEnabled?: boolean;
  projectionMode?: ProjectionMode;
  theme?: ThemeMode;
  contextEntityType?: string;
}

export interface SurfaceCommandDefinition {
  id: string;
  /** Panel commands project this metadata from the workspace-panel registry. */
  panelId?: WorkspacePanelId;
  panelGroup?: PanelGroup;
  labelKey: TranslationKey;
  /** Legacy English search text; display always uses labelKey. */
  searchLabel?: string;
  keywords: string;
  keywordsKey?: TranslationKey;
  /** Visible child path for a destination, using the existing palette detail presentation. */
  detailKey?: TranslationKey;
  category: Command['category'];
  icon: Command['icon'];
  /** State-dependent mobile text/icon live here, alongside the action. */
  mobileLabelKey?: (state: SurfaceCommandState) => TranslationKey;
  mobileIcon?: (state: SurfaceCommandState) => Command['icon'];
  ribbonLabelKey?: TranslationKey;
  ribbonTooltipKey?: TranslationKey;
  contextLabelKey?: TranslationKey;
  contextLabelParams?: (state: SurfaceCommandState) => TranslationParameters;
  contextIcon?: Command['icon'];
  contextShortcut?: Command['shortcut'];
  surfaces: readonly CommandSurface[];
  enabled: (state: SurfaceCommandState) => boolean;
  run: (context: SurfaceCommandContext) => void;
  shortcut?: Command['shortcut'];
  immediate?: boolean;
}
