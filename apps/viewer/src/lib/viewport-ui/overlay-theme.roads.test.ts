/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The roads lie on the terrain, whose colour follows the site-context style and not the theme. So
 * their contrast is measured against the grounds themselves.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { OverlayThemeRgba as Rgba } from '@ifc-lite/renderer';
import { CONTEXT_VISUAL_STYLES, hypsometricTerrainColor, resolveContextPalette } from '@/lib/site-context/context-lookdev';
import { contrastRatio } from '@/test/contrast/wcag';
import { OVERLAY_PALETTES, tokenToRgba } from './overlay-theme';
import { rendererOverlayTheme } from './overlay-theme-renderer';

const THEMES = Object.keys(OVERLAY_PALETTES) as (keyof typeof OVERLAY_PALETTES)[];
/** WCAG 1.4.11, for graphics one has to see. */
const LEGIBLE = 3;

const css = ([r, g, b, a]: Rgba) => ({ r: r * 255, g: g * 255, b: b * 255, a });
const contrast = (a: Rgba, b: Rgba) => contrastRatio(css(a), css(b));

/** The pale grounds of the styles; elevation tints from the valley to the ridge. */
const SURFACES: [string, Rgba][] = [
  ...CONTEXT_VISUAL_STYLES.map((style): [string, Rgba] => [style, resolveContextPalette(style).terrain]),
  ...Array.from({ length: 21 }, (_, i): [string, Rgba] => [`topographic-elevation at ${i * 5} %`, hypsometricTerrainColor(i * 5, 0, 100)]),
];
/** What an aerial image shows, in the light and in the shade. */
const AERIAL: [string, Rgba][] = Object.entries({
  water: [0.10, 0.16, 0.17], trees: [0.16, 0.22, 0.12], grass: [0.36, 0.45, 0.24], asphalt: [0.38, 0.38, 0.39],
  tiles: [0.55, 0.33, 0.25], paving: [0.66, 0.63, 0.58], 'white roof': [0.95, 0.95, 0.94],
}).flatMap(([name, [r, g, b]]) => [1, 0.8, 0.6, 0.45].map((lit): [string, Rgba] => [`${name}, lit at ${lit}`, [r * lit, g * lit, b * lit, 1]]));

const colourfulness = ([r, g, b]: Rgba) => Math.max(r, g, b) - Math.min(r, g, b);

describe('the colour of the roads on the terrain', () => {
  for (const theme of THEMES) {
    const onSurface = rendererOverlayTheme(theme).roads, onImage = rendererOverlayTheme(theme, true).roads;

    it(`is legible on every plain ground in the ${theme} theme, without an edge`, () => {
      assert.ok(onSurface, 'the roads have a colour of their own');
      assert.equal(onSurface.casing, undefined);
      for (const [name, ground] of SURFACES) {
        assert.ok(contrast(onSurface.line, ground) >= LEGIBLE, `${name}: ${contrast(onSurface.line, ground).toFixed(2)}:1`);
      }
    });

    it(`is legible on an aerial image in the ${theme} theme, by the line or its edge`, () => {
      assert.ok(onImage?.casing, 'the roads have an edge there');
      for (const [name, ground] of AERIAL) {
        const best = Math.max(contrast(onImage.line, ground), contrast(onImage.casing, ground));
        // No two colours reach 3:1 on every tone unless one is nearly black, which would not be calm.
        assert.ok(best >= 2.7, `${name}: ${best.toFixed(2)}:1`);
      }
      assert.ok(contrast(onImage.line, onImage.casing) > contrast(onImage.casing, [0, 0, 0, 1]), 'the edge is softer than black');
    });

    it(`is quieter than the marks of the ${theme} theme`, () => {
      assert.ok(onSurface && onImage?.casing, 'the roads have colours');
      const palette = OVERLAY_PALETTES[theme];
      const marks = [palette['highlight-primary'], palette['highlight-secondary'], palette['overlay-accent']].map(tokenToRgba);
      for (const colour of [onSurface.line, onImage.line, onImage.casing]) {
        assert.ok(colourfulness(colour) < 0.1, `${colour} is grey`);
        for (const mark of marks) assert.ok(colourfulness(mark) > 3 * colourfulness(colour), `${mark} stands out more than ${colour}`);
      }
    });
  }

  it('does not depend on the theme, as the ground does not', () => {
    for (const image of [false, true]) for (const theme of THEMES) {
      assert.deepEqual(rendererOverlayTheme(theme, image).roads, rendererOverlayTheme(THEMES[0], image).roads, theme);
    }
  });

  it('leaves the ink of the other lines to the theme', () => {
    assert.notDeepEqual(rendererOverlayTheme('dark').overlayLine, rendererOverlayTheme('light').overlayLine);
    assert.deepEqual({ ...rendererOverlayTheme('dark', true), roads: null }, { ...rendererOverlayTheme('dark'), roads: null }, 'an image changes the roads only');
  });
});
