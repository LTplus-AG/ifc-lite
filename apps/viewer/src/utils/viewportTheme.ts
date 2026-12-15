/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewport canvas colour per theme: the renderer's clear colour, mirrored by
 * the `--surface-canvas` shell token in `index.css`. Re-exported from
 * `viewportUtils.ts`.
 */

/**
 * The viewport canvas colour per theme, as sRGB hex. These mirror the
 * `--surface-canvas` shell tokens in `index.css` (#8802 R1; keep the two in
 * step by hand: nothing reads the CSS value at runtime). The canvas sits
 * one neutral step from the panel surface toward mid-grey, so the model area
 * reads as the workspace and white walls keep an edge against it.
 */
export const VIEWPORT_CANVAS_HEX = {
  light: '#e7e7e5',
  dark: '#232322',
} as const;

function hexToClearColor(hex: string): [number, number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255, 1];
}

/**
 * Get clear color based on theme
 * @param theme - 'light' or 'dark'
 * @returns RGBA clear color tuple
 */
export function getThemeClearColor(theme: 'light' | 'dark'): [number, number, number, number] {
  return hexToClearColor(VIEWPORT_CANVAS_HEX[theme]);
}
