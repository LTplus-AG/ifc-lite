/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useSyncExternalStore } from 'react';

export type SiteWorkspaceTab = 'location' | 'placement' | 'layers' | 'map' | 'environment';

export interface SiteWorkspaceRequest {
  modelId: string | null;
  tab: SiteWorkspaceTab;
  revision: number;
}

let request: SiteWorkspaceRequest = { modelId: null, tab: 'location', revision: 0 };
const listeners = new Set<() => void>();

export function requestSiteWorkspace(tab: SiteWorkspaceTab, modelId: string | null): void {
  request = { modelId, tab, revision: request.revision + 1 };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSiteWorkspaceRequest(): SiteWorkspaceRequest {
  return request;
}

export function useSiteWorkspaceRequest(): SiteWorkspaceRequest {
  return useSyncExternalStore(subscribe, getSiteWorkspaceRequest, getSiteWorkspaceRequest);
}

/** Whether the consolidated Site workspace panel is currently open anywhere (docked, split, floating, or popped out). */
export function isSiteWorkspaceOpen(state: {
  sidebarActivePanel: string;
  sidebarSecondaryPanel?: string | null;
  floatingPanels: ReadonlyArray<{ id: string }>;
  poppedOutIds: ReadonlyArray<string>;
}): boolean {
  return state.sidebarActivePanel === 'site'
    || state.sidebarSecondaryPanel === 'site'
    || state.floatingPanels.some((p) => p.id === 'site')
    || state.poppedOutIds.includes('site');
}

/** Surface placement inside Site → Placement when Site is open, else open the standalone Placement panel. A docked Site is uncovered if the sidebar is folded away. */
export function surfacePlacementWorkspace(
  state: Parameters<typeof isSiteWorkspaceOpen>[0] & { sidebarMode: string; rightPanelCollapsed: boolean; openPanelInHome: (id: 'placement' | 'site', source: 'programmatic') => void },
  modelId: string,
): void {
  if (!isSiteWorkspaceOpen(state)) {
    state.openPanelInHome('placement', 'programmatic');
    return;
  }
  requestSiteWorkspace('placement', modelId);
  const inOwnWindow = state.poppedOutIds.includes('site') || state.floatingPanels.some((p) => p.id === 'site');
  if (!inOwnWindow && (state.sidebarMode !== 'expanded' || state.rightPanelCollapsed)) state.openPanelInHome('site', 'programmatic');
}
