/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/// <reference types="node" />
/**
 * Writes the terraced building in public/world/model/: `terrace.ifc`, its mesh `terrace.glb` (`terrace-web.glb` for the page), its facts `terrace.json`, and
 * `terrace-rev02.ifc`, the same building before the OG2 slab got its fire rating. Run with `pnpm run model`, see README.md.
 * All files appear together at the end, so they always come from one run.
 */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { checkHeights } from './check.ts';
import { StepIndex, describe, heroRecords } from './facts.ts';
import { HERO_BOLT } from './node.ts';
import { terrace } from './terrace.ts';
import { boundsOf, tessellate, writeGlb } from './tessellate.ts';

const { model, content } = terrace({ number: '03', fileName: 'terrace.ifc', date: '2026-12-18T09:00:00Z', ogTwoFireRating: true });
const previous = terrace({ number: '02', fileName: 'terrace-rev02.ifc', date: '2026-12-11T09:00:00Z', ogTwoFireRating: false });
const bytes = new TextEncoder().encode(content);

const meshes = await tessellate(bytes, new Map(model.elements.map(({ id, type }) => [id, type])));
const missing = model.elements.filter((element) => element.solids.length > 0 && !meshes.has(element.id));
if (missing.length > 0) throw new Error(`No mesh for ${missing.map(({ name }) => name).join(', ')}`);
const bounds = new Map([...meshes].map(([id, parts]) => [id, boundsOf(parts)]));
checkHeights(model, bounds);
const glb = await writeGlb(model, meshes);

const index = new StepIndex(content);
const room = model.spaces.find(({ name }) => name === 'OG2.01');
const bolt = model.elements.find(({ name }) => name === HERO_BOLT);
if (!room || !bolt) throw new Error('The corner room or the bolt is missing');
const step = {
  project: index.first('IfcProject'),
  building: index.first('IfcBuilding'),
  storey: index.record(model.storey('OG2').id, 'IfcBuildingStorey'),
  space: index.record(room.id, 'IfcSpace'),
  ...heroRecords(index, bolt),
};
const json = JSON.stringify(describe(model, content, bounds, { step }));

const out = new URL('../../public/world/model/', import.meta.url);
mkdirSync(out, { recursive: true });
const files: [string, string | Uint8Array][] = [
  ['terrace.ifc', bytes], ['terrace.glb', glb.plain], ['terrace-web.glb', glb.web], ['terrace.json', `${json}\n`], ['terrace-rev02.ifc', previous.content],
];
for (const [name, data] of files) writeFileSync(new URL(`${name}.part`, out), data);
for (const [name] of files) renameSync(new URL(`${name}.part`, out), new URL(name, out));

const triangles = [...meshes.values()].flat().reduce((sum, part) => sum + part.indices.length / 3, 0);
console.log(`${model.elements.length} elements, ${index.records} records, ${(bytes.length / 1e6).toFixed(2)} MB IFC, ${triangles} triangles, ${(glb.plain.length / 1e6).toFixed(2)} MB GLB, ${(glb.web.length / 1e6).toFixed(2)} MB for the web`);
// The kernel's runtime can keep the process open after dispose().
process.exit(0);
