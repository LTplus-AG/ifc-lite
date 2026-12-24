// Fills the empty `expected` lists from the TypeScript exporter; run inside packages/export after the build.
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, extractPredefinedPropertySetNames } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './dist/index.js';
const F = '../../rust/export/tests/fixtures/step_log_parity_vectors.json', d = JSON.parse(readFileSync(F, 'utf8'));
let same = 0; const diff = [], filled = {}, lines = (t) => { const l = t.split('\n'); if (l.at(-1) === '') l.pop(); return l; };
for (const c of d.cases) {
  const src = d.sources[c.source], maxId = Math.max(...src.map((l) => Number(/^#(\d+)=/.exec(l)?.[1] ?? 0)));
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(`${src.join('\n')}\n`).buffer);
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor((id, cur = view, occ = id) => extractPropertiesOnDemand(store, id, cur, occ));
  view.setPredefinedSetNames((id, occ, cur = view) => extractPredefinedPropertySetNames(store, id, cur, occ));
  view.setQuantityExtractor((id) => extractQuantitiesOnDemand(store, id));
  for (const e of c.log.newEntities ?? []) view.restoreNewEntity(e);
  view.importMutations(JSON.stringify(c.log));
  const r = new StepExporter(store, view).export({ schema: c.schema ?? store.schemaVersion ?? 'IFC4', timeStamp: d.timeStamp, ...(c.log.georefMutations ? { georefMutations: c.log.georefMutations } : {}) });
  const g = new Set(src.flatMap((l) => [...l.matchAll(/'([0-9A-Za-z_$]{22})'/g)].map((m) => m[1])));
  const out = lines(new TextDecoder().decode(r.content)).map((l) => { const m = /^#(\d+)=IFC\w+\('([0-9A-Za-z_$]{22})'/.exec(l); return m && Number(m[1]) > maxId && !g.has(m[2]) ? l.replace(m[2], '<GUID>') : l; });
  if (!c.expected.length) { c.expected = out; filled[c.name] = out; console.log(`RC - ${c.name}: ${r.stats.warnings.length} warnings, ${out.filter((l) => /MAPCONV|PROPERTYSET\(|LISTVALUE/.test(l)).join(' ').slice(0, 400)}`); }
  else if (JSON.stringify(out) === JSON.stringify(c.expected)) same++; else diff.push(c.name);
}
console.log(`RC ${diff.length ? 1 : 0} vectors: ${same} as before, changed: ${diff.join(' ') || 'none'}`);
const b64 = gzipSync(JSON.stringify(filled), { level: 9 }).toString('base64');
for (let i = 0; i < b64.length; i += 180) console.log(`RC V ${b64.slice(i, i + 180)}`);
writeFileSync(F, JSON.stringify(d, null, 1) + '\n');
