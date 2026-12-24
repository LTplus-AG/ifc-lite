/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The still of the site or city stop: the level itself at its rest pose, drawn by a real graphics card at 2560 x 1440,
 * so it lies on the live picture to the pixel. With NO_SUN.png the same picture follows with the sun switched off.
 * With LAMPS=few it shows the lamps a phone loads, for the upright still of the site.
 *
 *   IFC_GPU_CDP_URL=... node world/site/plate.mjs STOP OUT.png [NO_SUN.png]      needs the dev server; DPR=1 for a small trial
 *   python world/site/plate.py OUT.png public/world/STOP [NO_SUN.png WORK_DIR]
 *   python world/site/plate.py upright OUT.png public/world/STOP      only the two upright ones
 */
import { createRequire } from 'node:module';

const root = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = root('@playwright/test');
const [stop, out, dark] = process.argv.slice(2);
if (!out) throw new Error('name the stop and the picture to write');
const remote = process.env.IFC_GPU_CDP_URL;
if (!remote) throw new Error('a still wants a real graphics card: set IFC_GPU_CDP_URL');
const browser = await chromium.connectOverCDP(remote);
const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: Number(process.env.DPR ?? 2) });
const page = await context.newPage();
page.on('pageerror', (error) => { console.error(error.message); process.exitCode = 1; });
if (process.env.LAMPS === 'few') {
  await page.route(/\/lamps-(near|wide)\.bin/, (route) => route.continue({ url: route.request().url().replace('.bin', '-s.bin') }));
}
await page.goto(`${process.env.BASE ?? 'http://localhost:5181'}/level.html?level=${stop}&t=0&time=0&note=0&quality=high`);
await page.waitForFunction(() => document.documentElement.dataset.ready === 'true', null, { timeout: 240000 });

async function take(path) {
  // Textures reach the card with the first frames; draw once more when they are all there.
  await page.evaluate(() => { window.harness.go(0); });
  await page.waitForTimeout(1500);
  await page.screenshot({ path, timeout: 120000 });
}
await take(out);
if (dark) {
  const lamps = await page.evaluate(() => {
    const found = new Set();
    window.harness.level.root.traverse(({ material }) => {
      for (const one of [material].flat()) if (one?.uniforms?.sunLight) found.add(one.uniforms.sunLight);
    });
    // The level keeps filling its own colour; the materials now look at another one, which stays black.
    for (const uniform of found) uniform.value = uniform.value.clone().setRGB(0, 0, 0);
    return found.size;
  });
  if (!lamps) throw new Error(`${stop} has no material with a sun`);
  await take(dark);
}
await context.close();
process.exit();
