#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
// node scripts/perf/gen-mapped-mep.mjs > mapped-mep.ifc
//
// Synthetic IFC2X3 workload for #13915. Match the reported occurrence/map
// counts and approximate flat and template triangle totals, not file size.
// Assumed mix: one-off pipe runs and a long tail of catalogue parts.
// The original file and its exact reuse distances are unavailable.
import { isMainEntry } from '../lib/is-main-entry.mjs';

const occurrences = 36_006;
const sources = 14_293;
const catalogue = 2_000;

// Use each map once, then repeat catalogue parts with frequency proportional
// to 1 / (rank + 10). A fixed shuffle interleaves sizes and service types.
function occurrenceOrder() {
  const ids = Array.from({ length: sources }, (_, i) => i);
  const weights = Array.from({ length: catalogue }, (_, i) => 1 / (i + 10));
  const total = weights.reduce((a, b) => a + b, 0);
  const extra = occurrences - sources - catalogue;
  let sum = 0;
  for (let i = 0; i < catalogue; i++) {
    sum += weights[i];
    const end = sources + i + 1 + Math.round(extra * sum / total);
    while (ids.length < end) ids.push(i);
  }
  let seed = 13915;
  for (let i = ids.length - 1; i > 0; i--) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const j = Math.floor((i + 1) * seed / 2 ** 32);
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids;
}

function generate() {
  let id = 0;
  const lines = [`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('mapped-mep.ifc','2026-01-01T00:00:00',('IFClite'),('IFClite'),'IFClite','IFClite','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;`];
  function add(record) {
    const ref = `#${++id}`;
    lines.push(`${ref}=${record};`);
    return ref;
  }
  const point = (x, y, z) => add(`IFCCARTESIANPOINT((${x}.,${y}.,${z}.))`);
  const axis = (p) => add(`IFCAXIS2PLACEMENT3D(${p},$,$)`);
  const guid = (i) => String(i).padStart(22, '0');
  const org = add("IFCORGANIZATION($,'IFClite',$,$,$)");
  const person = add("IFCPERSON($,'Generator',$,$,$,$,$,$)");
  const author = add(`IFCPERSONANDORGANIZATION(${person},${org},$)`);
  const app = add(`IFCAPPLICATION(${org},'1','Mapped MEP','IFClite')`);
  const history = add(`IFCOWNERHISTORY(${author},${app},$,.ADDED.,$,$,$,0)`);
  const origin = point(0, 0, 0);
  const frame = axis(origin);
  const ctx = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,${frame},$)`);
  const unit = add('IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)');
  const units = add(`IFCUNITASSIGNMENT((${unit}))`);
  add(`IFCPROJECT('${guid(0)}',${history},'MEP',$,$,$,$,(${ctx}),${units})`);
  const shape = (type, item) => add(`IFCSHAPEREPRESENTATION(${ctx},'Body','${type}',(${item}))`);
  const maps = Array.from({ length: sources }, (_, i) => {
    // Spread bends across ranks. Tune the mix to the reported triangle totals.
    const bend = i < catalogue
      ? Math.floor((i + 1) * 59 / 100) > Math.floor(i * 59 / 100)
      : i - catalogue < 4210;
    const r = 25 + 5 * (i % 10);
    const length = 250 + Math.floor(i / 10);
    const path = bend
      ? [origin, point(length, 0, 0), point(length + 200, 200, 0),
        point(length + 200, 500, 0), point(length + 400, 700, 0)]
      : [origin, point(1000 + length, 0, 0)];
    const line = add(`IFCPOLYLINE((${path.join(',')}))`);
    const pipe = add(`IFCSWEPTDISKSOLID(${line},${r}.,${r - 3}.,0.,${path.length - 1}.)`);
    const body = shape('AdvancedSweptSolid', pipe);
    const anchor = i % 4 === 0 ? axis(path.at(-1)) : frame;
    return { map: add(`IFCREPRESENTATIONMAP(${anchor},${body})`), bend };
  });
  const x = add('IFCDIRECTION((0.,1.,0.))');
  const y = add('IFCDIRECTION((-1.,0.,0.))');
  const targets = ['$, $', `${x},${y}`].map((axes) =>
    add(`IFCCARTESIANTRANSFORMATIONOPERATOR3D(${axes},${origin},1.,$)`));
  const rgb = add('IFCCOLOURRGB($,0.1,0.4,0.8)');
  const shading = add(`IFCSURFACESTYLESHADING(${rgb})`);
  const style = add(`IFCSURFACESTYLE('Supply',.BOTH.,(${shading}))`);
  const assignment = add(`IFCPRESENTATIONSTYLEASSIGNMENT((${style}))`);
  for (const [i, index] of occurrenceOrder().entries()) {
    const { map, bend } = maps[index];
    const item = add(`IFCMAPPEDITEM(${map},${targets[i % 2]})`);
    if (i % 3 === 0) add(`IFCSTYLEDITEM(${item},(${assignment}),$)`);
    const body = shape('MappedRepresentation', item);
    const rep = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${body}))`);
    const p = point((i % 50) * 4000, (Math.floor(i / 50) % 40) * 4000, Math.floor(i / 2000) * 3500);
    const placement = add(`IFCLOCALPLACEMENT($,${axis(p)})`);
    const type = bend ? 'IFCFLOWFITTING' : 'IFCFLOWSEGMENT';
    add(`${type}('${guid(i + 1)}',${history},'Pipe ${i}',$,$,${placement},${rep},$)`);
  }
  lines.push('ENDSEC;', 'END-ISO-10303-21;', '');
  return lines.join('\n');
}

if (isMainEntry(import.meta.url)) process.stdout.write(generate());
