/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RGBAColor } from './types.js';

/** Ghost color for unmatched entities: faint gray at low opacity */
export const GHOST_COLOR: RGBAColor = [0.6, 0.6, 0.6, 0.15];

const HEX3 = /^[0-9a-f]{3}$/i;
const HEX6 = /^[0-9a-f]{6}$/i;
const HEX8 = /^[0-9a-f]{8}$/i;

/** Decode a single ASCII hex digit to 0–15, or -1 if invalid. */
function hexNibble(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

/**
 * Parse hex color string to RGBA tuple (0–1 range).
 *
 * `hex` is not always a native `<input type="color">` value: it also arrives
 * from imported lens JSON (type-checked as a string, not format-validated)
 * and from the SDK's `bim.viewer.colorize()`, a published entry point any
 * external caller can pass an arbitrary string to. Both accept the 3-digit
 * CSS shorthand and the
 * 8-digit `#RRGGBBAA` form, and neither is guaranteed well-formed. Rather
 * than let `parseInt` salvage whatever hex-looking prefix it can find in a
 * malformed string — which turns a typo like `'red'` into a plausible-but-
 * wrong color instead of flagging it — the whole (post-shorthand-expansion,
 * post-alpha-trim) string is validated as exactly six hex digits before
 * parsing, and any input that fails that check, including the wrong length,
 * falls back to `[0, 0, 0, alpha]`. It does not throw: this is a published
 * SDK entry point and an unvalidated JSON import path, and a throw here
 * would crash the caller for one bad value instead of degrading a single
 * color.
 *
 * @param hex - Hex color (e.g. "#E53935", "E53935", the 3-digit "#E33", or
 *   the 8-digit CSS `#RRGGBBAA` form — the trailing alpha pair is ignored
 *   since `alpha` is supplied separately)
 * @param alpha - Alpha value in 0–1 range
 */
export function hexToRgba(hex: string, alpha: number): RGBAColor {
  // Fast path for the common canonical "#RRGGBB" / "RRGGBB" inputs: zero regex,
  // zero substring allocations, bit-identical to parseInt(h.substring(..), 16).
  const len = hex.length;
  if (len === 7 && hex.charCodeAt(0) === 35) {
    const r1 = hexNibble(hex.charCodeAt(1));
    const r2 = hexNibble(hex.charCodeAt(2));
    const g1 = hexNibble(hex.charCodeAt(3));
    const g2 = hexNibble(hex.charCodeAt(4));
    const b1 = hexNibble(hex.charCodeAt(5));
    const b2 = hexNibble(hex.charCodeAt(6));
    if ((r1 | r2 | g1 | g2 | b1 | b2) >= 0) {
      return [((r1 << 4) | r2) / 255, ((g1 << 4) | g2) / 255, ((b1 << 4) | b2) / 255, alpha];
    }
  } else if (len === 6) {
    const r1 = hexNibble(hex.charCodeAt(0));
    const r2 = hexNibble(hex.charCodeAt(1));
    const g1 = hexNibble(hex.charCodeAt(2));
    const g2 = hexNibble(hex.charCodeAt(3));
    const b1 = hexNibble(hex.charCodeAt(4));
    const b2 = hexNibble(hex.charCodeAt(5));
    if ((r1 | r2 | g1 | g2 | b1 | b2) >= 0) {
      return [((r1 << 4) | r2) / 255, ((g1 << 4) | g2) / 255, ((b1 << 4) | b2) / 255, alpha];
    }
  }

  let h = hex.trim().replace('#', '');
  if (HEX3.test(h)) {
    h = h.split('').map((c) => c + c).join('');
  } else if (HEX8.test(h)) {
    // `#RRGGBBAA` is valid CSS. `alpha` already comes from the second
    // argument, so only the leading six (RGB) digits are kept — matching
    // main's pre-fix behaviour of reading R/G/B and ignoring the trailing
    // alpha pair, instead of rejecting a form that worked before this guard.
    h = h.substring(0, 6);
  }
  // `parseInt` salvages whatever hex prefix it can find in a substring, so a
  // naive `parseInt(h.substring(0, 2), 16)` turns garbage like 'red' (which
  // is not a color at all) into a plausible-looking non-zero channel, and a
  // too-long string like '#1234567' silently loses its last digit instead of
  // being rejected. Validating the whole (post-shorthand-expansion) string as
  // exactly six hex digits before parsing closes both holes in one guard.
  if (!HEX6.test(h)) {
    return [0, 0, 0, alpha];
  }
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  return [r / 255, g / 255, b / 255, alpha];
}

/**
 * Convert RGBA tuple to hex color string (ignores alpha).
 *
 * @param rgba - RGBA tuple with values in 0–1 range
 * @returns Hex string like "#e53935"
 */
export function rgbaToHex(rgba: RGBAColor): string {
  const r = Math.round(rgba[0] * 255).toString(16).padStart(2, '0');
  const g = Math.round(rgba[1] * 255).toString(16).padStart(2, '0');
  const b = Math.round(rgba[2] * 255).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`;
}

/**
 * Check if a color is a ghost color (alpha < 0.2).
 * Used to exclude ghost entries from UI legends.
 */
export function isGhostColor(rgba: RGBAColor): boolean {
  return rgba[3] < 0.2;
}

/**
 * Golden angle in degrees (~137.508°).
 * Successive multiples of this produce maximally distributed hues
 * on the color wheel — guarantees every new color is as far as
 * possible from all previously generated colors, for any N.
 */
const GOLDEN_ANGLE = 137.508;

/**
 * Convert HSL to hex string.
 * h in [0, 360), s and l in [0, 1].
 */
function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;

  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }

  const ri = Math.round((r + m) * 255);
  const gi = Math.round((g + m) * 255);
  const bi = Math.round((b + m) * 255);
  return `#${ri.toString(16).padStart(2, '0')}${gi.toString(16).padStart(2, '0')}${bi.toString(16).padStart(2, '0')}`;
}

/**
 * Generate a unique color for index `i` using golden-angle hue distribution.
 *
 * Produces unlimited perceptually distinct colors:
 * - Hue: golden angle spacing (maximally distributed for any N)
 * - Saturation: alternates between 65% and 80% to add variety
 * - Lightness: cycles through 3 levels (45%, 55%, 35%) for depth
 *
 * Colors are visually distinct for typical N. The hue uses golden-angle
 * spacing to stay maximally separated, but exact-hex collisions are
 * possible beyond ~1.8k distinct values (the first occurs at i=1842,
 * which matches i=12) because the output is quantized to 6-digit hex.
 */
const LIGHTNESS_LEVELS = [0.45, 0.55, 0.35] as const;

export function uniqueColor(i: number): string {
  const hue = (i * GOLDEN_ANGLE) % 360;
  const saturation = i % 2 === 0 ? 0.65 : 0.80;
  const lightness = LIGHTNESS_LEVELS[i % 3];
  return hslToHex(hue, saturation, lightness);
}
