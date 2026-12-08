/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WCAG 2.x contrast for every pairing the components rely on, computed from
 * the token source in both themes. Text needs 4.5:1 (SC 1.4.3); control
 * borders, the focus ring and red as a graphic need 3:1 against what they sit
 * on (SC 1.4.11).
 */

import { describe, expect, it } from 'vitest';
import { colors, type ColorName } from './tokens.js';

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT = 4.5;
const NON_TEXT = 3;
const surfaces: ColorName[] = ['paper', 'paper-2', 'card'];

/** [foreground, background, minimum] */
const pairs: Array<[ColorName, ColorName, number]> = [
  ...(['ink', 'ink-2', 'ink-3', 'red-ink'] as const).flatMap((fg) =>
    surfaces.map((bg): [ColorName, ColorName, number] => [fg, bg, TEXT]),
  ),
  // Inverted text: primary button, fail chip, toast; and the primary button on hover.
  ['paper', 'ink', TEXT],
  ['paper', 'ink-2', TEXT],
  // Non-text: borders, the focus ring, and red as a graphic (the roof of the mark).
  ...(['line-strong', 'control', 'focus', 'red'] as const).flatMap((fg) =>
    surfaces.map((bg): [ColorName, ColorName, number] => [fg, bg, NON_TEXT]),
  ),
];

describe.each(['light', 'dark'] as const)('%s theme', (theme) => {
  it.each(pairs)('%s on %s reaches %s:1', (fg, bg, min) => {
    const ratio = contrast(colors[fg][theme], colors[bg][theme]);
    expect(ratio, `${fg} ${colors[fg][theme]} on ${bg} ${colors[bg][theme]} is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(min);
  });
});

describe('the contrast function', () => {
  // Reference values from the WCAG definition, so a broken formula cannot pass the pairs above vacuously.
  it('gives 21:1 for black on white and 1:1 for equal colours', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#777777', '#777777')).toBe(1);
  });

  it('matches the published ratio for #767676 on white (4.54:1)', () => {
    expect(contrast('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
  });
});
