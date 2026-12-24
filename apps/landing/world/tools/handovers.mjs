/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Photographs every handover of the journey: eight moments of each crossfade, each as the visitor sees it (both), as the outer
 * level alone draws it (outer), as the inner one alone does (inner), and once more on the way back (back).
 * `handovers.py` then says how far apart the two levels are and lays the pictures side by side.
 *   node world/tools/handovers.mjs OUT_DIR [node,bits | all] [wide,phone]
 * A handover is named after its outer stop. Needs the dev server (BASE) and a graphics card (CDP_URL names a running browser with one);
 * without a card it draws in software: slow, and small enough only to see that everything loads.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../../../../package.json', import.meta.url))('@playwright/test');
const [out, which = 'all', screens = 'wide,phone'] = process.argv.slice(2);
if (!out) throw new Error('name the folder to write to');
const { CDP_URL, BASE = 'http://localhost:5181' } = process.env;
const STOPS = [...readFileSync(new URL('../../src/world/journey.ts', import.meta.url), 'utf8').matchAll(/\{ id: '(\w+)'/g)].map((found) => found[1]);
const SCREENS = {
  wide: { viewport: { width: CDP_URL ? 1920 : 480, height: CDP_URL ? 1080 : 270 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: CDP_URL ? 3 : 1, isMobile: true, hasTouch: true },
};
const MOMENTS = 8;

const pairs = which === 'all' ? STOPS.map((_, k) => k) : which.split(',').map((id) => STOPS.indexOf(id));
if (pairs.includes(-1)) throw new Error(`the stops are ${STOPS.join(', ')}`);
for (const screen of screens.split(',')) if (!SCREENS[screen]) throw new Error(`the screens are ${Object.keys(SCREENS).join(', ')}`);

/** In the page: holds the world still and lets one level draw alone. Returns the stretch in which both levels are seen. */
function rig(k) {
  const FRAMES = 24;
  const { world } = window;
  const { composer } = world.parts;
  world.wake = () => {};
  world.governor.fixed = true;
  world.governor.rung = 0;
  const compose = composer.compose.bind(composer);
  let alone = 'both';
  let shot;
  composer.compose = (view) => {
    shot = compose(view);
    // No stills: this compares the levels themselves.
    shot.plates = [];
    if (alone !== 'both' && shot.child) {
      if (alone === 'inner') Object.assign(shot, { parent: shot.child, portal: null });
      Object.assign(shot, { child: null, childWeight: 0, parentWeight: 1 });
    }
    return shot;
  };
  const draw = (p) => {
    // The same second of the day in every picture, and no picture carried over from the one before.
    Object.assign(world, { time: 40, settle: 0, refine: 0 });
    world.draw(p, 0);
  };
  window.photograph = (p, only) => {
    alone = only;
    // Edges are smoothed with the frames before, and the one before may be from far away: draw until nothing of it is left.
    for (let i = 0; i < FRAMES; i++) draw(p);
    return document.querySelector('canvas').toDataURL('image/png');
  };
  const seen = [];
  for (let t = 0.2; t < 1; t += 0.01) {
    draw(k + t);
    if (shot.child && shot.childWeight > 0.01 && shot.parentWeight > 0.01) seen.push(t);
  }
  return [seen[0], seen[seen.length - 1]];
}

const browser = CDP_URL ? await chromium.connectOverCDP(CDP_URL) : await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
for (const screen of screens.split(',')) for (const k of pairs) {
  const name = `${STOPS[k]}-${STOPS[(k + 1) % STOPS.length]}-${screen}`;
  const context = await browser.newContext(SCREENS[screen]);
  const page = await context.newPage();
  const fault = (text) => { console.error(name, text); process.exitCode = 1; };
  page.on('pageerror', (error) => fault(error.message));
  // A missing file is named by its response; the console says only that there was one.
  page.on('console', (message) => { if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) fault(message.text()); });
  page.on('response', (response) => { if (response.status() >= 400 && !response.url().endsWith('/favicon.ico')) fault(`${response.status()} ${response.url()}`); });
  // Somebody saving a file must not reload the page half way.
  await page.routeWebSocket(/./, () => {});
  await page.goto(`${BASE}/level.html?level=all&note=0&stills=0&quality=${screen === 'wide' ? 'high' : 'low'}&p=${k + 0.5}`, { timeout: 240000 });
  await page.waitForFunction((k) => { const streamer = window.world?.parts.streamer; return streamer?.isReal(k) && streamer.isReal(k + 1); }, k, { polling: 300, timeout: 600000 });
  // Textures reach the card with the first frames.
  await page.waitForTimeout(3000);
  const [from, to] = await page.evaluate(rig, k);
  mkdirSync(`${out}/${name}`, { recursive: true });
  const take = async (file, p, only) => {
    const url = await page.evaluate(([p, only]) => window.photograph(p, only), [p, only]);
    writeFileSync(`${out}/${name}/${file}.png`, Buffer.from(url.split(',')[1], 'base64'));
  };
  const moments = Array.from({ length: MOMENTS }, (_, i) => from + ((to - from) * i) / (MOMENTS - 1));
  for (const t of moments) for (const only of ['both', 'outer', 'inner']) await take(`${only}_${t.toFixed(3)}`, k + t, only);
  for (const t of moments.toReversed()) await take(`back_${t.toFixed(3)}`, k + t, 'both');
  console.log(name, `${from.toFixed(2)} to ${to.toFixed(2)}`);
  await context.close();
}
if (!CDP_URL) await browser.close();
process.exit();
