/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared types for the command-palette command table, split across
 * `commandPaletteCommandsCore.ts` and `commandPaletteCommandsPanels.ts`
 * (#4918 slice 3) so neither half of the table needs to import from the
 * other just to share `CommandPaletteBuildParams`.
 */

import type { CommandContribution, SlotContribution } from '@ifc-lite/extensions';
import type { ExtensionHostService } from '@/services/extensions/host.js';
import type { RecentFileEntry } from '@/lib/recent-files';
import type { BottomPanelId } from '@/lib/panels/bottom-panels';
import type { TranslationKey, TranslationParameters } from '@/i18n';
import { resolveEnglish } from '@/i18n/registry';
import { panelTitleKey, type WorkspacePanelId } from '@/lib/panels/registry';
import type { ExportRequest } from './useExportRunner';
import type { ExtensionExporter } from '@/components/extensions/useExtensionExporters';

export type RightPanel =
  | 'bcf' | 'validation' | 'lens' | 'clash' | 'compare' | 'cost' | 'extensions' | 'layers'
  | 'collab' | 'sources' | 'zones' | 'loadReport' | 'appearance' | 'pointclouds' | 'measurements' | 'changes' | 'model' | 'changeSets' | 'semantic' | 'review' | 'assistant' | 'idsStudio' | 'influx';

import type { SurfaceCommandContext } from './surface-command-types';

export interface CommandPaletteBuildParams {
  surfaceContext?: Omit<SurfaceCommandContext, 'surface'>;
  execute: (code: string) => void;
  recentFiles: RecentFileEntry[];
  cachedNames: React.MutableRefObject<Set<string>>;
  extensionCommands: SlotContribution<CommandContribution>[];
  extensionHost: ExtensionHostService | null;
  /** A deferred row must not invoke a host replaced by its React provider. */
  extensionHostIsCurrent?: () => boolean;
  canEditInSession: boolean;
  cesiumAvailable: boolean;
  renderActive?: boolean;
  activateRightPanel: (panel: RightPanel) => void;
  activateBottomPanel: (panel: BottomPanelId) => void;
  /** Runs an Export row through the toolbars' handlers and dialogs (`useExportRunner`). */
  runExport: (request: ExportRequest) => void;
  /** Installed extension exporters, offered as Export rows (#5838). */
  extensionExporters?: readonly ExtensionExporter[];
}

/** `labelKey` shorthand: every row that shows fixed UI copy sets exactly
 *  one of these two shapes; rows built from runtime content omit it and
 *  render `label` as-is (see `commandPaletteCommandsCore.ts`'s docblock). */
export function withKey(labelKey: TranslationKey, labelKeyParams?: TranslationParameters) {
  return { labelKey, labelKeyParams };
}

/** Display and English search text from the one workspace-panel name. */
export function withPanelTitle(id: WorkspacePanelId) {
  const labelKey = panelTitleKey(id);
  return { labelKey, label: resolveEnglish(labelKey) };
}
