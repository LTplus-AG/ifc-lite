/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The still of stop 7. It is the live picture at the rest pose with four samples per pixel: hairlines and flat facets
 * have nothing a path tracer would add, and this way still and live agree to the pixel. bolt_pack.py `mesh` packs it.
 *
 *   node world/blender/mesh_still.mjs OUT.png [http://localhost:5181] [upright]      GPU browser: set IFC_GPU_CDP_URL
 */
import { createRequire } from 'node:module';
import process from 'node:process';

const { chromium } = createRequire(new URL('../../../../package.json', import.meta.url))('@playwright/test');
const [out, server = 'http://localhost:5181', shape] = process.argv.slice(2);
if (!out) throw new Error('usage: mesh_still.mjs OUT.png [server] [upright]');
// Just narrower than UPRIGHT in route.ts, so the camera takes the pose for upright screens.
const viewport = shape === 'upright' ? { width: 1150, height: 1440 } : { width: 2560, height: 1440 };
const cdp = process.env.IFC_GPU_CDP_URL;
const browser = cdp ? await chromium.connectOverCDP(cdp) : await chromium.launch();
const context = await browser.newContext({ viewport, deviceScaleFactor: 2 });
const page = await context.newPage();
page.on('pageerror', (error) => console.error(error.message));
await page.goto(`${server}/level.html?level=mesh&t=0&quality=high&note=0`, { timeout: 120000 });
await page.waitForFunction(() => document.documentElement.dataset.ready === 'true', null, { timeout: 180000 });
await page.waitForTimeout(1500);
await page.screenshot({ path: out, timeout: 180000 });
await context.close();
if (!cdp) await browser.close();
process.exit(0);
