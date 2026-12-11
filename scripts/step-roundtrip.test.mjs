// SPDX-License-Identifier: MPL-2.0

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as cmp from './step-roundtrip/compare.mjs';
import { byteView, indexStep } from './step-roundtrip/records.mjs';
import { chooseProperty, comparePropertyEdit, EDIT_VALUE } from './step-roundtrip/property.mjs';
const { compareStep } = cmp;

function step(records) {
  return Buffer.from(`ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('audit'),'2;1');\nFILE_NAME('audit.ifc','2026-01-01T00:00:00',(),(),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${records}\nENDSEC;\nEND-ISO-10303-21;\n`);
}

test('a bijection preserves GlobalIds, cyclic references, exact real values and record multiplicity', () => {
  const a = step(`#1=IFCWALL('0AAAAAAAAAAAAAAAAAAAAA',#2);
#2=IFCLOCALPLACEMENT(#3,(1.2300E1,-0.000));
#3=IFCLOCALPLACEMENT(#2,(-9.,1.E+999));
#4=IFCCARTESIANPOINT((0.,0.));`);
  const b = step(`#94=IFCCARTESIANPOINT((0.0,0.0));
/* #1=';'; */ #93=IFCLOCALPLACEMENT(#92,(-9.0,10.E+998));
#91=ifcwall('0AAAAAAAAAAAAAAAAAAAAA',#92);
#92=IFCLOCALPLACEMENT(#93,(12.3,-0.));`);
  assert.equal(compareStep(a, b).correspondence, 'renumbered');
});

test('scalar changes cannot hide behind JS Number rounding, token normalization or decoding', () => {
  for (const [a, b] of [
    ['1.000000000000000001', '1.'], ['9007199254740992', '9007199254740993'], ['1.E930', '2.E930'],
    ['1.E-930', '0.'], ['1.', '1'], ['-0.', '0.'], ['.T.', '.U.'], ['$', '*'],
    ["'a''b;#10'", "'A''b;#10'"], ["'\\X2\\0041\\X0\\'", "'A'"], ["'0AAAAAAAAAAAAAAAAAAAAA'", "'0AAAAAAAAAAAAAAAAAAAAB'"],
  ]) {
    assert.notEqual(compareStep(step(`#1=IFCCUSTOM(${a});`), step(`#1=IFCCUSTOM(${b});`)).status, 'pass');
  }
  const bytes = step("#1=IFCLABEL('~');");
  const a = Buffer.from(bytes);
  const b = Buffer.from(bytes);
  a[bytes.indexOf('~')] = 0xff;
  b[bytes.indexOf('~')] = 0xfe;
  assert.equal(compareStep(a, b).cause, 'string bytes changed');
});

test('structural hashes alone cannot equate one cycle with two disconnected cycles', () => {
  const a = step('#1=A(#2);#2=A(#3);#3=A(#4);#4=A(#1);');
  const b = step('#5=A(#6);#6=A(#5);#7=A(#8);#8=A(#7);');
  assert.notEqual(compareStep(a, b).status, 'pass');
  assert.notEqual(compareStep(a, step('#5=A(#6);#6=A(#7);#7=A(#8);#8=A(#9);')).status, 'pass');
});

