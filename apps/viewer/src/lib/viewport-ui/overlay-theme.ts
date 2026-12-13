/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Overlay design tokens: the one colour vocabulary for everything drawn over
 * the 3D viewport (#5483, charter #5478).
 *
 * One palette per theme, in TypeScript, so the same values reach three
 * consumers without drifting: CSS custom properties on `<html>` (written by
 * `registerOverlayThemeSync`), Tailwind utilities (`@theme` entries in `index.css`
 * that point at those properties), and the renderer's uniforms
 * (`tokenToRgba` / `tokenToLinearRgba`, consumed by the renderer bridge).
 *
 * The vocabulary is deliberately small. Passive marks are *ink*; the one thing
 * being manipulated is *accent*; nothing else carries a hue unless the hue
 * carries meaning (axis, status). The colours are drawn from the palettes the
 * chrome already uses: Tokyo Night for the dark theme and Tokyo Night Day for
 * the light theme, because the light chrome's primary `#7aa2f7` is only 2.3:1
 * on the light canvas and too weak for a 1px line.
 *
 * Every value is measured against the theme's canvas backdrop in
 * `overlay-theme.contrast.test.ts`: the clear colour for light and dark.
 * Lines and handles must clear 3:1 (WCAG 1.4.11);
 * ink used as label text must clear 4.5:1 (WCAG 1.4.3). Where a token cannot
 * reach 4.5:1 it is a graphics-only token and accent-coloured *text* is set as
 * ink on an accent-bordered label instead.
 */

import type { ThemeMode } from '@/store/slices/uiSlice';

/** The tokens, named as the CSS custom properties and Tailwind utilities spell them. */
export const OVERLAY_TOKENS = [
  'overlay-accent',
  'overlay-accent-soft',
  'overlay-ink',
  'overlay-ink-muted',
  'overlay-halo',
  'axis-x',
  'axis-y',
  'axis-z',
  'status-danger',
  'status-warn',
  'status-ok',
  'status-info',
  'clash-a',
  'clash-b',
  'clash-overlap',
  'paper',
  'paper-ink',
  'highlight-primary',
  'highlight-secondary',
  'highlight-muted',
] as const;

export type OverlayToken = (typeof OVERLAY_TOKENS)[number];

/** A CSS colour: `#rrggbb` or `#rrggbbaa`. Kept to hex so one parser serves CSS and the GPU. */
export type OverlayPalette = Readonly<Record<OverlayToken, string>>;

/**
 * Light: Tokyo Night Day on the `#e7e7e5` canvas (`--surface-canvas`).
 * Accent 3.2:1 (lines), ink 12.6:1, ink-muted 5.0:1 (`#4f5e98`: the
 * palette's `#6172b0` and the earlier `#5a6aa4` fall under 4.5:1 there).
 */
const LIGHT: OverlayPalette = {
  'overlay-accent': '#2e7de9',
  'overlay-accent-soft': '#2e7de929',
  'overlay-ink': '#1f2335',
  'overlay-ink-muted': '#4f5e98',
  'overlay-halo': '#ffffff',
  'axis-x': '#f52a65',
  'axis-y': '#587539',
  'axis-z': '#007197',
  'status-danger': '#f52a65',
  'status-warn': '#8c6c3e',
  'status-ok': '#587539',
  'status-info': '#007197',
  'clash-a': '#8c6c3e',
  'clash-b': '#007197',
  'clash-overlap': '#f52a65',
  paper: '#ffffff',
  'paper-ink': '#1f2335',
  'highlight-primary': '#2e7de9',
  'highlight-secondary': '#2e7de9',
  'highlight-muted': '#9eccff',
};

/**
 * Dark: Tokyo Night on the `#232322` canvas (`--surface-canvas`).
 * Accent 6.2:1, ink 9.7:1, ink-muted 4.7:1 (the palette's `#737aa2` falls
 * under 4.5:1; `#828bb8` clears it).
 */
const DARK: OverlayPalette = {
  'overlay-accent': '#7aa2f7',
  'overlay-accent-soft': '#7aa2f72e',
  'overlay-ink': '#c0caf5',
  'overlay-ink-muted': '#828bb8',
  'overlay-halo': '#232322',
  'axis-x': '#f7768e',
  'axis-y': '#9ece6a',
  'axis-z': '#7dcfff',
  'status-danger': '#f7768e',
  'status-warn': '#e0af68',
  'status-ok': '#9ece6a',
  'status-info': '#7dcfff',
  'clash-a': '#e0af68',
  'clash-b': '#7dcfff',
  'clash-overlap': '#f7768e',
  paper: '#16161e',
  'paper-ink': '#c0caf5',
  'highlight-primary': '#7aa2f7',
  'highlight-secondary': '#7aa2f7',
  'highlight-muted': '#9eccff',
};

/**
 * THE 3D HIGHLIGHT GROUPS. Three named tokens carry every highlight the
 * viewer paints on the model itself, so a theme change or a palette review
 * touches one place:
 *
 * - `highlight-primary`: the selection. The re-lit fill of a selected
 *   element, its outline (visible part at 0.9 alpha, the part behind other
 *   elements at 0.35) and the fill of its section cap.
 * - `highlight-secondary`: the hover pre-highlight outline (0.5 alpha, never
 *   drawn through occluders). Same hue as the selection, so hover reads as
 *   "this is what a click selects".
 * - `highlight-muted`: the lighter wash, on the section cap of the hovered
 *   element.
 *
 * Why a blue in an ink-and-paper system: the IFClite system keeps its one
 * red for emphasis in the chrome (the mark's roof), and neutrals cannot tell
 * a selected element from the model's own greys, so the selection stays one
 * cool hue, apart from the red and from the clash, IDS and status hues. The
 * values are the earlier selection fill per theme (3:1 or better on the
 * canvas, see `overlay-theme.contrast.test.ts`); the outline and the cap,
 * fixed `#4d9eff` before, now follow the same token. Alphas and every rule of
 * which element is highlighted are unchanged.
 */
export const OVERLAY_PALETTES: Readonly<Record<ThemeMode, OverlayPalette>> = {
  light: LIGHT,
  dark: DARK,
};

/** The custom property a token is published under on `<html>`, e.g. `--overlay-axis-x`. */
export function overlayCssVar(token: OverlayToken): `--${string}` {
  return token.startsWith('overlay-') ? `--${token}` : `--overlay-${token}`;
}

/**
 * A token as a CSS colour value, `var(--overlay-axis-x)`, for the places a
 * Tailwind utility cannot reach: an SVG presentation attribute or inline style
 * whose colour is picked at runtime. Prefer the utility (`stroke-axis-x`)
 * wherever the class is static.
 */
export function overlayColor(token: OverlayToken): string {
  return `var(${overlayCssVar(token)})`;
}

/**
 * The one X/Y/Z triad (#5490), as CSS colours keyed by IFC axis. Every
 * axis-coded mark (the axis helper, the move and placement gizmos, the
 * measure tool's shift-drag constraint axes) reads its colour here, so they
 * cannot drift apart again. IFC is Z-up and the renderer frame is Y-up:
 * renderer +Y is IFC Z and renderer -Z is IFC Y.
 */
export const IFC_AXIS_COLORS: Readonly<Record<'x' | 'y' | 'z', string>> = {
  x: overlayColor('axis-x'),
  y: overlayColor('axis-y'),
  z: overlayColor('axis-z'),
};

/** `[r, g, b, a]` in 0..1. */
export type Rgba = readonly [number, number, number, number];

const HEX_RE = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i;

/**
 * Parse a token value into sRGB-encoded `[r, g, b, a]` in 0..1: the convention
 * of the renderer's clear colour and `Renderer.setOverlayTheme`'s `overlayLine`,
 * `sectionPlane`, `clashA`, `clashB` and `clashOverlap` fields, which write their
 * values to the swap chain unchanged (see `rendererOverlayTheme` in
 * `overlay-theme-renderer.ts`, and `OverlayTheme` in `@ifc-lite/renderer`).
 */
export function tokenToRgba(value: string): Rgba {
  const m = HEX_RE.exec(value);
  if (!m) throw new Error(`overlay token must be #rrggbb or #rrggbbaa, got ${JSON.stringify(value)}`);
  const rgb = m[1];
  const r = parseInt(rgb.slice(0, 2), 16) / 255;
  const g = parseInt(rgb.slice(2, 4), 16) / 255;
  const b = parseInt(rgb.slice(4, 6), 16) / 255;
  const a = m[2] === undefined ? 1 : parseInt(m[2], 16) / 255;
  return [r, g, b, a];
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/**
 * Parse a token value into linear-light `[r, g, b, a]`: the convention of the
 * lit mesh pipeline (`main.wgsl.ts`), which gamma-encodes on output, so a
 * selection tint fed sRGB values there would wash out.
 */
export function tokenToLinearRgba(value: string): Rgba {
  const [r, g, b, a] = tokenToRgba(value);
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b), a];
}
