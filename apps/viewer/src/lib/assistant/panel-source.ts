/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight panel → assistant-source resolver and lazy click launcher.
 *
 * Kept separate from `adapters/registry.ts` so panels rendered at boot
 * (Properties, Hierarchy) can show or hide their "Discuss with AI" action
 * without pulling the evidence-capture adapters and their feature packages
 * into the startup bundle.
 */

import type { ViewerState } from '@/store';
import type { WorkspacePanelId } from '@/lib/panels/registry';
import { useValidationSourceChoice } from '@/lib/validation/validation-source-choice';
import type { AssistantSource } from './sources';

const DUPLICATES_RULE_ID = 'duplicates';

const STATIC_PANEL_SOURCE: Partial<Record<WorkspacePanelId, AssistantSource>> = {
  bcf: 'bcf',
  changes: 'changes',
  changeSets: 'changeSets',
  charts: 'charts',
  compare: 'compare',
  cost: 'cost',
  document: 'document',
  drawing: 'drawingMeasurements',
  flow: 'flow',
  gantt: 'schedule',
  hierarchy: 'selection',
  layers: 'layerDiff',
  lens: 'lens',
  lists: 'lists',
  loadReport: 'loadReport',
  measurements: 'measurements',
  placement: 'placement',
  pointclouds: 'deviation',
  properties: 'selection',
  review: 'review',
  script: 'script',
  semantic: 'semantic',
  zones: 'zones',
};

/** The source a panel's Discuss with AI attaches now, or null when the panel has none. */
export function resolvePanelSource(panel: WorkspacePanelId | null, state: ViewerState): AssistantSource | null {
  if (!panel) return null;
  if (panel === 'clash') {
    const result = state.clashResult;
    const isDuplicate = result !== null && result.rulesRun.length === 1 && result.rulesRun[0].id === DUPLICATES_RULE_ID;
    return isDuplicate ? 'duplicates' : 'clash';
  }
  if (panel === 'validation') {
    const choice = useValidationSourceChoice.getState().choice;
    if (choice === 'manual') return 'manualChecklist';
    if (choice === null || choice === state.idsValidationReport?.source.kind) return 'validation';
    return null;
  }
  return STATIC_PANEL_SOURCE[panel] ?? null;
}

type AssistantLauncher = (source: AssistantSource, panel: WorkspacePanelId | null) => void;
let installedLauncher: AssistantLauncher | null = null;

/** Installed by `evidence.ts` once the assistant evidence module is loaded. */
export function registerAssistantLauncher(launcher: AssistantLauncher): void {
  installedLauncher = launcher;
}

/**
 * Capture frozen evidence and open the assistant for `source`. Runs
 * synchronously once the assistant evidence module is loaded; before then,
 * loads `evidence.ts` on demand.
 */
export function launchAssistantForSource(source: AssistantSource, panel: WorkspacePanelId | null): void {
  if (installedLauncher) {
    installedLauncher(source, panel);
    return;
  }
  void import('./evidence')
    .then(({ launchAssistant }) => launchAssistant(source, panel))
    .catch((error: unknown) => {
      console.error('[AssistantAction] Failed to load assistant launcher:', error);
    });
}
