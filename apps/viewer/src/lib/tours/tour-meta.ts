/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light tour metadata and lazy launchers so eager start-screen and ribbon
 * chrome never pulls the tour registry, controller, ten tour definitions,
 * demo-kit loaders, or `@ifc-lite/ifcx` demo stack into the initial bundle.
 */

import { isFeatureEnabled } from '@/lib/features';
import { isPanelAvailable } from '@/lib/panels/availability';
import type { WorkspacePanelId } from '@/lib/panels/registry';
import type { TranslationKey } from '@/i18n';
import type { TourId, TourSource } from './types';

/** Version of `RIBBON_TOUR` (`tours/ribbon.ts`); single source of truth for notice dismissal. */
export const RIBBON_TOUR_VERSION = 1;

/** Version of `WELCOME_TOUR` (`tours/welcome.ts`); single source of truth for invite dismissal. */
export const WELCOME_TOUR_VERSION = 2;

export interface PanelTourMeta {
  readonly id: TourId;
  readonly panel: WorkspacePanelId;
  readonly titleKey: TranslationKey;
  readonly minutes: number;
  readonly version: number;
  readonly needsSamples: boolean;
}

/** Boot-light metadata for panel-attached tours, pinned to `TOUR_REGISTRY` by unit tests. */
export const PANEL_TOUR_META: readonly PanelTourMeta[] = [
  { id: 'ids', panel: 'validation', titleKey: 'tours.title.ids', minutes: 3, version: 1, needsSamples: true },
  { id: 'clash', panel: 'clash', titleKey: 'tours.title.clash', minutes: 4, version: 1, needsSamples: true },
  { id: 'compare', panel: 'compare', titleKey: 'tours.title.compare', minutes: 4, version: 1, needsSamples: true },
  { id: 'layers', panel: 'layers', titleKey: 'tours.title.layers', minutes: 4, version: 1, needsSamples: true },
  { id: 'lens', panel: 'lens', titleKey: 'tours.title.lens', minutes: 2, version: 1, needsSamples: true },
  { id: 'scripting', panel: 'script', titleKey: 'tours.title.scripting', minutes: 3, version: 1, needsSamples: true },
  { id: 'bcf', panel: 'bcf', titleKey: 'tours.title.bcf', minutes: 3, version: 1, needsSamples: true },
];

/** Mirrors `getToursForPanel(panelId).find(isTourAvailable)` without loading the tour registry. */
export function getAvailablePanelTourMeta(panelId: WorkspacePanelId): PanelTourMeta | undefined {
  if (!isFeatureEnabled('help.tours') || !isPanelAvailable(panelId)) return undefined;
  return PANEL_TOUR_META.find((tour) => tour.panel === panelId && (!tour.needsSamples || isFeatureEnabled('files.samples')));
}

/** Mirrors `isTourAvailable(RIBBON_TOUR)` without loading the tour registry. */
export function isRibbonTourAvailable(): boolean {
  return isFeatureEnabled('help.tours');
}

/** Mirrors `isTourAvailable(WELCOME_TOUR)` without loading the tour registry. */
export function isWelcomeTourAvailable(): boolean {
  return isFeatureEnabled('help.tours') && isFeatureEnabled('files.samples') && isPanelAvailable('properties');
}

/** Lazily load a tour controller and start `id`; returns whether the tour started. */
export function startTourWithLoader(
  loadController: () => Promise<{ startTour: (id: TourId, source: TourSource) => boolean | void }>,
  id: TourId,
  source: TourSource,
): Promise<boolean> {
  return Promise.resolve()
    .then(loadController)
    .then(({ startTour }) => startTour(id, source) !== false)
    .catch((err) => {
      console.warn('[tours] failed to load tour controller:', err);
      return false;
    });
}

/** Lazily load the tour controller chunk and start `id`; returns whether the tour started. */
export function startTourLazy(id: TourId, source: TourSource): Promise<boolean> {
  return startTourWithLoader(() => import('./controller'), id, source);
}

/** Lazily load `demo-kit` and open the bundled sample project via the file bus. */
export function loadDemoProjectLazy(): Promise<void> {
  return import('./demo-kit').then((m) => m.loadDemoProject());
}

/** Lazily load `demo-kit` and open the bundled sample project through `load`. */
export function loadDemoProjectViaLazy(load: (file: File) => unknown): Promise<void> {
  return import('./demo-kit').then((m) => m.loadDemoProjectVia(load));
}
