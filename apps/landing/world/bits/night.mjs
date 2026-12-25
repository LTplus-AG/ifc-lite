/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The land of stop `site` at the end of the night, seen from straight above: what lies on the bit the camera falls
 * into. Drawn by the site level itself, as light before tone mapping, so the picture and the scene behind it agree.
 * Run both again when that level or its lamps change; a browser without a GPU is enough.
 *
 *   node world/bits/night.mjs FOLDER                                                  needs the dev server
 *   uv run --no-project --with pillow --with numpy python world/bits/night.py FOLDER  writes public/world/bits/*.webp
 */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const root = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = root('@playwright/test');
const [folder] = process.argv.slice(2);
if (!folder) throw new Error('name a folder for land.f32');

/** The moment at which the scene takes over, see PORTAL in src/world/composer.ts, and half the ground on the bit, km. */
const [T, REACH] = [-0.48, 250];
const SIZE = 1024;

const draw = ({ t, reach, size }) => {
  const { harness } = window;
  harness.go(t);
  const { layer, renderer, pipeline } = harness;
  const camera = layer.camera.clone();
  const height = 2 * layer.camera.position.length();
  camera.fov = (Math.atan(reach / height) * 360) / Math.PI;
  camera.aspect = 1;
  [camera.near, camera.far] = [height / 10, height * 3];
  camera.position.set(0, height, 0);
  camera.up.set(0, 0, -1);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  // The lamps come from their own file, sharper than this picture.
  layer.scene.traverse((object) => { if (object.isPoints) object.visible = false; });
  const target = pipeline.levelTarget.clone();
  target.setSize(size, size);
  renderer.setRenderTarget(target);
  renderer.clear();
  renderer.render(layer.scene, camera);
  const half = new Uint16Array(size * size * 4);
  renderer.readRenderTargetPixels(target, 0, 0, size, size, half);
  renderer.setRenderTarget(null);
  const real = (h) => {
    const e = (h >> 10) & 31;
    const m = h & 1023;
    return (h & 0x8000 ? -1 : 1) * (e ? 2 ** (e - 15) * (1 + m / 1024) : 2 ** -14 * (m / 1024));
  };
  return Array.from(half, real);
};

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 256, height: 256 } });
page.on('pageerror', (error) => console.error(error.message));
await page.goto(`http://localhost:5181/level.html?level=site&note=0&quality=medium&t=${T}`, { waitUntil: 'load', timeout: 240000 });
await page.waitForSelector('html[data-ready=true]', { timeout: 240000 });
const light = await page.evaluate(draw, { t: T, reach: REACH, size: SIZE });
writeFileSync(`${folder}/land.f32`, Float32Array.from(light));
console.log(`${folder}/land.f32 ${SIZE}x${SIZE}`);
await browser.close();
process.exit(0);
