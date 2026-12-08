/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { DEFAULT_SECTION_CONFIG, type SectionConfig } from './types.js';

/**
 * Create a section configuration from simple parameters. Its own module, not
 * next to `Drawing2DGenerator`, so a bundler that tree-shakes the package root
 * (or code importing this module directly) can build a config without loading
 * the generator. An unbundled import from the package root still loads it.
 */
export function createSectionConfig(
  axis: 'x' | 'y' | 'z',
  position: number,
  options: Partial<Omit<SectionConfig, 'plane'>> = {},
): SectionConfig {
  return {
    plane: {
      axis,
      position,
      flipped: false,
    },
    ...DEFAULT_SECTION_CONFIG,
    ...options,
  };
}
