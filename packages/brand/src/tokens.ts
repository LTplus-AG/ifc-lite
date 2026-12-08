/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The single source of the IFClite design tokens.
 *
 * `tokens.css` and `tokens.json` at the package root are rendered from this
 * file by `pnpm --filter @ifc-lite/brand generate`; `tokens.test.ts` fails when
 * either committed file drifts from what this source renders. Edit here, never
 * in the generated files.
 *
 * Names are written without the `--ifl-` prefix; the CSS renderer adds it.
 */

/** A colour token that differs between the light and dark theme. */
export interface ThemedColor {
  readonly light: string;
  readonly dark: string;
  readonly description: string;
}

/** A token whose value is the same in both themes. */
export interface StaticToken {
  readonly value: string;
  readonly description: string;
}

// Control borders and line-strong share one value; `control` names the use.
const LINE_STRONG = { light: '#86857b', dark: '#6e6d64' } as const;

export const colors = {
  // surfaces
  paper: { light: '#fcfcfa', dark: '#0e0e0c', description: 'Page background.' },
  'paper-2': { light: '#f2f1ec', dark: '#171714', description: 'Recessed surface: table heads, sidebars, title blocks.' },
  card: { light: '#f8f7f2', dark: '#141310', description: 'Raised surface: cards, dialogs, panels.' },
  // ink
  ink: { light: '#111110', dark: '#ededea', description: 'Primary text, solid controls and the focus ring.' },
  'ink-2': { light: '#45443f', dark: '#b4b3ab', description: 'Secondary text.' },
  'ink-3': { light: '#6b6b64', dark: '#83837a', description: 'Annotation text: captions, hints, keys. Still at least 4.5:1.' },
  // lines
  line: { light: '#dcdbd4', dark: '#26251f', description: 'Decorative hairline: table rows, dividers. Never the only boundary of a control.' },
  'line-strong': { ...LINE_STRONG, description: 'Strong rule: chip outlines, structural borders. At least 3:1 against paper, paper-2 and card.' },
  control: { ...LINE_STRONG, description: 'Control borders (inputs, secondary buttons). At least 3:1 against paper, paper-2 and card.' },
  // red
  red: { light: '#e30613', dark: '#ff2d1a', description: 'Signature red. Emphasis only: at most one red element per view.' },
  'red-ink': { light: '#c00510', dark: '#ff5240', description: 'Red text, when the one red element is a word. At least 4.5:1.' },
  // focus
  focus: { light: '#111110', dark: '#ededea', description: 'Focus ring colour (equals ink).' },
} as const satisfies Record<string, ThemedColor>;

export type ColorName = keyof typeof colors;

/**
 * Translucent colours, one per theme, as #rrggbbaa. Kept apart from `colors`
 * because they have no contrast of their own: they only darken what is under them.
 */
export const overlays = {
  scrim: { light: '#11111059', dark: '#00000099', description: 'Backdrop behind a modal dialog: ink at 35% in light, black at 60% in dark.' },
} as const satisfies Record<string, ThemedColor>;

export type OverlayName = keyof typeof overlays;

/** Theme-independent tokens: type, spacing, geometry. Rendered once on `:root`. */
export const statics = {
  'focus-width': { value: '2px', description: 'Focus ring width.' },
  // type
  sans: {
    value: '"Archivo", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
    description: 'Text face. Archivo is variable: wght 100-900, wdth 62-125.',
  },
  mono: {
    value: '"Fragment Mono", ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace',
    description: 'Labels, keys, table heads, figures.',
  },
  wide: { value: '"wght" 800, "wdth" 118', description: 'font-variation-settings for wide plan lettering (headings, wordmark).' },
  'text-xs': { value: '0.75rem', description: '12px: mono caps labels, chips, table heads.' },
  'text-sm': { value: '0.875rem', description: '14px: dense UI text.' },
  'text-md': { value: '1rem', description: '16px: body text.' },
  'text-lg': { value: '1.25rem', description: '20px: section titles.' },
  'text-xl': { value: '1.75rem', description: '28px: page titles.' },
  'text-2xl': { value: '2.5rem', description: '40px: display.' },
  tracking: { value: '0.08em', description: 'Letter spacing for mono caps labels.' },
  // spacing
  'space-1': { value: '4px', description: 'Spacing step 1.' },
  'space-2': { value: '8px', description: 'Spacing step 2.' },
  'space-3': { value: '12px', description: 'Spacing step 3.' },
  'space-4': { value: '16px', description: 'Spacing step 4.' },
  'space-5': { value: '24px', description: 'Spacing step 5.' },
  'space-6': { value: '32px', description: 'Spacing step 6.' },
  'space-7': { value: '48px', description: 'Spacing step 7.' },
  'space-8': { value: '64px', description: 'Spacing step 8.' },
  // geometry
  radius: { value: '0', description: 'Corner radius. Everything is square.' },
} as const satisfies Record<string, StaticToken>;

/** The CSS custom-property prefix every token carries. */
export const PREFIX = '--ifl-';

/** The localStorage key a theme switcher persists to, and the values it holds. */
export const THEME_STORAGE_KEY = 'ifclite-theme';
export const THEME_VALUES = ['system', 'light', 'dark'] as const;
