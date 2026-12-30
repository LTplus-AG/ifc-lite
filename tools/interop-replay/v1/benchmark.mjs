// SPDX-License-Identifier: MPL-2.0
// Portable benchmark v1. Only Node built-ins, including for the oracle.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const guid = n => String(n).padStart(22, '0');
const quote = s => "'" + s.replaceAll("'", "''") + "'";
const cases = ['base', 'renumbered', 'reassigned'];
const expected = { version: 1, cases: {} };
const inputs = {};

for (const name of cases) {
  const moved = name === 'reassigned';
  const rows = [
    [21, 'IfcWall', "O'Brien, #42", moved ? 12 : 11, 'A;1', 2.75],
    [22, 'IfcWall', "O'Brien, #42", 12, 'B', moved ? -1.25 : 0],
    [23, 'IfcBeam', 'Lintel', moved ? 11 : 12, '007', 1.5],
  ];
  expected.cases[name] = rows.map(([id, type, Name, level, Mark, Factor]) => ({
    GlobalId: guid(id), type, Name, storey: guid(level), Mark, Factor,
  }));

  const reverse = name === 'renumbered';
  const ref = n => '#' + (reverse ? 1001 + n * 17 : n);
  const lines = [];
  const add = (id, body) => lines.push(ref(id) + '=' + body + ';');
  const root = id => quote(guid(id)) + ',$,';
  add(1, "IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)");
  add(2, `IFCUNITASSIGNMENT((${ref(1)}))`);
  add(3, "IFCCARTESIANPOINT((0.,0.,0.))");
  add(4, `IFCAXIS2PLACEMENT3D(${ref(3)},$,$)`);
  add(5, `IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,${ref(4)},$)`);
  add(6, `IFCPROJECT(${root(6)}'Benchmark',$,$,$,$,(${ref(5)}),${ref(2)})`);
  add(7, `IFCBUILDING(${root(7)}'Block',$,$,$,$,$,.ELEMENT.,$,$,$)`);
  add(8, `IFCRELAGGREGATES(${root(8)}$,$,${ref(6)},(${ref(7)}))`);
  add(9, `IFCRELAGGREGATES(${root(9)}$,$,${ref(7)},(${ref(11)},${ref(12)}))`);
  for (const level of [11, 12]) {
    add(level, `IFCBUILDINGSTOREY(${root(level)}'Level ${level}',$,$,$,$,$,.ELEMENT.,${level === 11 ? 0 : 3}.)`);
    const members = rows.filter(r => r[3] === level).map(r => ref(r[0]));
    add(level + 4, `IFCRELCONTAINEDINSPATIALSTRUCTURE(${root(level+4)}$,$,(${members}),${ref(level)})`);
  }
  for (const [id, type, label, , mark, factor] of rows) {
    add(id, `${type.toUpperCase()}(${root(id)}${quote(label)},$,$,$,$,$,.NOTDEFINED.)`);
    add(id+10, `IFCPROPERTYSINGLEVALUE('Mark',$,IFCLABEL(${quote(mark)}),$)`);
    add(id+20, `IFCPROPERTYSINGLEVALUE('Factor',$,IFCREAL(${factor || '0.'}),$)`);
    add(id+30, `IFCPROPERTYSET(${root(id+30)}'Bench',$,(${ref(id+10)},${ref(id+20)}))`);
    add(id+40, `IFCRELDEFINESBYPROPERTIES(${root(id+40)}$,$,(${ref(id)}),${ref(id+30)})`);
  }
  inputs[name] = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Interoperability benchmark'),'2;1');
FILE_NAME('${name}.ifc','2026-01-01T00:00:00',('Benchmark'),('Benchmark'),'Node','Benchmark','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${(reverse ? lines.reverse() : lines).join('\n')}
ENDSEC;
END-ISO-10303-21;
`;
}

const [command, target, ...extra] = process.argv.slice(2);
if (!target || extra.length || !['generate', 'score'].includes(command)) {
  throw Error('Usage: node benchmark.mjs generate DIRECTORY | score RESULTS.json');
}
if (command === 'generate') {
  mkdirSync(target, { recursive: true });
  for (const name of cases) writeFileSync(join(target, name + '.ifc'), inputs[name]);
  writeFileSync(join(target, 'expected.json'), JSON.stringify(expected, null, 2) + '\n');
} else {
  const result = JSON.parse(readFileSync(target, 'utf8'));
  const errors = [];
  let matched = 0;
  const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  if (!object(result) || result.version !== 1 || Object.keys(result).length !== 2 ||
      !object(result.cases) || !isDeepStrictEqual(Object.keys(result.cases).sort(), [...cases].sort())) {
    errors.push('Expected version 1 and exactly the three named cases');
  } else {
    for (const name of cases) {
      const actual = result.cases[name];
      if (!Array.isArray(actual)) {
        errors.push(name + ': expected array');
        continue;
      }
      if (actual.length !== expected.cases[name].length) errors.push(name + ': wrong row count');
      for (const row of expected.cases[name]) {
        const hits = actual.filter(r => r?.GlobalId === row.GlobalId);
        if (hits.length === 1 && isDeepStrictEqual(hits[0], row)) matched++;
        else errors.push(name + '/' + row.GlobalId + ': missing, duplicate or different row');
      }
    }
  }
  console.log(JSON.stringify({ passed: !errors.length, matched, total: Object.values(expected.cases).flat().length, errors }));
  if (errors.length) process.exitCode = 1;
}
