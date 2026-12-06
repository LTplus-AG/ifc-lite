/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight static metadata for tour launchers (`PanelTourButton`,
 * `TourInvite`) so they can render their button/invite without pulling the
 * full tour registry, step bodies, or controller into the boot bundle.
 */

import type { TranslationKey } from '@/i18n';
import type { WorkspacePanelId } from '@/lib/panels/registry';
import type { TOOL_IDS } from '@/lib/viewport-ui/tool-ids';
type ToolId = (typeof TOOL_IDS)[number];
import type { TourId } from './types';

export const WELCOME_TOUR_VERSION = 2;

export interface PanelTourMeta {
  readonly id: TourId;
  readonly panel: WorkspacePanelId;
  readonly titleKey: TranslationKey;
  readonly minutes: number;
  readonly version: number;
}

export interface TourAvailabilityMeta {
  readonly panels: readonly WorkspacePanelId[];
  readonly tools: readonly ToolId[];
  readonly needsSamples: boolean;
}

export const TOUR_AVAILABILITY_META: Readonly<Record<TourId, TourAvailabilityMeta>> = {
  welcome: { panels: ['properties'], tools: [], needsSamples: true },
  ribbon: { panels: [], tools: [], needsSamples: false },
  'measure-section': { panels: [], tools: ['measure', 'section'], needsSamples: true },
  ids: { panels: ['validation'], tools: [], needsSamples: true },
  clash: { panels: ['clash'], tools: [], needsSamples: true },
  compare: { panels: ['compare'], tools: [], needsSamples: true },
  layers: { panels: ['layers'], tools: [], needsSamples: true },
  lens: { panels: ['lens'], tools: [], needsSamples: true },
  scripting: { panels: ['script'], tools: [], needsSamples: true },
  bcf: { panels: ['bcf'], tools: [], needsSamples: true },
};

const PANEL_TOURS: readonly PanelTourMeta[] = [
  { id: 'ids', panel: 'validation', titleKey: 'tours.title.ids', minutes: 3, version: 1 },
  { id: 'clash', panel: 'clash', titleKey: 'tours.title.clash', minutes: 4, version: 1 },
  { id: 'compare', panel: 'compare', titleKey: 'tours.title.compare', minutes: 4, version: 1 },
  { id: 'layers', panel: 'layers', titleKey: 'tours.title.layers', minutes: 4, version: 1 },
  { id: 'lens', panel: 'lens', titleKey: 'tours.title.lens', minutes: 2, version: 1 },
  { id: 'scripting', panel: 'script', titleKey: 'tours.title.scripting', minutes: 3, version: 1 },
  { id: 'bcf', panel: 'bcf', titleKey: 'tours.title.bcf', minutes: 3, version: 1 },
];

export function getPanelToursMeta(panel: WorkspacePanelId): readonly PanelTourMeta[] {
  return PANEL_TOURS.filter((tour) => tour.panel === panel);
}
