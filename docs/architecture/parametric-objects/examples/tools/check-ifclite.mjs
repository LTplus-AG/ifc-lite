/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// ifc-lite parser check. Usage: IFCX_DIST=<packages/ifcx/dist of a built ifc-lite checkout> node check-ifclite.mjs <file.ifcx>
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.IFCX_DIST;
if (!dist) throw new Error('set IFCX_DIST to packages/ifcx/dist of a built ifc-lite checkout');
const entry = resolve(dist, 'index.js');
const { parseIfcx } = await import(pathToFileURL(entry).href);
// The relationship enum from the @ifc-lite/data build the parser itself loads.
const { RelationshipType } = await import(pathToFileURL(createRequire(entry).resolve('@ifc-lite/data')).href);
const DEFINES_BY_TYPE = RelationshipType.DefinesByType;
if (typeof DEFINES_BY_TYPE !== 'number') throw new Error('@ifc-lite/data has no RelationshipType.DefinesByType');
const buf = readFileSync(process.argv[2]);
const r = await parseIfcx(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const types = {};
for (const [, id] of r.pathToId) { const t = r.entities.getTypeName(id); types[t] = (types[t] || 0) + 1; }
console.log('entities', r.entityCount, JSON.stringify(types));
for (const [path, id] of r.pathToId) {
  const t = r.entities.getTypeName(id);
  if (!t.endsWith('Type')) continue;
  const occ = r.relationships.getRelated(id, DEFINES_BY_TYPE, 'forward').map((o) => `${r.entities.getTypeName(o)} ${r.idToPath.get(o)}`);
  console.log('type', t, r.entities.getName(id), path, '-> DefinesByType', JSON.stringify(occ));
}
console.log('meshes', r.meshes.length);
for (const m of r.meshes) console.log('  mesh', r.entities.getTypeName(m.expressId), r.idToPath.get(m.expressId), 'vertices', m.positions.length / 3, 'triangles', m.indices.length / 3);
