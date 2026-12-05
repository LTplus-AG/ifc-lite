/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Render panel's glyph (#12386): the ribbon's custom Render icon
 * (`src/icons/render.svg`: a viewfinder framing a small house with a glint
 * on its glass, and a sparkle) redrawn on lucide's 24-unit grid and 2-unit
 * stroke with `createLucideIcon`, because the panel registry, the rail and
 * the palette take a `LucideIcon`, and the registry must not import the
 * `@/icons` house set (it ships in the viewer-embed bundle too).
 */

import { createLucideIcon } from 'lucide-react';

export const RenderPanelIcon = createLucideIcon('render-panel', [
  ['path', { d: 'M3 7V3h4', key: 'corner-nw' }],
  ['path', { d: 'M17 3h4v4', key: 'corner-ne' }],
  ['path', { d: 'M21 17v4h-4', key: 'corner-se' }],
  ['path', { d: 'M7 21H3v-4', key: 'corner-sw' }],
  ['path', { d: 'M7 19v-6l5-4 5 4v6z', key: 'house' }],
  ['path', { d: 'm10 17 2-2', key: 'glint' }],
  ['path', { d: 'M17 5.5v3M15.5 7h3', key: 'sparkle' }],
]);
