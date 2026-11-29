/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import committedJson from '../tokens.json' with { type: 'json' };
import { readRules } from './css-rules.js';
import { renderTokensCss, renderTokensJson, type TokensJson } from './render.js';
import { colors, overlays, statics, type ColorName, type OverlayName } from './tokens.js';

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const regenerate = 'run `pnpm --filter @ifc-lite/brand generate` and commit the result';
const json: TokensJson = committedJson;

describe('generated token files', () => {
  it('tokens.css is exactly what src/tokens.ts renders', () => {
    expect(read('tokens.css'), regenerate).toBe(renderTokensCss());
  });

  it('tokens.json is exactly what src/tokens.ts renders', () => {
    expect(read('tokens.json'), regenerate).toBe(renderTokensJson());
  });
});

/** Custom properties per block of the committed tokens.css, read as CSS rather than re-rendered. */
function cssBlocks() {
  const rules = readRules(read('tokens.css'));
  const props = (pick: (r: (typeof rules)[number]) => boolean) => {
    const matching = rules.filter(pick);
    expect(matching).toHaveLength(1);
    // @source-text-assertion-ok tokens.css is the published artefact; its custom properties are its behaviour.
    return Object.fromEntries(
      matching[0].declarations.filter((d) => d.property.startsWith('--ifl-')).map((d) => [d.property.slice(6), d.value]),
    );
  };
  return {
    root: props((r) => r.selector === ':root' && r.context.length === 0),
    systemDark: props(
      (r) => r.selector === ':root:not([data-theme="light"])' && r.context[0] === '@media (prefers-color-scheme: dark)',
    ),
    pinnedDark: props((r) => r.selector === ':root[data-theme="dark"]' && r.context.length === 0),
  };
}

describe('tokens.css and tokens.json agree', () => {
  const css = cssBlocks();
  const colorNames = Object.keys(colors) as ColorName[];
  const overlayNames = Object.keys(overlays) as OverlayName[];

  it('light colours and overlays on :root equal the JSON light theme', () => {
    for (const name of colorNames) expect(css.root[name], name).toBe(json.color.light[name]);
    for (const name of overlayNames) expect(css.root[name], name).toBe(json.overlay.light[name]);
  });

  it('the system-dark block and the data-theme="dark" block both equal the JSON dark theme', () => {
    expect(Object.keys(css.systemDark).sort()).toEqual([...colorNames, ...overlayNames].sort());
    expect(css.pinnedDark).toEqual(css.systemDark);
    for (const name of colorNames) expect(css.systemDark[name], name).toBe(json.color.dark[name]);
    for (const name of overlayNames) expect(css.systemDark[name], name).toBe(json.overlay.dark[name]);
  });

  it('static tokens on :root equal the JSON statics', () => {
    expect(Object.keys(json.static).sort()).toEqual(Object.keys(statics).sort());
    for (const [name, value] of Object.entries(json.static)) expect(css.root[name], name).toBe(value);
  });

  it('every colour is a six-digit hex value, which email and native consumers can read', () => {
    for (const theme of ['light', 'dark'] as const) {
      for (const [name, value] of Object.entries(json.color[theme])) expect(value, `${theme} ${name}`).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('every overlay is #rrggbbaa and actually translucent', () => {
    for (const theme of ['light', 'dark'] as const) {
      for (const [name, value] of Object.entries(json.overlay[theme])) {
        expect(value, `${theme} ${name}`).toMatch(/^#[0-9a-f]{8}$/);
        const alpha = Number.parseInt(value.slice(7), 16);
        expect(alpha, `${theme} ${name} alpha`).toBeGreaterThan(0);
        expect(alpha, `${theme} ${name} alpha`).toBeLessThan(255);
      }
    }
  });

  it('the scrim darkens in both themes: it is darker than the paper under it', () => {
    // Dark mode is the case that broke: ink there is light, so an ink scrim lightened the page (review on #11960).
    for (const theme of ['light', 'dark'] as const) {
      const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
      const scrim = rgb(json.overlay[theme].scrim);
      const paper = rgb(json.color[theme].paper);
      expect(scrim.every((c, i) => c <= paper[i]), theme).toBe(true);
    }
  });

  it('focus equals ink in both themes', () => {
    expect(json.color.light.focus).toBe(json.color.light.ink);
    expect(json.color.dark.focus).toBe(json.color.dark.ink);
  });
});

describe('mark-favicon.svg', () => {
  // A favicon cannot read CSS variables, so its colours are literals; they must
  // still be the token values, or the tab icon drifts from the page.
  const svg = read('mark/mark-favicon.svg');
  // @source-text-assertion-ok the favicon's embedded stylesheet is the published artefact under test.
  const style = /<style>([\s\S]*?)<\/style>/.exec(svg)?.[1] ?? '';
  const [light, dark] = style.split('@media(prefers-color-scheme:dark)');

  it.each([
    ['light', light],
    ['dark', dark],
  ] as const)('uses the %s ink, red and paper tokens', (theme, block) => {
    const expected = [
      `svg{color:${json.color[theme].ink}}`,
      `.a{color:${json.color[theme].red}}`,
      `.bg{fill:${json.color[theme].paper}}`,
    ];
    expect(expected.filter((rule) => !block.includes(rule))).toEqual([]);
  });
});
