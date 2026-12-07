/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which registered commands this page offers (see `lib/features`).
 *
 * A command belongs to the feature named here, and a panel command also to
 * its panel's feature (`lib/panels/availability.ts`). A command with neither
 * is part of the baseline. Every projection of the registry (palette rows,
 * ribbon buttons, context-menu items, the mobile toolbar) asks
 * `isSurfaceCommandAvailable` and renders nothing for a command that is off.
 */

import { isFeatureEnabled, type FeatureId } from '@/lib/features';
import { toolFeatureRows } from '@/lib/features/tools';
import { isPanelAvailable, PANEL_FEATURE } from '@/lib/panels/availability';
import type { WorkspacePanelId } from '@/lib/panels/registry';
import type { SurfaceCommandDefinition } from './surface-command-types';
import { tryLookupSurfaceCommand } from './surface-command-lookup';
import type { SurfaceCommandId } from './surface-command-registry';

/** A command with several features needs all of them on. */
export const COMMAND_FEATURE: Readonly<Partial<Record<SurfaceCommandId, FeatureId | readonly FeatureId[]>>> = {
  // `tool:<name>` rows, the authoring tools included, come from `lib/features/tools`.
  ...toolFeatureRows('tool:'),
  // Walk from a point ends in the Walk tool: off with it (#12224).
  'tool:walkFromPoint': 'tools.walk',

  // Panel commands without a `panelId` take their panel's feature from PANEL_FEATURE.
  'view:lighting': PANEL_FEATURE.environment,
  'view:render': 'view.render',
  'vis:save-view': PANEL_FEATURE.presentation,
  'vis:toggle-presentation': PANEL_FEATURE.presentation,

  'schedule:generate': PANEL_FEATURE.gantt,
  'schedule:toggle-animation': PANEL_FEATURE.gantt,
  'schedule:reset': PANEL_FEATURE.gantt,

  'file:open': 'files.local',
  'file:add-model': 'files.local',
  'file:refresh': 'files.local',
  'file:save-federation-setup': 'files.federation-setup',
  'file:open-federation-setup': 'files.federation-setup',

  'model:reposition': 'edit.placement',
  // Georeferencing is written into the model, so it needs editing too.
  'view:move-georef': ['edit.placement', 'edit.model'],

  'file:new-blank': 'edit.model',
  'tool:edit-mode': 'edit.model',
  'context:delete': 'edit.model',

  // Authoring an extension is done by the AI in chat, a pane of the Script panel.
  'extensions:author': ['automate.extensions', 'ai.assistant', 'automate.scripting'],
  'extensions:flavors': 'automate.extensions',
  // The AI chat is a pane of the Script panel, so it needs scripting too.
  'panel:chat': 'ai.assistant',
  // The local agent bridge connects an AI agent; it opens from the Sources panel.
  'panel:agentBridge': 'ai.assistant',
  'file:share': 'collab.sessions',
  'settings:collaboration': 'collab.sessions',
  'settings:feature-flags': ['files.sources', 'files.oci-registry'],
  'context:export-anonymized': 'export.files',
  // 3D world context streams imagery and terrain from an outside service.
  'view:world': 'privacy.third-party',
  // Site context and the runoff map are fetched from geo.admin.ch on the user's click.
  'view:site-context': 'privacy.third-party',
  'view:flood-check': 'privacy.third-party',
  // The hub lists the available tours (`isTourAvailable`); the ribbon tour needs no sample.
  'learn:hub': 'help.tours',
};

/** Families of command ids (`measure:<mode>`, every `model:` command) belong to one feature; an exact row above wins. */
export const COMMAND_PREFIX_FEATURE: Readonly<Record<string, FeatureId>> = {
  'measure:': 'tools.measure',
  'measure-panel:': 'tools.measure',
  'section-add:': 'tools.section',
  'model:': 'edit.model',
  'author:': 'edit.model',
  'context:duplicate': 'edit.model',
};

const PREFIXES = Object.keys(COMMAND_PREFIX_FEATURE);

function commandFeatures(id: string): readonly FeatureId[] {
  const exact = (COMMAND_FEATURE as Partial<Record<string, FeatureId | readonly FeatureId[]>>)[id];
  if (exact) return typeof exact === 'string' ? [exact] : exact;
  const prefix = PREFIXES.find((candidate) => id.startsWith(candidate));
  return prefix ? [COMMAND_PREFIX_FEATURE[prefix]] : [];
}

export function isSurfaceCommandAvailable(command: Pick<SurfaceCommandDefinition, 'id' | 'panelId'>): boolean {
  if (!commandFeatures(command.id).every(isFeatureEnabled)) return false;
  return command.panelId === undefined || isPanelAvailable(command.panelId);
}

const PANEL_COMMAND_ALIASES: Readonly<Record<string, WorkspacePanelId>> = {
  'panel:tree': 'hierarchy',
  'panel:chat': 'script',
  'panel:agentBridge': 'sources',
};

function commandRefForAvailability(id: SurfaceCommandId): Pick<SurfaceCommandDefinition, 'id' | 'panelId'> {
  const registered = tryLookupSurfaceCommand(id);
  if (registered) return registered;
  if (id in PANEL_COMMAND_ALIASES) return { id, panelId: PANEL_COMMAND_ALIASES[id] };
  if (id.startsWith('panel:')) return { id, panelId: id.slice('panel:'.length) as WorkspacePanelId };
  return { id };
}

/**
 * Whether a ribbon group built from `commands` shows anything. Tabs leave out
 * a group (and its divider) when none of its commands is available, decided
 * from the same table at render time.
 */
export function anyRibbonCommandAvailable(commands: readonly SurfaceCommandId[]): boolean {
  return commands.some((id) => isSurfaceCommandAvailable(commandRefForAvailability(id)));
}

/** The AI chat is a pane of the Script panel, so it needs both `ai.assistant` and scripting. */
export function isAiChatAvailable(): boolean {
  return isSurfaceCommandAvailable({ id: 'panel:chat', panelId: 'script' });
}
