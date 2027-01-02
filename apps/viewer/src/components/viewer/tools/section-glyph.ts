/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The ribbon's Section symbol (`src/icons/section.svg`: a box cut by a plane) on lucide's grid, for
 * the parked-section chip: that chip also ships in the viewer-embed bundle, which cannot resolve
 * `@/icons`. Same reason as `render-panel-icon`.
 */
import { createLucideIcon } from 'lucide-react';

export const SectionGlyph = createLucideIcon('section-cut', [
  ['path', { d: 'M12 2.5 20.5 7v10L12 21.5 3.5 17V7z', key: 'box' }],
  ['path', { d: 'M3.5 12 12 7.5l8.5 4.5-8.5 4.5z', key: 'plane' }],
]);
