/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Measures how well the headline of every stop reads on the picture behind it, at rest, on six screens. For each it
 * names the ink, the middle contrast with the picture behind the lines, the worst tenth, and the share below 3:1, which is
 * what WCAG asks of large letters. A stop with more than a tenth below is marked. Pictures go to a folder if one is named:
 *   node apps/landing/scripts/headline.mjs http://localhost:5181/ [folder] [stop,stop]
 */
import { chromium } from '@playwright/test';

const [url = 'http://localhost:5181/', folder, only] = process.argv.slice(2);
const SCREENS = [[1440, 900], [1920, 1080], [2560, 1440], [360, 740], [390, 844], [430, 932]];
const STOPS = only?.split(',') ?? ['site', 'city', 'building', 'storey', 'space', 'node', 'bolt', 'mesh', 'point', 'bits'];
const SETTLE = Number(process.env.SETTLE ?? 4000);

/** Runs in the page: the contrast of the ink with every pixel of the picture behind the lines of the headline. */
async function measure({ png, lines, ink }) {
  const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
  const linear = (value) => (value <= 10 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
  const light = (red, green, blue) => 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
  const own = light(...ink);
  const contrast = [];
  for (const { x, y, width, height } of lines) {
    const canvas = new OffscreenCanvas(Math.round(width), Math.round(height));
    const context = canvas.getContext('2d');
    context.drawImage(image, -Math.round(x), -Math.round(y));
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < data.length; i += 4) {
      const behind = light(data[i], data[i + 1], data[i + 2]);
      contrast.push((Math.max(behind, own) + 0.05) / (Math.min(behind, own) + 0.05));
    }
  }
  contrast.sort((a, b) => a - b);
  const at = (share) => contrast[Math.floor(contrast.length * share)] ?? 0;
  return { middle: at(0.5), worst: at(0.1), below: contrast.filter((value) => value < 3).length / contrast.length };
}

/** Runs in the page: where the lines of the headline are and what colour they have. Then takes them off the picture. */
function lift() {
  const headline = document.querySelector('.here :is(h1, h2)');
  const text = document.createRange();
  text.selectNodeContents(headline);
  const size = Number.parseFloat(getComputedStyle(headline).fontSize);
  // From the top of the capitals to the baseline: a line box is taller than its letters.
  const lines = [...text.getClientRects()].map(({ x, y, width, height }) => ({ x, y: y + height / 2 - size * 0.36, width, height: size * 0.72 }));
  const ink = getComputedStyle(headline).color.match(/\d+/g).slice(0, 3).map(Number);
  headline.style.visibility = 'hidden';
  return { lines, ink };
}

const cdp = process.env.IFC_GPU_CDP_URL;
const browser = cdp
  ? await chromium.connectOverCDP(cdp)
  : await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
let failed = 0;
for (const [width, height] of SCREENS) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: width < 600 });
  const page = await context.newPage();
  page.on('pageerror', (error) => console.log('page error', error.message));
  page.on('console', (message) => { if (/\[page\]/.test(message.text())) console.log(message.text()); });
  await page.goto(`${url}#${STOPS[0]}`);
  await page.waitForSelector('html.live', { timeout: 90_000 });
  for (const stop of STOPS) {
    await page.evaluate((id) => { location.hash = id; }, stop);
    await page.waitForSelector(`#${stop}.here`, { state: 'attached', timeout: 60_000 });
    await page.waitForTimeout(SETTLE);
    if (folder) await page.screenshot({ path: `${folder}/${width}-${stop}.png`, timeout: 120_000 });
    const { lines, ink } = await page.evaluate(lift);
    const png = await page.screenshot({ timeout: 120_000 });
    const { middle, worst, below } = await page.evaluate(measure, { png: png.toString('base64'), lines, ink });
    if (below > 0.1) failed += 1;
    console.log([String(width).padEnd(5), stop.padEnd(9), ink[0] > 128 ? 'white' : 'black', `middle ${middle.toFixed(1)}`.padEnd(12), `worst tenth ${worst.toFixed(1)}`.padEnd(17), `below 3:1 ${(below * 100).toFixed(0)} %`, below > 0.1 ? '  <--' : ''].join(' '));
  }
  await context.close();
}
console.log(`${failed} of ${SCREENS.length * STOPS.length} are hard to read`);
if (!cdp) await browser.close();
process.exit(0);
