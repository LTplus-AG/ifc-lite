/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The ViewCube on a phone and a desktop, measured in a real browser on the
 * compiled app stylesheet with the brand's Fragment Mono loaded: the real
 * `ViewCube` markup at its resting pose, with its labels fitted by the same
 * `fitViewCubeLabels` the component runs.
 *
 * - The phone cube is visibly smaller where it counts, in the drawn
 *   silhouette (about 72 px, against the desktop's 110 px), and has faces
 *   only, so every face is one whole finger target.
 * - Every face label of every shipped locale fits its face with at least
 *   2 px of air each side, at 9 px or more: the label is drawn above the
 *   edge pieces and has the whole face.
 *
 * Runs in whichever browser the harness resolves (Google Chrome, or the
 * browser `IFCLITE_TEST_CHROME_EXECUTABLE` names, such as Playwright's
 * headless shell).
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ViewCube } from '../../components/viewer/ViewCube';
import { fitViewCubeLabels } from '../../components/viewer/viewcube-label-fit';
import { VIEW_CUBE_PHONE_SIZE_PX, VIEW_CUBE_SIZE_PX } from '../../components/viewer/viewcube-box';
import { registerLocale, setLocale, type Catalogue } from '../../i18n';
import { CONTRAST_BROWSER_SKIP, closeContrastBrowser, warmContrastBrowser, withThemedPage } from './render-harness';

/** Every shipped locale: English plus one catalogue module per `i18n/locales/<code>.ts`. */
const LOCALES_DIR = new URL('../../i18n/locales/', import.meta.url).pathname;
const LOCALES = ['en', ...readdirSync(LOCALES_DIR).filter((f) => /^[a-z]{2}\.ts$/.test(f)).map((f) => f.slice(0, 2))];

/** The brand's Fragment Mono, inlined: the page has no URL its stylesheet's font files resolve against. */
const brandFonts = join(dirname(createRequire(import.meta.url).resolve('@ifc-lite/brand/package.json')), 'fonts');
const FONT_FACES = ['fragment-mono-latin.woff2', 'fragment-mono-latin-ext.woff2']
  .map((file) => `@font-face { font-family: "Fragment Mono"; font-style: normal; font-weight: 400; src: url(data:font/woff2;base64,${readFileSync(join(brandFonts, file)).toString('base64')}) format("woff2"); }`)
  .join('\n');

const PHONE = { size: VIEW_CUBE_PHONE_SIZE_PX, facesOnly: true } as const;
const DESKTOP = { size: VIEW_CUBE_SIZE_PX, facesOnly: false } as const;
type Cube = typeof PHONE | typeof DESKTOP;

const MIN_PX = 9;
const MIN_AIR_PX = 2;

async function useLocale(code: string) {
  if (code !== 'en') {
    const name = `viewportLighting${code[0].toUpperCase()}${code[1]}`;
    const module = await import(`../../i18n/locales/${code}/viewport-lighting.ts`) as Record<string, Catalogue>;
    assert.ok(module[name], `${code}: ${name}`);
    registerLocale(code, module[name]);
  }
  setLocale(code);
}

type Measured = {
  width: number;
  zones: number;
  faceButtonWidths: number[];
  labels: Array<{ text: string; px: number; width: number; face: number; font: string }>;
};

function measure(cube: Cube) {
  const markup = renderToStaticMarkup(createElement(ViewCube, { size: cube.size, facesOnly: cube.facesOnly }));
  const html = `<style>${FONT_FACES}</style><div style="padding: 80px">${markup}</div>`;
  return withThemedPage('light', html, async (page) => {
    await page.evaluate('document.fonts.ready');
    // The component's own fit, run as it runs after the font loads. `__name`:
    // the test transform may wrap named functions in it.
    await page.evaluate(`window.__name = (f) => f; (${fitViewCubeLabels.toString()})(document);`);
    return page.evaluate(`(() => {
      const faces = [...document.querySelectorAll('.group\\\\/cube > div > div')];
      const boxes = faces.map((f) => f.getBoundingClientRect());
      return {
        width: Math.max(...boxes.map((b) => b.right)) - Math.min(...boxes.map((b) => b.left)),
        zones: document.querySelectorAll('[data-viewcube-zone]').length,
        faceButtonWidths: [...document.querySelectorAll('[data-viewcube-zone="face"]')].map((b) => b.offsetWidth),
        labels: [...document.querySelectorAll('[data-viewcube-label]')].map((s) => ({
          text: s.textContent, px: parseFloat(getComputedStyle(s).fontSize), width: s.offsetWidth,
          face: s.closest('.group\\\\/cube > div > div').clientWidth, font: getComputedStyle(s).fontFamily,
        })),
      };
    })()`) as Promise<Measured>;
  });
}

before(warmContrastBrowser);
after(async () => { setLocale('en'); await closeContrastBrowser(); });

describe('ViewCube on a phone and a desktop', () => {
  it('the desktop cube keeps its pieces and draws about 110 px across', { skip: CONTRAST_BROWSER_SKIP }, async () => {
    await useLocale('en');
    const desktop = await measure(DESKTOP);
    assert.equal(desktop.zones, 6 * 9, 'six faces of a face, four edges and four corners');
    assert.ok(Math.abs(desktop.width - 110) < 6, `desktop silhouette ${desktop.width.toFixed(1)} px`);
  });

  it('the phone cube has faces only, each one whole target, and draws about 72 px across', { skip: CONTRAST_BROWSER_SKIP }, async () => {
    await useLocale('en');
    const phone = await measure(PHONE);
    assert.equal(phone.zones, 6, 'no edge or corner pieces');
    // The whole face inside its 1 px frame.
    for (const width of phone.faceButtonWidths) assert.equal(width, VIEW_CUBE_PHONE_SIZE_PX - 2, 'the face button fills its face');
    assert.ok(Math.abs(phone.width - 72) < 5, `phone silhouette ${phone.width.toFixed(1)} px`);
  });

  it('a label that fits stays at the full 11 px on the desktop cube', { skip: CONTRAST_BROWSER_SKIP }, async () => {
    for (const code of LOCALES) {
      await useLocale(code);
      const { labels } = await measure(DESKTOP);
      for (const label of labels) assert.equal(label.px, 11, `${code} "${label.text}" on the desktop cube: ${label.px} px`);
    }
  });

  for (const code of LOCALES) {
    for (const [name, cube] of [['phone', PHONE], ['desktop', DESKTOP]] as const) {
      it(`every ${code} face label fits its face on the ${name} cube, at 9 px or more with 2 px of air`, { skip: CONTRAST_BROWSER_SKIP }, async () => {
        await useLocale(code);
        const { labels } = await measure(cube);
        assert.equal(labels.length, 6);
        for (const label of labels) {
          assert.ok(label.font.includes('Fragment Mono'), label.font);
          assert.ok(label.px >= MIN_PX, `${code} "${label.text}" at ${label.px} px on the ${name} cube`);
          const air = (label.face - label.width) / 2;
          assert.ok(air >= MIN_AIR_PX, `${code} "${label.text}" is ${label.width} px wide in a ${label.face} px face (${air} px air) on the ${name} cube`);
        }
      });
    }
  }
});
