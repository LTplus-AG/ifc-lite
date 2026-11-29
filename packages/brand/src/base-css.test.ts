/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readRules, stripComments } from './css-rules.js';
import { colors, statics } from './tokens.js';

// base.css is the published artefact, not implementation source: what a
// browser applies is exactly these declarations, so reading them is the test.
const css = readFileSync(new URL('../base.css', import.meta.url), 'utf8');
const rules = readRules(css);
const declarations = rules.flatMap((rule) => rule.declarations.map((d) => ({ ...d, selector: rule.selector })));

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

describe('base.css colours', () => {
  it('reads as CSS (balanced blocks, every declaration has a value)', () => {
    expect(rules.length).toBeGreaterThan(20);
    expect(declarations.every((d) => d.property.length > 0 && d.value.length > 0)).toBe(true);
  });

  it('the reader rejects what a browser would silently drop (review on #11960)', () => {
    expect(() => readRules('.ifl-page { color: ; }')).toThrow(/empty property or value/);
    expect(() => readRules('.ifl-page { color var(--ifl-ink); }')).toThrow(/unreadable declaration/);
    expect(() => readRules('.ifl-page { color: var(--ifl-ink);')).toThrow(/unclosed block|unbalanced/);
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
    const known = new Set([...Object.keys(colors), ...Object.keys(statics)].map((n) => `--ifl-${n}`));
    // @source-text-assertion-ok the published stylesheet is the artefact under test; its declarations are its behaviour.
    const used = new Set(stripComments(css).match(/var\((--[a-z0-9-]+)/g)?.map((m) => m.slice(4)) ?? []);
    expect(used.size).toBeGreaterThan(10);
    expect([...used].filter((v) => !known.has(v))).toEqual([]);
  });
});

describe('red is emphasis only', () => {
  // @source-text-assertion-ok the published stylesheet is the artefact under test; its declarations are its behaviour.
  const redRules = rules.filter((r) => r.declarations.some((d) => /var\(--ifl-red(?:-ink)?\)/.test(d.value)));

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