test('opaque extra sections, malformed framing and duplicate IDs cannot disappear silently', () => {
  const valid = step('#1=A($);');
  for (const bad of [
    step('#1=A($);#1=A($);'), step('#1=A($)'), step('#1=A(@);'), step('#1=;'), step('#1=A;'), step('#1=();'),
    step('#1=(1);'), step('#1=A(();'), step('#1=A());'), step('#1=A()B();'), step('#1=(A() 1);'),
    step('#1=(A() B);'), step('#1=(A(), B());'), step('#1=(A()());'), step('#1=A($ $);'), step('#1=A((1 2));'),
    step('#1=A(1,);'), step('#1=A(,1);'), step('#1=(A($ $) B());'), step("#1=A(IFCLABEL('a' 'b'));"), step('#1=A(IFCLABEL());'),
    Buffer.from('not STEP'),
    Buffer.from(valid.toString().replace('HEADER;', 'HEADER;;')),
    Buffer.from(valid.toString().replace('HEADER;', 'HEADER;(A());')),
    Buffer.from(valid.toString().replace('DATA;', 'DATA/*a*/ EXTRA /*b*/;')),
    Buffer.from(valid.toString().replace('END-ISO', 'DATA;#2=A(*);ENDSEC;END-ISO')),
  ]) {
    assert.notEqual(compareStep(bad, valid).status, 'pass');
    // Identical malformed, unsupported-token or duplicate-ID inputs must not short-circuit to pass.
    assert.equal(compareStep(bad, Buffer.from(bad)).status, 'inconclusive');
  }
  assert.equal(compareStep(step('#1=A(@);'), Buffer.from(step('#1=A(@);').toString().replace("'audit.ifc'", "'b.ifc'"))).status, 'inconclusive');
  assert.equal(compareStep(valid, Buffer.from(valid.toString().replace('DATA;', 'DATA/*a*/ /*b*/;'))).status, 'pass');
  const complex = step('#1=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));\n#2=A();\n#3=A($,$);');
  assert.equal(compareStep(complex, Buffer.from(complex)).status, 'pass');
});

