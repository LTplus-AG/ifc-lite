/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The colourings that come with the viewer, named in the user's language.
 * A name somebody has changed stays as written.
 */

import { BUILTIN_LENSES, type Lens, type LensRule } from '@ifc-lite/lens';
import type { TranslationKey } from '@/i18n';

const NAME_KEYS = {
  'lens-by-class': 'lensPanel.preset.byClass',
  'lens-structural': 'lensPanel.preset.structural',
  'lens-envelope': 'lensPanel.preset.envelope',
  'lens-openings': 'lensPanel.preset.openings',
  'lens-by-stage': 'lensPanel.preset.byStage',
  'lens-auto-material': 'lensPanel.preset.byMaterial',
  'lens-by-model': 'lensPanel.preset.byModel',
  'lens-by-zone': 'lensPanel.preset.byZone',
  col: 'lensPanel.preset.columns',
  beam: 'lensPanel.preset.beams',
  slab: 'lensPanel.preset.slabs',
  footing: 'lensPanel.preset.footings',
  roof: 'lensPanel.preset.roofs',
  curtwall: 'lensPanel.preset.curtainWalls',
  window: 'lensPanel.preset.windows',
  door: 'lensPanel.preset.doors',
  wall: 'lensPanel.preset.walls',
  stair: 'lensPanel.preset.stairs',
  ramp: 'lensPanel.preset.ramps',
  railing: 'lensPanel.preset.railings',
} as const satisfies Record<string, TranslationKey>;

const named = (id: string): id is keyof typeof NAME_KEYS => Object.hasOwn(NAME_KEYS, id);
const preset = (lensId: string) => BUILTIN_LENSES.find((lens) => lens.id === lensId);

export function shownLensName(lens: Pick<Lens, 'id' | 'name'>, t: (key: TranslationKey) => string): string {
  return preset(lens.id)?.name === lens.name && named(lens.id) ? t(NAME_KEYS[lens.id]) : lens.name;
}

export function shownRuleName(lensId: string, rule: Pick<LensRule, 'id' | 'name'>, t: (key: TranslationKey) => string): string {
  const original = preset(lensId)?.rules.find(({ id }) => id === rule.id);
  return original?.name === rule.name && named(rule.id) ? t(NAME_KEYS[rule.id]) : rule.name;
}
