// Reading classifications on a model as the processing server delivers it (no source bytes), with one session edit:
// the reader before (packages/parser-old) and after (packages/parser) in turns, on the same store and the same edit.
// node --import tsx reader-timing.mjs <repo> <model.ifc> [rounds]
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
const [repo, model, rounds = '15'] = process.argv.slice(2);
const load = (p) => import(pathToFileURL(join(repo, p)).href);
const now = await load('packages/parser/src/index.ts'), old = await load('packages/parser-old/src/index.ts');
const { MutablePropertyView } = await load('packages/mutations/dist/index.js');
const { RelationshipType } = await load('packages/data/dist/index.js');
const file = readFileSync(model);
const parsed = await new now.IfcParser().parseColumnar(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), { disableWorkerScan: true });
const own = { ...parsed, relationships: undefined }, rows = new Map();
for (const id of parsed.onDemandClassificationMap?.keys() ?? []) rows.set(id, now.extractClassificationsOnDemand(own, id));
const server = { ...parsed, source: new Uint8Array(0), onDemandClassificationMap: undefined, resolvedClassifications: rows };
const types = [...parsed.entityIndex.byId.keys()].map((id) => [id, server.relationships.getRelated(id, RelationshipType.DefinesByType, 'forward')]).filter(([, o]) => o.length).sort((a, b) => b[1].length - a[1].length);
const elements = [...new Set([...types.flatMap(([, o]) => o), ...rows.keys()])];
const view = new MutablePropertyView(null, 'm'); view.setExpressIdWatermark(Math.max(...[...parsed.entityIndex.byId.keys()].slice(-1), 1) + 1e7);
const system = view.createEntity('IFCCLASSIFICATION', [null, null, null, 'Session', null, null, null]).expressId;
const ref = view.createEntity('IFCCLASSIFICATIONREFERENCE', [null, 'S1', 'New', `#${system}`, null, null]).expressId;
view.createEntity('IFCRELASSOCIATESCLASSIFICATION', ['relNew', null, null, null, [`#${types[0][0]}`], `#${ref}`]);
console.log(`RC model ${(file.length / 1e6).toFixed(0)} MB, elements read ${elements.length}, types ${types.length}, classified in the file ${rows.size}, occurrences of the type classified in the session ${types[0][1].length}`);
const read = (m, v) => { let n = 0, s = 0; for (const id of elements) for (const c of m.extractClassificationsOnDemand(server, id, v)) { n++; if (c.system === 'Session') s++; } return `${n} entries, ${s} from the session`; };
let edit = 0;
const tree = (m, v) => { view.setAttribute(ref, 'Name', `New ${edit++}`); return `${m.buildClassificationUsageTree(server, v).length} roots`; };
const mid = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
for (const [name, run, v] of [['all elements, no edit', read, undefined], ['all elements, session edit', read, view], ['tree rebuilt after an edit', tree, view]]) {
  const t = { old: [], now: [] }, out = {};
  for (let i = -3; i < Number(rounds); i++) for (const [k, m] of i % 2 ? [['old', old], ['now', now]] : [['now', now], ['old', old]]) {
    const a = performance.now(); out[k] = run(m, v); const d = performance.now() - a; if (i >= 0) t[k].push(d);
  }
  const f = (x) => x.toFixed(2);
  console.log(`RC ${name}: before ${f(mid(t.old))} ms (min ${f(Math.min(...t.old))}), after ${f(mid(t.now))} ms (min ${f(Math.min(...t.now))}), per element +${((mid(t.now) - mid(t.old)) / elements.length * 1e3).toFixed(3)} us | before ${out.old} | after ${out.now}`);
}
