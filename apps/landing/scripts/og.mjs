/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Photographs the opening of the page for link previews: public/og.jpg, 1200 x 630. It shows the still of the first
 * level, so it does not depend on the graphics card. Run it when that still changes, from the repository, with the
 * page served:
 *   node apps/landing/scripts/og.mjs http://localhost:5181/
 */
import { renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const url = process.argv[2] ?? 'http://localhost:5181/';
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
// The 3D world never arrives, so the page keeps showing the still.
await page.route(/world\/index\.ts|assets\/world-.*\.js/, () => undefined);
await page.goto(url);
await page.waitForSelector('html.world', { timeout: 30_000 });
await page.evaluate(async () => {
  const still = document.querySelector('.stop .plate');
  still.removeAttribute('srcset');
  await Promise.all([still.decode(), document.fonts.ready]);
});
await page.addStyleTag({ content: `
  .ruler, .note, .bar, .block .row:not(.links), .links a:not(.brand), .steps, .fold { display: none !important; }
  .world .block { border: 0; width: 0; height: 0; }
  .world .links .brand { left: 0 !important; height: 56px; padding: 0 24px !important; font-size: 1.375rem !important; }
  .world .say { left: 48px !important; right: 300px !important; bottom: 40px !important; }
  .world .say h1 { font-size: 108px !important; }` });
// A pointer in the corner would underline the name.
await page.mouse.move(600, 300);
const path = fileURLToPath(new URL('../public/og.jpg', import.meta.url));
// Under another name first, so that nobody ever reads half a picture.
const unfinished = path.replace('.jpg', '.tmp.jpg');
await page.screenshot({ path: unfinished, type: 'jpeg', quality: 84, timeout: 120_000 });
renameSync(unfinished, path);
await browser.close();
console.log(path);
