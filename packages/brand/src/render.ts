/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { colors, overlays, statics, PREFIX, THEME_STORAGE_KEY, THEME_VALUES, type ColorName, type OverlayName } from './tokens.js';

const HEADER = `/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/* GENERATED from src/tokens.ts by \`pnpm --filter @ifc-lite/brand generate\`. Do not edit. */
`;

type Theme = 'light' | 'dark';

const colorNames = Object.keys(colors) as ColorName[];
const overlayNames = Object.keys(overlays) as OverlayName[];

/** Every themed declaration: opaque colours, then overlays. */
function colorDecls(theme: Theme, indent: string): string {
  return [
    ...colorNames.map((name) => `${indent}${PREFIX}${name}: ${colors[name][theme]};`),
    ...overlayNames.map((name) => `${indent}${PREFIX}${name}: ${overlays[name][theme]};`),
  ].join('\n');
}

/**
 * tokens.css: light defaults and every static token on `:root`; dark under the
 * system preference unless the page pins light, and again under an explicit
 * `data-theme="dark"`.
 */
export function renderTokensCss(): string {
  const staticDecls = Object.entries(statics)
    .map(([name, token]) => `  ${PREFIX}${name}: ${token.value};`)
    .join('\n');
  return `${HEADER}
:root {
  color-scheme: light dark;
${colorDecls('light', '  ')}
${staticDecls}
}

:root[data-theme="light"] {
  color-scheme: light;
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
${colorDecls('dark', '    ')}
  }
}

:root[data-theme="dark"] {
  color-scheme: dark;
${colorDecls('dark', '  ')}
}
`;
}

/** The plain-value shape of tokens.json, for consumers that cannot read CSS variables. */
export interface TokensJson {
  $comment: string;
  prefix: string;
  themeStorageKey: string;
  themeValues: readonly string[];
  color: Record<Theme, Record<ColorName, string>>;
  overlay: Record<Theme, Record<OverlayName, string>>;
  static: Record<string, string>;
}

function themeColors(theme: Theme): Record<ColorName, string> {
  return Object.fromEntries(colorNames.map((name) => [name, colors[name][theme]])) as Record<ColorName, string>;
}

function themeOverlays(theme: Theme): Record<OverlayName, string> {
  return Object.fromEntries(overlayNames.map((name) => [name, overlays[name][theme]])) as Record<OverlayName, string>;
}

function tokensJson(): TokensJson {
  return {
    $comment: 'GENERATED from src/tokens.ts by `pnpm --filter @ifc-lite/brand generate`. Do not edit.',
    prefix: PREFIX,
    themeStorageKey: THEME_STORAGE_KEY,
    themeValues: THEME_VALUES,
    color: { light: themeColors('light'), dark: themeColors('dark') },
    overlay: { light: themeOverlays('light'), dark: themeOverlays('dark') },
    static: Object.fromEntries(Object.entries(statics).map(([name, token]) => [name, token.value])),
  };
}

export function renderTokensJson(): string {
  return `${JSON.stringify(tokensJson(), null, 2)}\n`;
}
