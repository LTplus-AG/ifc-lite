/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the stills take from the page: pictures at rest, in the size of the stills.
 * The storey with its dimension lines and without: OUT_DIR/storey/lines.png and bare.png, lines-p.png and bare-p.png for upright screens.
 * The house on upright screens: OUT_DIR/lake-p.png, and pale-p.png and dark-p.png, where the lake is one flat colour.
 * `encode.py plate` lays them over the stills with `--lines` and `--water`.
 *   node world/tools/lines.mjs OUT_DIR [building|storey]     needs the dev server; CDP_URL names a running browser with a graphics card
 */
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../../../../package.json', import.meta.url))('@playwright/test');
const [out, only] = process.argv.slice(2);
if (!out) throw new Error('name the folder to write to');
const { CDP_URL } = process.env;
const browser = CDP_URL ? await chromium.connectOverCDP(CDP_URL) : await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

/** One screenshot per name, each after `prepare(name)` ran in the page. */
async function take(stop, width, names, end, prepare) {
  const page = await browser.newPage({ viewport: { width, height: 720 }, deviceScaleFactor: 2 });
  page.on('pageerror', (error) => { console.error(error.message); process.exitCode = 1; });
  await page.goto(`${process.env.BASE ?? 'http://localhost:5181'}/level.html?level=${stop}&t=0&time=0&note=0&quality=high`, { timeout: 120000 });
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true', null, { timeout: 240000 });
  for (const name of names) {
    await page.evaluate(prepare, name);
    // Textures reach the card with the first frames.
    await page.waitForTimeout(3000);
    await page.screenshot({ path: `${out}/${stop === 'building' ? '' : `${stop}/`}${name}${end}.png`, timeout: 120000 });
  }
  await page.close();
}

const lines = (name) => {
  const { level, go } = window.harness;
  const dimensions = level.root.getObjectByName('dimensions');
  if (!dimensions) throw new Error('the storey has no dimension lines');
  dimensions.material.visible = name === 'lines';
  go(0);
};
const lake = (name) => {
  const { level, go } = window.harness;
  const water = level.root.getObjectByName('lake');
  if (!water) throw new Error('the house has no lake');
  const { uniforms } = water.material;
  // Its own copies: the hills share the haze, the house the switch between picture and drawing.
  uniforms.whole = { value: name === 'lake' ? 0 : 1 };
  if (name !== 'lake') uniforms.haze = { value: uniforms.haze.value.clone().setScalar(name === 'pale' ? 0.3 : 0) };
  go(0);
};

// Four wide and five high still counts as a wide screen (UPRIGHT in src/world/route.ts), so the upright pictures are a little narrower.
if (only !== 'building') for (const [end, width] of [['', 1280], ['-p', 574]]) await take('storey', width, ['lines', 'bare'], end, lines);
if (only !== 'storey') await take('building', 574, ['lake', 'pale', 'dark'], '-p', lake);
await browser.close();
