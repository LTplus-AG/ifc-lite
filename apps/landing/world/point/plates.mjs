/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stills of stops `point` and `bits` at the exact rest pose, taken with the page's own shaders: many exposures, each
 * from another place on the lens and another part of the pixel, averaged as light. That gives true depth of field and
 * edges without steps, and the live picture agrees with it because it is the same scene.
 *
 *   OUT=folder node world/point/plates.mjs [point|bits|all] [exposures]     needs the dev server and a browser with a GPU
 *   uv run --no-project --with pillow --with numpy python world/point/plates.py folder   then writes public/world/<stop>/plate*.avif
 * IFC_GPU_CDP_URL names a running browser. SIZE=1440x900 for a test.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const root = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = root('@playwright/test');
const only = process.argv[2] === 'all' ? undefined : process.argv[2];
const folder = process.env.OUT;
if (!folder) throw new Error('OUT names the folder for the PNG files');
mkdirSync(folder, { recursive: true });
const exposures = Number(process.argv[3] ?? 96);

/** Point in focus in level units, and radius of the lens as a share of the camera distance. */
const LENS = {
  point: { focus: [0, -0.76, -3.05], radius: 0.0042 },
  bits: { focus: [0, 0, 0], radius: 0.0085 },
};
const FRAMES = process.env.SIZE
  ? [{ name: 'plate', size: process.env.SIZE.split('x').map(Number) }]
  : [
    { name: 'plate', size: [2560, 1440] },
    // Upright screens: `point` breaks its line differently there. The levels switch below an aspect of 0.8, so this is as
    // wide as an upright picture can be, and every narrower screen crops its sides.
    { name: 'plate-p', size: [1438, 1800] },
  ];

/** Runs in the page. Returns the averaged picture as a PNG data URL. */
const expose = ({ count, focus, radius }) => {
  const { harness } = window;
  const { layer, pipeline, renderer, level } = harness;
  const gl = renderer.getContext();
  const [w, h] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
  pipeline.effects.lens = false;
  pipeline.effects.smaa = false;
  const update = level.update.bind(level);
  level.update = (frame) => {
    update(frame);
    // The shader of the table softens type by itself; here the lens does it.
    level.root.traverse((object) => {
      const own = object.material?.uniforms?.uFocus;
      if (own) own.value.y = 0;
    });
  };
  const aim = layer.aim.bind(layer);
  let shot = 0;
  layer.aim = (pose, aspect) => {
    aim(pose, aspect);
    const { camera } = layer;
    const angle = shot * 2.399963;
    const r = radius * pose.distance * Math.sqrt((shot + 0.5) / count);
    const away = camera.position.clone().set(...focus).sub(camera.position);
    const forward = away.clone().set(0, 0, -1).applyQuaternion(camera.quaternion);
    const right = away.clone().set(1, 0, 0).applyQuaternion(camera.quaternion);
    const up = away.clone().set(0, 1, 0).applyQuaternion(camera.quaternion);
    const plane = away.dot(forward);
    const [dx, dy] = [r * Math.cos(angle), r * Math.sin(angle)];
    camera.position.addScaledVector(right, dx).addScaledVector(up, dy);
    // The film stays parallel and shifts, so the plane in focus does not move.
    const perPixel = (2 * Math.tan((camera.fov * Math.PI) / 360) * plane) / h;
    const pixel = [((shot * 0.754877666) % 1) - 0.5, ((shot * 0.569840296) % 1) - 0.5];
    camera.setViewOffset(w, h, -dx / perPixel + pixel[0], dy / perPixel + pixel[1], w, h);
    camera.updateMatrixWorld();
  };
  const toLight = Float32Array.from({ length: 256 }, (_, i) => (i / 255 <= 0.04045 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4));
  const sum = new Float32Array(w * h * 3);
  const bytes = new Uint8Array(w * h * 4);
  for (shot = 0; shot < count; shot += 1) {
    harness.go(0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    for (let i = 0, j = 0; i < bytes.length; i += 4, j += 3) {
      sum[j] += toLight[bytes[i]];
      sum[j + 1] += toLight[bytes[i + 1]];
      sum[j + 2] += toLight[bytes[i + 2]];
    }
  }
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [w, h];
  const picture = new ImageData(w, h);
  const back = (v) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const from = ((h - 1 - y) * w + x) * 3;
      const to = (y * w + x) * 4;
      // Half a step of noise keeps the dark slopes free of bands.
      const grain = Math.random() - 0.5;
      for (let c = 0; c < 3; c += 1) picture.data[to + c] = Math.round(back(sum[from + c] / count) + grain);
      picture.data[to + 3] = 255;
    }
  }
  canvas.getContext('2d').putImageData(picture, 0, 0);
  return canvas.toDataURL('image/png');
};

const cdp = process.env.IFC_GPU_CDP_URL;
const browser = cdp ? await chromium.connectOverCDP(cdp) : await chromium.launch();
const context = await browser.newContext({ deviceScaleFactor: 1 });
for (const id of Object.keys(LENS)) {
  if (only && only !== id) continue;
  for (const { name, size: [width, height] } of FRAMES) {
    const page = await context.newPage();
    page.on('pageerror', (error) => console.error(id, error.message));
    await page.setViewportSize({ width, height });
    await page.goto(`http://localhost:5181/level.html?level=${id}&note=0&t=0`, { waitUntil: 'load', timeout: 240000 });
    await page.waitForSelector('html[data-ready=true]', { timeout: 240000 });
    const url = await page.evaluate(expose, { count: exposures, ...LENS[id] });
    const file = `${folder}/${id}-${name}.png`;
    writeFileSync(file, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
    console.log(`${file} ${width}x${height} ${exposures} exposures`);
    await page.close();
  }
}
await context.close();
if (!cdp) await browser.close();

process.exit(0);