test('only the expected property and header timestamp may change', () => {
  const before = step(`#1=IFCWALL('0AAAAAAAAAAAAAAAAAAAAA',$);
#2=IFCPROPERTYSET('0BAAAAAAAAAAAAAAAAAAAA',$,'Pset_Test',$,(#3));
#3=IFCPROPERTYSINGLEVALUE('Probe',$,IFCLABEL('before'),$);
#4=IFCRELDEFINESBYPROPERTIES('0CAAAAAAAAAAAAAAAAAAAA',$,$,$,(#1),#2);`);
  const source = indexStep(byteView(before));
  const target = chooseProperty(source);
  assert.equal(target.propId, 3);
  const edited = before.toString().replace("'before'", `'${EDIT_VALUE}'`).replace('2026-01-01', '2027-01-01');
  assert.equal(comparePropertyEdit(source, Buffer.from(edited), target, '2027-01-01T00:00:00').status, 'pass');
  assert.equal(comparePropertyEdit(source, Buffer.from(edited), target, '2028-01-01T00:00:00').status, 'fail');
  assert.equal(comparePropertyEdit(source, Buffer.from(before.toString().replace("'before'", `'${EDIT_VALUE}'`)), target).status, 'fail');
  assert.equal(comparePropertyEdit(source, Buffer.from(edited.replace('#1=IFCWALL', '#1 = IFCWALL')), target).status, 'fail');
  assert.equal(comparePropertyEdit(source, Buffer.from(edited.replace('IFCLABEL', 'IFCTEXT')), target).status, 'fail');
  assert.equal(comparePropertyEdit(source, Buffer.from(edited.replace('#3=IFC', '#0003 = IFC')), target).status, 'fail');
  assert.equal(comparePropertyEdit(source, Buffer.from(edited.replace('2027-01-01T00:00:00', 'arbitrary text')), target).status, 'fail');
  const shared = indexStep(byteView(step(before.toString().split('DATA;\n')[1].split('ENDSEC;')[0] + '#5=OTHER(#3);')));
  assert.equal(chooseProperty(shared), undefined);
  const paren = indexStep(byteView(Buffer.from(before.toString().replace("'Probe'", "'Door Width (nominal)'"))));
  assert.equal(chooseProperty(paren)?.propName, 'Door Width (nominal)');
  const utf8 = indexStep(byteView(Buffer.from(before.toString().replace("'Probe'", "'Tür'"), 'utf8')));
  assert.equal(chooseProperty(utf8)?.propName, 'Tür');
  const emptyTs = indexStep(byteView(Buffer.from(before.toString().replace("'audit.ifc','2026-01-01T00:00:00'", "$,''"))));
  assert.equal(comparePropertyEdit(emptyTs, Buffer.from(emptyTs.text.replace("'before'", `'${EDIT_VALUE}'`).replace("$,''", "$,'2027-01-01T00:00:00'")), chooseProperty(emptyTs), '2027-01-01T00:00:00').status, 'pass');
  assert.equal(comparePropertyEdit(emptyTs, Buffer.from(emptyTs.text.replace("'before'", `'${EDIT_VALUE}'`)), chooseProperty(emptyTs)).status, 'fail');
  const boolSource = indexStep(byteView(Buffer.from(before.toString().replace("IFCLABEL('before')", 'IfcBoolean( .T. )'))));
  const boolTarget = chooseProperty(boolSource);
  assert.deepEqual(boolTarget.edit, { valueType: 'Boolean', value: false, token: '.F.' });
  assert.equal(comparePropertyEdit(boolSource, Buffer.from(boolSource.text.replace('.T.', '.F.')), boolTarget).status, 'fail');
  assert.equal(comparePropertyEdit(boolSource, Buffer.from(boolSource.text.replace('.T.', '.F.').replace('2026-01-01', '2027-01-01')), boolTarget).status, 'pass');
  // Vertical tab is Part 21 whitespace trivia and must not shift token slots.
  const vtab = Buffer.from(before.toString().replace("IFCLABEL('before')", "IFCLABEL(\x0b'before')"));
  assert.equal(compareStep(before, vtab).status, 'pass');
  assert.equal(chooseProperty(indexStep(byteView(vtab)))?.propId, 3);
  // 32+ shared candidates across distinct set keys must not hide a later private property.
  const sharedLines = Array.from({ length: 34 }, (_, i) => `#${100 + i}=IFCPROPERTYSINGLEVALUE('S${i}',$,IFCLABEL('v'),$);\n#${200 + i}=IFCPROPERTYSET('0C${String(i).padStart(20, '0')}',$,'Pset_Shared_${i}',$,(#${100 + i}));\n#${400 + i}=IFCRELDEFINESBYPROPERTIES('0E${String(i).padStart(20, '0')}',$,$,$,(#1),#${200 + i});\n#${500 + i}=IFCRELDEFINESBYPROPERTIES('0F${String(i).padStart(20, '0')}',$,$,$,(#2),#${200 + i});`).join('\n');
  const laterPrivate = step(`#1=IFCWALL('0AAAAAAAAAAAAAAAAAAAAA',$);\n#2=IFCWALL('0BAAAAAAAAAAAAAAAAAAAA',$);\n${sharedLines}\n#300=IFCPROPERTYSINGLEVALUE('PrivateProp',$,IFCLABEL('mine'),$);\n#301=IFCPROPERTYSET('0GAAAAAAAAAAAAAAAAAAAA',$,'Pset_Private',$,(#300));\n#302=IFCRELDEFINESBYPROPERTIES('0HAAAAAAAAAAAAAAAAAAAA',$,$,$,(#1),#301);`);
  assert.equal(chooseProperty(indexStep(byteView(laterPrivate)))?.propId, 300);
  // Raw #N mentions inside strings/comments match patchSourceProperty's conservative privacy scan.
  const stringMention = indexStep(byteView(Buffer.from(before.toString().replace("'before'", "'see #3'"))));
  assert.equal(chooseProperty(stringMention), undefined);
  // Trivia comments after '=' must not hide property/set/relationship records, and malformed output tokens fail as output errors.
  const commented = indexStep(byteView(Buffer.from(before.toString()
    .replace('#2=IFCPROPERTYSET', '#2=/* set */IFCPROPERTYSET')
    .replace('#3=IFCPROPERTYSINGLEVALUE', '#3=/* keep */IFCPROPERTYSINGLEVALUE')
    .replace('#4=IFCRELDEFINESBYPROPERTIES', '#4=/* rel */IFCRELDEFINESBYPROPERTIES'))));
  assert.equal(chooseProperty(commented)?.propId, 3);
  assert.equal(comparePropertyEdit(source, Buffer.from(edited.replace(`'${EDIT_VALUE}'`, '@')), target, '2027-01-01T00:00:00').cause, 'edited STEP record is malformed');
  // Invalid calendar timestamps are not masked as equal headers, while retaining their raw span for property-edit locality.
  const badTs = indexStep(byteView(Buffer.from(before.toString().replace('2026-01-01T00:00:00', '2026-13-01T00:00:00'))));
  assert.equal(comparePropertyEdit(badTs, Buffer.from(edited), chooseProperty(badTs), '2027-01-01T00:00:00').status, 'pass');
  assert.equal(comparePropertyEdit(source, Buffer.from(edited.replace('2027-01-01T00:00:00', '2026-02-29T00:00:00')), target).status, 'fail');
});

