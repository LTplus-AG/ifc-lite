/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tour registry. Per-feature mini-tours land one PR at a time by adding a
 * definition file under `tours/` and listing it here; a tour that sets
 * `panel` automatically lights up that panel's header help button.
 */

import type { WorkspacePanelId } from '@/lib/panels/registry';
import { registerTourAnchorResolver } from './tour-store';
import { BCF_TOUR } from './tours/bcf';
import { CLASH_TOUR } from './tours/clash';
import { COMPARE_TOUR } from './tours/compare';
import { IDS_TOUR } from './tours/ids';
import { LAYERS_TOUR } from './tours/layers';
import { LENS_TOUR } from './tours/lens';
import { MEASURE_SECTION_TOUR } from './tours/measure-section';
import { RIBBON_TOUR } from './tours/ribbon';
import { SCRIPTING_TOUR } from './tours/scripting';
import { WELCOME_TOUR } from './tours/welcome';
import type { TourDefinition, TourId } from './types';

export const TOUR_REGISTRY: readonly TourDefinition[] = [
  WELCOME_TOUR,
  RIBBON_TOUR,
  MEASURE_SECTION_TOUR,
  IDS_TOUR,
  CLASH_TOUR,
  COMPARE_TOUR,
  LAYERS_TOUR,
  LENS_TOUR,
  SCRIPTING_TOUR,
  BCF_TOUR,
];

export function getTour(id: TourId): TourDefinition | undefined {
  return TOUR_REGISTRY.find((t) => t.id === id);
}

export function getToursForPanel(panel: WorkspacePanelId): TourDefinition[] {
  return TOUR_REGISTRY.filter((t) => t.panel === panel);
}

registerTourAnchorResolver((id, stepIndex) => getTour(id)?.steps[stepIndex]?.anchor ?? null);
