/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bridges the overlay design tokens (#5483, `overlay-theme.ts`) to the
 * renderer's own colour uniforms (#5484, `Renderer.setOverlayTheme`). Pure
 * mapping, no renderer/store access, so it is trivial to unit-test: given a
 * theme name, which token feeds which `OverlayTheme` field, and in which
 * colour space (`Renderer`'s `OverlayTheme` documents the convention per
 * field — `selection` wants true linear-light RGBA because it feeds the
 * lit, ACES-tonemapped pipeline; every other field wants sRGB-direct RGBA
 * because it feeds an unlit pipeline that writes straight to the swapchain,
 * the same convention the token hex values themselves use).
 *
 * The selection and hover come from the 3D highlight groups
 * (`highlight-primary` / `highlight-secondary`, see `OVERLAY_PALETTES`);
 * `overlay-accent` is the section-plane preview (one accent tint for every
 * axis, #5484). Passive
 * marks are ink, so every overlay LINE channel (section-cut outline,
 * IfcAnnotation, alignment, IfcGrid, DXF / LandXML) takes `overlay-ink`, but
 * for the roads.
 */

import type { OverlayTheme as RendererOverlayTheme } from '@ifc-lite/renderer';
import type { ThemeMode } from '@/store/slices/uiSlice';
import { OVERLAY_PALETTES, tokenToLinearRgba, tokenToRgba } from './overlay-theme';

/**
 * The roads on a terrain. They are background, so they stay grey: asphalt on the pale ground of
 * the site-context styles, and a light line with a dark edge on an image, which can have any
 * colour. Not tokens: the ground does not change with the theme.
 */
const ROADS = {
  onSurface: { line: [0.29, 0.27, 0.25, 1] },
  onImage: { line: [0.93, 0.91, 0.87, 1], casing: [0.27, 0.26, 0.24, 1] },
} as const;

/** The renderer `OverlayTheme` for `theme`, from the design tokens. `roadsOnImage`: an image is drawn on the terrain. */
export function rendererOverlayTheme(theme: ThemeMode, roadsOnImage = false): RendererOverlayTheme {
  const palette = OVERLAY_PALETTES[theme];
  return {
    selection: tokenToLinearRgba(palette['highlight-primary']),
    selectionOutline: tokenToRgba(palette['highlight-primary']),
    hoverOutline: tokenToRgba(palette['highlight-secondary']),
    sectionPlane: tokenToRgba(palette['overlay-accent']),
    overlayLine: tokenToRgba(palette['overlay-ink']),
    clashA: tokenToRgba(palette['clash-a']),
    clashB: tokenToRgba(palette['clash-b']),
    clashOverlap: tokenToRgba(palette['clash-overlap']),
    roads: roadsOnImage ? ROADS.onImage : ROADS.onSurface,
  };
}
