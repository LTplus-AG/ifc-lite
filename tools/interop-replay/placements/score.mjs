// SPDX-License-Identifier: MPL-2.0
import {readFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
const read = file => JSON.parse(readFileSync(file,'utf8'));
const ref = read(new URL('./fixtures/expected.json',import.meta.url));
const got = read(process.argv[2]);
const errors = [];
let matched = 0;
function keys(path,a,b) {
  if (!b || typeof b !== 'object' || Array.isArray(b) ||
      !isDeepStrictEqual(Object.keys(a).sort(),Object.keys(b).sort())) errors.push(path+' unexpected or missing keys');
}
keys('cases',ref,got);
for (const [unit,model] of Object.entries(ref)) {
  const actual = got?.[unit];
  keys(unit,model,actual);
  if (actual?.scale !== model.scale) errors.push(unit+' scale');
  keys(unit+'/walls',model.walls,actual?.walls);
  for (const [id,wall] of Object.entries(model.walls)) {
    const row = actual?.walls?.[id], path = unit+'/'+id;
    const before = errors.length;
    keys(path,wall,row);
    if (wall.storey !== row?.storey) errors.push(path+' storey');
    const vertices = row?.corners;
    const seen = new Set();
    if (Array.isArray(vertices)) for (const p of vertices) {
      if (!Array.isArray(p) || p.length!==3 || !p.every(Number.isFinite)) {
        errors.push(path+' invalid xyz'); break;
      }
      const corner = wall.corners.findIndex(q=>Math.hypot(...p.map((v,i)=>v-q[i]))<=1e-5*model.scale);
      if (corner<0) { errors.push(path+' unexpected vertex '+JSON.stringify(p)); break; }
      seen.add(corner);
    }
    if (seen.size!==8) errors.push(path+' missing corners');
    if (errors.length===before && actual?.scale===model.scale) matched++;
  }
}
console.log(JSON.stringify({passed:!errors.length,matched,total:189,errors}));
if(errors.length) process.exitCode=1;
