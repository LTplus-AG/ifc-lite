/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readImports, readRules, stripComments, type CssRule } from './css-rules.js';
import { colors, overlays, statics } from './tokens.js';

// The component sheets are the published artefact, not implementation source:
// what a browser applies is exactly these declarations, so reading them is the test.
const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const PARTS = ['controls.css', 'data.css', 'chrome.css'] as const;
// base.css imports the parts first, so the cascade order is parts, then base.css's own rules.
const sheets = [...PARTS, 'base.css'].map((file) => ({ file, css: read(file) }));
const rules: CssRule[] = sheets.flatMap(({ css }) => readRules(css));
const declarations = rules.flatMap((rule) => rule.declarations.map((d) => ({ ...d, selector: rule.selector })));
const allCss = sheets.map(({ css }) => css).join('\n');

// CSS Color 4 named colours. `transparent` and `currentColor` are allowed: they
// name no hue, so they cannot drift from the palette.
const NAMED = new Set(
  (
    'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood ' +
    'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray ' +
    'darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen ' +
    'darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue ' +
    'firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew ' +
    'hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan ' +
    'lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray ' +
    'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue ' +
    'mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred ' +
    'midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid ' +
    'palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple ' +
    'rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue ' +
    'slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white ' +
    'whitesmoke yellow yellowgreen canvas canvastext linktext visitedtext activetext buttonface buttontext buttonborder ' +
    'field fieldtext highlight highlighttext selecteditem selecteditemtext mark marktext graytext accentcolor accentcolortext'
  ).split(' '),
);

