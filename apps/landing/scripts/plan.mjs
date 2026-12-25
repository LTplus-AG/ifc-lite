/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Draws samples/terrace-og2.svg from the page's own model with the code the page shows under "Cut it open", adds the
 * names of the rooms from their IfcSpace, crops the sheet to the drawing and rounds to a hundredth of a millimetre on paper. Run it when terrace.ifc changes,
 * from a folder where @ifc-lite/geometry and @ifc-lite/drawing-2d resolve:
 *   node path/to/plan.mjs path/to/terrace.ifc path/to/terrace.json path/to/terrace-og2.svg
 * No door swings: the doors of the model state no operation type, and the exporter does not guess one.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const resolve = createRequire(`${process.cwd()}/`).resolve;
const { GeometryProcessor } = await import(pathToFileURL(resolve('@ifc-lite/geometry')).href);
const { generateFloorPlan, exportToSVG, projectTo2D } = await import(pathToFileURL(resolve('@ifc-lite/drawing-2d')).href);

const [from, facts, to] = process.argv.slice(2);
if (!from || !facts || !to) throw new Error('Usage: node plan.mjs terrace.ifc terrace.json terrace-og2.svg');
/** Height of the capitals of a room name, in metres on the floor. */
const LETTERS = 0.72;
/** Which way the next line of text lies in the drawing. */
const DOWN = 1;

const geometry = new GeometryProcessor();
await geometry.init();
const { meshes } = await geometry.process(new Uint8Array(await readFile(from)));
const plan = await generateFloorPlan(meshes, 8, { includeProjection: false });
const { spaces } = JSON.parse(await readFile(facts, 'utf8'));
const cuts = plan.lines.flatMap(({ line }) => [line.start, line.end]);
plan.annotationTexts = spaces.filter(({ storey }) => storey === 'OG2').flatMap(({ longName, bounds: { min, max } }) => {
  // IFC counts height in z, the meshes in y.
  const at = projectTo2D({ x: (min[0] + max[0]) / 2, y: 8, z: -(min[1] + max[1]) / 2 }, 'y', false);
  const fits = (text) => text.length * LETTERS * 0.56 < max[0] - min[0] - 0.2;
  // On two lines where one is too long. A room too small for that goes without.
  const lines = fits(longName) ? [longName] : longName.split(' ');
  if (!lines.every(fits)) return [];
  // In the middle of the room, or as far from it as the columns there ask for.
  const half = { x: (Math.max(...lines.map((text) => text.length)) * LETTERS * 0.56) / 2, y: (lines.length * LETTERS * 1.15) / 2 };
  const clear = (shift) => !cuts.some(({ x, y }) => Math.abs(x - at.x) < half.x + 0.1 && Math.abs(y - at.y - shift) < half.y + 0.1);
  const shift = [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.6, -1.6].find(clear) ?? 0;
  return lines.map((value, line) => ({
    at: { x: at.x, y: at.y + shift + (line - (lines.length - 1) / 2) * LETTERS * 1.15 * DOWN },
    value, height: LETTERS, direction: { x: 1, y: 0 }, hAlign: 'center', vAlign: 'middle',
  }));
});
const svg = exportToSVG(plan, { showHatching: true });

const cut = svg.slice(svg.indexOf('id="cut-lines"'));
const numbers = [...cut.matchAll(/\b(x|y)[12]="(-?[\d.]+)"/g)];
const range = (axis) => {
  const values = numbers.filter(([, name]) => name === axis).map(([, , value]) => Number(value));
  return [Math.min(...values) - 2, Math.max(...values) + 2];
};
const [left, right] = range('x');
const [top, bottom] = range('y');
const box = [left, top, right - left, bottom - top].map((value) => value.toFixed(1));
const out = svg
  .replace(/\s+width="[^"]*mm"\s+height="[^"]*mm"\s+viewBox="[^"]*"/, ` width="${box[2]}mm" height="${box[3]}mm" viewBox="${box.join(' ')}"`)
  // No paper of its own: the page puts it on the paper of its theme.
  .replace(/<rect width="100%" height="100%"[^>]*\/>\n?/, '')
  .replace(/-?\d+\.\d{3,}/g, (value) => String(Number(Number(value).toFixed(2))))
  .replace(/ inkscape:[a-z]+="[^"]*"/g, '')
  .replace(/\n\s+/g, '\n');
await writeFile(to, out);
console.log(`${to}: ${out.length} bytes, ${plan.stats.cutLineCount} cut lines, sheet ${box[2]} x ${box[3]} mm`);