test('semantic DATA equivalence reports header metadata and byte changes independently', () => {
  const input = step("#1=A('Para \\S\\' 5',\"0FF\");");
  const changed = Buffer.from(input.toString().replace("'audit.ifc'", "'different.ifc'").replace('"0FF"', '"0ff"'));
  assert.deepEqual(compareStep(input, changed), { status: 'pass', correspondence: 'stable IDs', bytesIdentical: false, headerEqual: false });
  assert.notEqual(compareStep(input, Buffer.from(changed.toString().replace(" 5'", " 6'"))).status, 'pass');
  const ts = (stamp) => Buffer.from(input.toString().replace('2026-01-01T00:00:00', stamp));
  assert.equal(compareStep(ts('2026-13-01T00:00:00'), ts('2026-14-01T00:00:00')).headerEqual, false);
  assert.equal(compareStep(ts('2026-02-29T00:00:00'), ts('2026-01-01T24:00:00')).headerEqual, false);
  assert.equal(compareStep(ts('2026-01-01T00:00:00+25:00'), ts('2026-01-01T00:00:00+02:60')).headerEqual, false);
  assert.equal(compareStep(ts('2024-02-29T23:59:59+02:00'), ts('2026-01-01T00:00:00Z')).headerEqual, true);
});

test('compareIfcx enforces layer order, null tombstones, schemas and ignores header id/timestamp', () => {
  assert.equal(typeof cmp.compareIfcx, 'function');
  const base = {
    header: { id: 'a', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'me', timestamp: '2026-01-01T00:00:00Z' },
    imports: [{ uri: 'https://example.org/core.ifcx' }],
    schemas: { 'x::a': { value: { dataType: 'String' } } },
    data: [
      { path: 'p1', attributes: { 'x::a': 'v1', 'x::n': -0 } },
      { path: 'p2', attributes: { 'x::a': 'other' } },
      { path: 'p1', attributes: { 'x::a': null } },
    ],
  };
  const reorderedPaths = {
    ...base,
    header: { ...base.header, id: 'b', timestamp: '2027-02-02T00:00:00Z' },
    data: [base.data[1], { path: 'p1', attributes: { 'x::a': 'v1', 'x::n': 0 } }, base.data[2]],
  };
  assert.equal(cmp.compareIfcx(base, reorderedPaths).status, 'pass');
  // Reversing two layers on the same path changes override/tombstone semantics
  const swappedLayers = { ...base, data: [base.data[2], base.data[1], base.data[0]] };
  assert.equal(cmp.compareIfcx(base, swappedLayers).status, 'fail');
  // Dropping a schema, extra top-level/node field, or changing author fails
  assert.equal(cmp.compareIfcx(base, { ...base, schemas: {} }).status, 'fail');
  assert.equal(cmp.compareIfcx({ ...base, extraTop: 1 }, base).status, 'fail');
  assert.equal(cmp.compareIfcx(base, { ...base, header: { ...base.header, author: 'other' } }).status, 'fail');
  assert.equal(cmp.compareIfcx('not json', base).status, 'fail');
  // Comma-containing child keys sort lexicographically by key (not tuple toString)
  const fakeCompose = (doc) => new Map(doc.data.map((n) => [n.path, { attributes: new Map(), children: new Map(Object.entries(n.children ?? {}).map(([k, v]) => [k, { path: v }])) }]));
  const c1 = { ...base, data: [{ path: 'r', children: { a: 'b,c', 'a,b': 'c' } }] };
  const c2 = { ...base, data: [{ path: 'r', children: { 'a,b': 'c', a: 'b,c' } }] };
  assert.equal(cmp.compareIfcx(c1, c2, { composeIfcx: fakeCompose }).status, 'pass');
});