const COLOR_FUNCTION = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(/i;
const HEX = /#[0-9a-f]{3,8}\b/i;

describe('component sheet colours', () => {
  it('reads as CSS (balanced blocks, every declaration has a value)', () => {
    expect(rules.length).toBeGreaterThan(20);
    expect(declarations.every((d) => d.property.length > 0 && d.value.length > 0)).toBe(true);
  });

  it('the reader rejects what a browser would silently drop (review on #11960)', () => {
    expect(() => readRules('.ifl-page { color: ; }')).toThrow(/empty property or value/);
    expect(() => readRules('.ifl-page { color var(--ifl-ink); }')).toThrow(/unreadable declaration/);
    expect(() => readRules('.ifl-page { color: var(--ifl-ink);')).toThrow(/unclosed block|unexpected statement/);
  });

  it.each(declarations.map((d) => [`${d.selector} { ${d.property} }`, d] as const))(
    '%s uses no colour literal',
    (_label, d) => {
      const value = d.value.replace(/var\(--ifl-[a-z0-9-]+\)/g, ' ');
      // @source-text-assertion-ok the published stylesheet is the artefact under test; its declarations are its behaviour.
      expect(value, 'hex colour').not.toMatch(HEX);
      // @source-text-assertion-ok the published stylesheet is the artefact under test; its declarations are its behaviour.
      expect(value, 'colour function').not.toMatch(COLOR_FUNCTION);
      // @source-text-assertion-ok the published stylesheet is the artefact under test; its declarations are its behaviour.
      const named = value.toLowerCase().match(/[a-z-]+/g)?.filter((w) => NAMED.has(w)) ?? [];
      expect(named, 'named colour').toEqual([]);
    },
  );

  it('references only tokens that tokens.css defines', () => {
    const known = new Set([...Object.keys(colors), ...Object.keys(overlays), ...Object.keys(statics)].map((n) => `--ifl-${n}`));
    // @source-text-assertion-ok the published stylesheet is the artefact under test; its declarations are its behaviour.
    const used = new Set(stripComments(allCss).match(/var\((--[a-z0-9-]+)/g)?.map((m) => m.slice(4)) ?? []);
    expect(used.size).toBeGreaterThan(10);
    expect([...used].filter((v) => !known.has(v))).toEqual([]);
  });
});

describe('red is emphasis only', () => {
  // Whitespace and a fallback cannot hide a use: `var( --ifl-red )`, `var(--ifl-red, transparent)`.
  const RED = /var\(\s*--ifl-red(?:-ink)?\s*[,)]/;
  // @source-text-assertion-ok the published stylesheet is the artefact under test; its declarations are its behaviour.
  const redRules = rules.filter((r) => r.declarations.some((d) => RED.test(d.value)));

  it('the red pattern sees spaced and fallback spellings (review on #11960)', () => {
    for (const value of ['var(--ifl-red)', 'var( --ifl-red )', 'var(--ifl-red, transparent)', 'var(--ifl-red-ink)']) {
      // @source-text-assertion-ok the pattern that scans the published stylesheet, checked against literal spellings.
      expect(RED.test(value), value).toBe(true);
    }
    expect(RED.test('var(--ifl-redder)')).toBe(false);
  });

  it('appears in no chip, status, error or destructive rule', () => {
    const forbidden = /chip|fail|pass|progress|warn|error|invalid|danger|destructive|delete|remove|alert|status|toast/i;
    // @source-text-assertion-ok the published stylesheet is the artefact under test; its declarations are its behaviour.
    expect(redRules.filter((r) => forbidden.test(r.selector)).map((r) => r.selector)).toEqual([]);
  });

  it('styles only the roof of the mark', () => {
    // A new red rule is a design decision; widen this list in the same change that makes it.
    expect(redRules.map((r) => r.selector)).toEqual(['.ifl-mark .a']);
  });
});

describe('the wordmark', () => {
  it('never transforms the case of "IFClite"', () => {
    const wordmark = rules.find((r) => r.selector === '.ifl-wordmark');
    expect(wordmark?.declarations.find((d) => d.property === 'text-transform')?.value).toBe('none');
  });
});

describe('base.css', () => {
  it('imports controls, data and chrome, in that order', () => {
    expect(readImports(read('base.css'))).toEqual(PARTS.map((f) => `./${f}`));
    for (const part of PARTS) expect(readImports(read(part)), part).toEqual([]);
  });
});

/** [ids, classes + attributes + pseudo-classes, types] for one simple selector list entry. */
function specificity(selector: string): [number, number, number] {
  // :where() contributes nothing, whatever it holds.
  const s = selector.replace(/:where\([^)]*\)/g, ' ').replace(/::[a-z-]+/g, ' ');
  // @source-text-assertion-ok selectors from the published stylesheet; the specificity they compute to is their behaviour.
  const ids = (s.match(/#[\w-]+/g) ?? []).length;
  // @source-text-assertion-ok selectors from the published stylesheet; the specificity they compute to is their behaviour.
  const classes = (s.match(/\.[\w-]+|\[[^\]]*\]|:(?!where\b|is\b|not\b)[a-z-]+/g) ?? []).length;
  // @source-text-assertion-ok selectors from the published stylesheet; the specificity they compute to is their behaviour.
  const types = (s.replace(/\[[^\]]*\]|[.#:][\w-]+/g, ' ').match(/[a-z][\w-]*/gi) ?? []).length;
  return [ids, classes, types];
}

describe('the focus ring (review on #11960)', () => {
  // @source-text-assertion-ok the published stylesheet is the artefact under test; its declarations are its behaviour.
  const ringRules = rules.filter(
    (r) => r.selector.includes(':focus-visible') && r.declarations.some((d) => d.property === 'outline' && d.value.includes('var(--ifl-focus)')),
  );
  const ringSelectors = ringRules.flatMap((r) => r.selector.split(',').map((x) => x.trim()));

  it('the specificity helper agrees with the CSS definition', () => {
    expect(specificity(':focus')).toEqual([0, 1, 0]);
    expect(specificity('button:focus')).toEqual([0, 1, 1]);
    expect(specificity('.ifl-btn:focus-visible')).toEqual([0, 2, 0]);
    expect(specificity(':where(.ifl-btn):focus-visible')).toEqual([0, 1, 0]);
    expect(specificity('#app a:focus')).toEqual([1, 1, 1]);
  });

  it('covers every interactive component', () => {
    for (const cls of ['.ifl-btn', '.ifl-tab', '.ifl-input', '.ifl-select', '.ifl-textarea', '.ifl-chip', '.ifl-wordmark', '.ifl-dialog']) {
      // @source-text-assertion-ok the published stylesheet is the artefact under test; its declarations are its behaviour.
      expect(ringSelectors.some((sel) => sel.startsWith(`${cls}:focus-visible`)), cls).toBe(true);
    }
  });

  it('outranks the common resets `:focus { outline: none }` and `button:focus`', () => {
    const beats = (a: number[], b: number[]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
    for (const sel of ringSelectors) {
      // @source-text-assertion-ok the published stylesheet is the artefact under test; its declarations are its behaviour.
      expect(sel, 'no zero-specificity wrapper').not.toContain(':where(');
      expect(beats(specificity(sel), [0, 1, 1]), sel).toBeGreaterThan(0);
    }
  });
});

describe('the title block (review on #11960)', () => {
  const decl = (selector: string, property: string) =>
    rules.find((r) => r.selector === selector)?.declarations.find((d) => d.property === property)?.value;

  it('draws its rules on the cells, so an incomplete last row is not painted as a filled box', () => {
    // A gap over a background colour fills the unused part of the last grid row in that colour.
    expect(decl('.ifl-titleblock', 'background')).toBeUndefined();
    expect(decl('.ifl-titleblock', 'background-color')).toBeUndefined();
    expect(decl('.ifl-titleblock', 'gap')).toBeUndefined();
    expect(decl('.ifl-titleblock', 'border-top')).toBe('1px solid var(--ifl-ink)');
    expect(decl('.ifl-titleblock', 'border-left')).toBe('1px solid var(--ifl-ink)');
    expect(decl('.ifl-titleblock__cell', 'border-right')).toBe('1px solid var(--ifl-ink)');
    expect(decl('.ifl-titleblock__cell', 'border-bottom')).toBe('1px solid var(--ifl-ink)');
  });
});
