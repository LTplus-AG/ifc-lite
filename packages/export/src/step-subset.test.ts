/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseStep, resolveToId, forwardClosure, buildSubset, serializeSubset, selectSubsetSeeds } from './step-subset.js';
import { planSpatialRelations } from './step-subset-relations.js';
import { spatialAncestors } from './step-subset-spatial-ancestors.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// Committed viewer demo sample: a real exporter's STEP output.
const SAMPLE_IFC = join(__dirname, '../../../apps/viewer/public/samples/hello-wall.ifc');

// A tiny but representative model: project + units + geometric context + a
// storey, one wall placed under the storey (with a placement chain and a
// rectangle-extrusion body), a containment relation, and — critically — a Name
// literal carrying both `;` and `#` to exercise the string-aware tokenizer.
const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2024',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1= IFCPROJECT('PROJ00000000000000000X',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCLOCALPLACEMENT($,#21);
#41= IFCBUILDINGSTOREY('STOR00000000000000000X',$,'L01',$,$,#40,$,$,.ELEMENT.,0.);
#50= IFCLOCALPLACEMENT(#40,#21);
#60= IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,2.,0.2);
#61= IFCEXTRUDEDAREASOLID(#60,#21,#62,3.);
#62= IFCDIRECTION((0.,0.,1.));
#63= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#61));
#64= IFCPRODUCTDEFINITIONSHAPE($,$,(#63));
#70= IFCWALLSTANDARDCASE('WALL00000000000000000X',$,'Basic Wall:type;01 #north',$,$,#50,#64,'tag');
#80= IFCRELCONTAINEDINSPATIALSTRUCTURE('REL000000000000000000X',$,$,$,(#70),#41);
#90= IFCWALLSTANDARDCASE('WALO00000000000000000X',$,'Other',$,$,#40,#64,'tag2');
#91= IFCRELCONTAINEDINSPATIALSTRUCTURE('RELO00000000000000000X',$,$,$,(#70,#90),#41);
ENDSEC;
END-ISO-10303-21;
`;

describe('GlobalIds of a repeated record number (#14744)', () => {
  const guid = (n: number) => `1AAAAAAAAAAAAAAAAAAAA${n}`;
  const parse = (...records: string[]) => parseStep(`ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`);
  const wall = (id: number, g: number) => `#${id}=IFCWALL('${guid(g)}',$,'Wall',$,$,$,$,$,$);`;

  it('forgets the GlobalId of the replaced record', () => {
    const parsed = parse(wall(20, 1), wall(20, 2));
    expect(() => resolveToId(guid(1), parsed)).toThrow(/GlobalId not found/);
    expect(resolveToId(guid(2), parsed)).toBe(20);
    expect(() => selectSubsetSeeds(parsed, { products: [guid(1)] })).toThrow(/GlobalId not found/);
  });

  it('forgets it when the replacing record has none', () => {
    expect(parse(wall(20, 1), '#20=IFCCARTESIANPOINT((0.,0.,0.));').guidToId.size).toBe(0);
  });

  it('keeps a GlobalId that another record has taken over, or that the replacing record repeats', () => {
    expect(resolveToId(guid(1), parse(wall(20, 1), wall(21, 1), wall(20, 2)))).toBe(21);
    expect(resolveToId(guid(1), parse(wall(20, 1), wall(20, 1)))).toBe(20);
  });

  it('finds the record that still has a GlobalId the replaced one repeated', () => {
    const parsed = parse(wall(20, 1), wall(21, 1), wall(21, 2));
    expect([guid(1), guid(2)].map(g => resolveToId(g, parsed))).toEqual([20, 21]);
  });
});

describe('parseStep', () => {
  it('tokenizes instances despite ; and # inside a string literal', () => {
    const p = parseStep(MODEL);
    const wall = p.instances.get(70);
    expect(wall?.type).toBe('IFCWALLSTANDARDCASE');
    // The Name "Basic Wall:type;01 #north" must NOT split the instance.
    expect(wall?.full).toContain("'Basic Wall:type;01 #north'");
    // 18 data instances parsed; the `#north` inside the Name string must NOT be
    // mistaken for a 19th instance definition.
    expect(p.instances.size).toBe(18);
  });

  it('indexes GlobalIds of rooted entities', () => {
    const p = parseStep(MODEL);
    expect(p.guidToId.get('WALL00000000000000000X')).toBe(70);
    expect(p.guidToId.get('PROJ00000000000000000X')).toBe(1);
  });
});

describe('resolveToId', () => {
  const p = parseStep(MODEL);
  it('resolves #id, bare id, and GlobalId', () => {
    expect(resolveToId('#70', p)).toBe(70);
    expect(resolveToId('70', p)).toBe(70);
    expect(resolveToId('WALL00000000000000000X', p)).toBe(70);
  });
  it('throws on an unknown GlobalId', () => {
    expect(() => resolveToId('NOPE00000000000000000X', p)).toThrow(/not found/);
  });
  it('throws on a non-existent express id / #id (not silently selecting nothing)', () => {
    expect(() => resolveToId('999999', p)).toThrow(/expressId not found/);
    expect(() => resolveToId('#999999', p)).toThrow(/expressId not found/);
  });
});

/**
 * The invariant every `serializeSubset` output must hold: every `#id` named
 * anywhere in the DATA section is DEFINED in that same section. Kept as one
 * helper because many tests assert it and only their setup differs, and no
 * caller should be able to assert a weaker version of it by hand. Deliberately
 * no count here: a count goes stale on the next commit that adds a caller.
 */
function expectNoDanglingRefs(out: string): void {
  // Strip literals and comments independently of the production tokenizer.
  const uncommented = out.replace(/'(?:\\S\\[^\r\n]|\\\\|''|[^'])*'|\/\*[\s\S]*?\*\//g, '');
  const data = uncommented.slice(uncommented.indexOf('DATA')).split('ENDSEC;')[0];
  const defined = new Set(Array.from(data.matchAll(/^\s*#\s*(\d+)\s*=/gm), (match) => Number(match[1])));
  let checked = 0;
  for (const m of data.matchAll(/#\s*(\d+)/g)) {
    expect(defined.has(Number(m[1]))).toBe(true);
    checked++;
  }
  // A floor, because an output with NO instance lines carries no `#` at all: the
  // loop above then runs zero times and this helper reports success on an empty
  // file. Several of its callers assert nothing else about the text, so they
  // would carry no signal at all. One floor is enough: every `#n=` line sits after
  // `DATA;`, so it is counted here too and `defined` cannot be non-empty while
  // `checked` is zero.
  expect(checked).toBeGreaterThan(0);
}

// The oracle's own verdict, exercised. Without the floors above, this passes.
describe('expectNoDanglingRefs is not vacuous', () => {
  it('fails on a DATA section with no instance lines', () => {
    const empty = 'ISO-10303-21;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n';
    expect(() => expectNoDanglingRefs(empty)).toThrow();
  });

  it('detects a dangling reference after a PAGE directive with an apostrophe operand', () => {
    const text = [
      'DATA;',
      String.raw`#1=IFCMATERIAL('Para \S\' 5',$,$);`,
      '#2=IFCLOCALPLACEMENT($,#999);',
      "#3=IFCMATERIAL('M',$,$);",
      'ENDSEC;',
    ].join('\n');
    expect(() => expectNoDanglingRefs(text)).toThrow();
    expectNoDanglingRefs(text.replace('#999', '#3'));
  });
});

describe('forwardClosure', () => {
  it('pulls the whole reference subtree of a product', () => {
    const p = parseStep(MODEL);
    const keep = new Set<number>();
    forwardClosure([70], p, keep);
    // wall → placement chain (#50→#40→#21→#22), shape (#64→#63→#61→#60,#62), ctx (#20)
    for (const id of [70, 50, 40, 21, 22, 64, 63, 61, 60, 62, 20]) {
      expect(keep.has(id)).toBe(true);
    }
    // it must NOT drag in the unrelated wall #90
    expect(keep.has(90)).toBe(false);
  });

  // #4148: a Name/Description literal containing `#<digits>` that happens to
  // match a REAL id in the model must not be read as a reference. Regression
  // for `forwardClosure` reading `/#(\d+)/g` over raw record text: unlike
  // `MODEL`'s `#north` above (not digits, never matched even the naive scan),
  // this fixture names an actual other entity's id inside a string.
  const LOOKALIKE_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2024',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#70= IFCFURNISHINGELEMENT('CHAIR000000000000000X',$,'Chair pairs with #71',$,$,#50,$,'tag');
#50= IFCLOCALPLACEMENT($,$);
#71= IFCFURNISHINGELEMENT('CHAIR100000000000000X',$,'Other chair',$,$,#51,$,'tag2');
#51= IFCLOCALPLACEMENT($,$);
ENDSEC;
END-ISO-10303-21;
`;

  it('does not pull in an id that only appears inside a Name/Description string literal', () => {
    const p = parseStep(LOOKALIKE_MODEL);
    const keep = new Set<number>();
    forwardClosure([70], p, keep);
    expect(keep.has(70)).toBe(true);
    expect(keep.has(50)).toBe(true);
    // #71 is only mentioned inside #70's Name TEXT, never referenced as an
    // attribute — it and its own placement #51 must not be pulled in.
    expect(keep.has(71)).toBe(false);
    expect(keep.has(51)).toBe(false);
  });

});

describe('buildSubset + serializeSubset', () => {
  const p = parseStep(MODEL);
  const { keep, rewritten } = buildSubset(new Set([70]), p);

  it('includes the project + spatial context roots', () => {
    for (const id of [1, 20, 30, 31, 41]) expect(keep.has(id)).toBe(true);
  });

  it('keeps a containment relation whole when nothing was filtered, and rewrites one that names an unkept product', () => {
    // This used to assert that #91 was DROPPED. That was the defect pinned as
    // intended behaviour: #91's RelatedElements names #70 (kept) AND #90 (not
    // selected), and dropping the whole relation is what orphans every
    // extracted product on a real model. It is now kept with its SET rewritten
    // down to the kept members.
    expect(keep.has(80)).toBe(true);
    expect(rewritten.has(80)).toBe(false); // every member kept → byte-identical
    expect(keep.has(91)).toBe(true);
    expect(rewritten.get(91)).toContain('(#70)');
    expect(rewritten.get(91)).not.toContain('#90');
    // The unkept product itself is still not dragged in.
    expect(keep.has(90)).toBe(false);
  });

  it('serializes a valid, self-contained STEP file with zero dangling references', () => {
    const out = serializeSubset({ keep, rewritten }, p);
    expect(out).toContain('FILE_SCHEMA');
    expect(out.trimEnd().endsWith('END-ISO-10303-21;')).toBe(true);
    expectNoDanglingRefs(out);
  });
});

// The one case whose fixture this fix did NOT author. Every model above was
// written alongside the change, so the suite cannot catch a blind spot the
// fixtures share with it. `hello-wall.ifc` is a committed viewer sample and
// carries a real one-to-many containment,
// `#1223=IFCRELCONTAINEDINSPATIALSTRUCTURE(...,(#1262,#1222,#1407),#42)`, so
// selecting ONE of its three products is exactly the strict-subset shape the bug
// was about. On `main` the all-or-nothing rule drops #1223 here; this asserts the
// rewrite instead, which makes it a genuine before/after discriminator.
describe('buildSubset: a strict subset of a REAL committed model', () => {
  it('rewrites the sample containment down to the one selected product', async () => {
    const p = parseStep(await readFile(SAMPLE_IFC, 'latin1'));
    const { keep, rewritten } = buildSubset(new Set([1262]), p);

    expect(keep.has(1223)).toBe(true);
    expect(rewritten.get(1223)).toContain('(#1262)');
    for (const unkept of ['#1222', '#1407']) {
      expect(rewritten.get(1223)).not.toContain(unkept);
    }
    // RelatingStructure and GlobalId ride through untouched.
    expect(rewritten.get(1223)?.endsWith(',#42);')).toBe(true);
    expect(rewritten.get(1223)).toContain("'1wCUCVqEn6F9NR5qKQOzAp'");
    expectNoDanglingRefs(serializeSubset({ keep, rewritten }, p));
  });
});

// How a real exporter actually writes spatial structure, which the tiny MODEL
// above does not: ONE IfcRelContainedInSpatialStructure per storey naming EVERY
// product in it (issue: `extract-entities` dropped containment on every real
// model). Two storeys, four + two products, a shared IfcOwnerHistory (#5), the
// IfcRelAggregates project/site/building/storey chain, one
// IfcRelReferencedInSpatialStructure, and an element assembly whose whole is
// NOT selected.
const STOREY_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2024',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('PROJ000000000000000001',#5,'Proj',$,$,$,$,(#20),#30);
#5= IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#33= IFCLOCALPLACEMENT($,#21);
#34= IFCSITE('SITE000000000000000001',#5,'Site',$,$,#33,$,$,.ELEMENT.,$,$,$,$,$);
#35= IFCLOCALPLACEMENT(#33,#21);
#36= IFCBUILDING('BLDG000000000000000001',#5,'Bldg',$,$,#35,$,$,.ELEMENT.,$,$,$);
#40= IFCLOCALPLACEMENT(#35,#21);
#41= IFCBUILDINGSTOREY('STOR000000000000000001',#5,'L01',$,$,#40,$,$,.ELEMENT.,0.);
#44= IFCLOCALPLACEMENT(#35,#21);
#45= IFCBUILDINGSTOREY('STOR000000000000000002',#5,'L02',$,$,#44,$,$,.ELEMENT.,3.);
#50= IFCLOCALPLACEMENT(#40,#21);
#60= IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,2.,0.2);
#61= IFCEXTRUDEDAREASOLID(#60,#21,#62,3.);
#62= IFCDIRECTION((0.,0.,1.));
#63= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#61));
#64= IFCPRODUCTDEFINITIONSHAPE($,$,(#63));
#70= IFCFURNISHINGELEMENT('FURN000000000000000001',#5,'Chair 1',$,$,#50,#64,'c1');
#71= IFCFURNISHINGELEMENT('FURN000000000000000002',#5,'Chair 2',$,$,#50,#64,'c2');
#72= IFCFURNISHINGELEMENT('FURN000000000000000003',#5,'Chair 3',$,$,#50,#64,'c3');
#73= IFCFURNISHINGELEMENT('FURN000000000000000004',#5,'Chair 4',$,$,#50,#64,'c4');
#74= IFCFURNISHINGELEMENT('FURN000000000000000005',#5,'Chair 5',$,$,#50,#64,'c5');
#75= IFCFURNISHINGELEMENT('FURN000000000000000006',#5,'Chair 6',$,$,#50,#64,'c6');
#76= IFCELEMENTASSEMBLY('ASSY000000000000000001',#5,'Assembly',$,$,#50,$,'a1',$,.NOTDEFINED.);
#80= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000001',#5,'L01 contents',$,(#70,#71,#72,#73),#41);
#82= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000002',#5,'L02 contents',$,(#74,#75),#45);
#81= IFCRELREFERENCEDINSPATIALSTRUCTURE('RREF000000000000000001',#5,$,$,(#70,#71,#73),#34);
#93= IFCRELAGGREGATES('RAGG000000000000000004',#5,$,$,#76,(#70,#71));
#94= IFCRELAGGREGATES('RAGG000000000000000001',#5,$,$,#1,(#34));
#95= IFCRELAGGREGATES('RAGG000000000000000002',#5,$,$,#34,(#36));
#96= IFCRELAGGREGATES('RAGG000000000000000003',#5,$,$,#36,(#41,#45));
ENDSEC;
END-ISO-10303-21;
`;

describe('buildSubset: one containment relation per storey (the real exporter shape)', () => {
  const p = parseStep(STOREY_MODEL);
  // A STRICT subset of L01: two of its four products.
  const { keep, rewritten } = buildSubset(new Set([70, 72]), p);

  it('keeps the storey containment with only the selected products in RelatedElements', () => {
    expect(keep.has(80)).toBe(true);
    expect(rewritten.get(80)).toContain('(#70,#72)');
    for (const unkept of ['#71', '#73']) expect(rewritten.get(80)).not.toContain(unkept);
    // Everything OUTSIDE the rewritten set survives verbatim: the GlobalId, the
    // OwnerHistory, the Name, and RelatingStructure (the storey).
    expect(rewritten.get(80)).toBe("#80= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000001',#5,'L01 contents',$,(#70,#72),#41);");
    expect(keep.has(71)).toBe(false);
    expect(keep.has(73)).toBe(false);
  });

  it('drops a relation whose kept intersection is empty (the other storey)', () => {
    expect(keep.has(82)).toBe(false);
  });

  it('filters IfcRelReferencedInSpatialStructure the same way', () => {
    expect(keep.has(81)).toBe(true);
    expect(rewritten.get(81)).toContain('(#70)');
  });

  it('drops an aggregate whose RelatingObject is not kept, even though a part is', () => {
    // #93 aggregates the kept #70 under the UNSELECTED assembly #76: emitting it
    // would dangle on #76, and a part with no whole is meaningless anyway.
    expect(keep.has(93)).toBe(false);
    expect(keep.has(76)).toBe(false);
  });

  it('leaves the aggregates whose whole membership is kept byte-identical', () => {
    // #94 (Project->Site) and #95 (Site->Building) each name only ancestors of
    // the selected products, so both members are kept and nothing is filtered.
    for (const id of [94, 95]) {
      expect(keep.has(id)).toBe(true);
      expect(rewritten.has(id)).toBe(false);
    }
  });

  it('does not force-keep the unrelated storey L02, and rewrites #96 without it (#4124)', () => {
    // #96 (Building->Storeys) names BOTH storeys, but nothing selected sits
    // under L02 (#45), so backward closure from the selection never reaches
    // it and it is not force-kept the way a hardcoded root-type list would.
    // #96 survives (RelatingObject #36 is kept and the intersection is
    // non-empty) with its SET rewritten down to L01 alone.
    expect(keep.has(45)).toBe(false);
    expect(keep.has(96)).toBe(true);
    expect(rewritten.get(96)).toContain('(#41)');
    expect(rewritten.get(96)).not.toContain('#45');
  });

  it('serializes with zero dangling references, including the rewritten relations', () => {
    const out = serializeSubset({ keep, rewritten }, p);
    // The rewriting path included: #80 and #81 are emitted from `rewritten`,
    // not from their source lines.
    expectNoDanglingRefs(out);
    expect(out).toContain('#80=');
    // And the rewritten line is what actually landed in the file.
    expect(out).toContain('(#70,#72),#41);');
  });
});

// #96 above already exercises the IFCRELAGGREGATES rewrite path (#4124's
// backward closure keeps #36 as a spatial ancestor of L01 but not L02, so its
// SET loses a member). This block exercises the OTHER shape: a selection whose
// whole AND a strict subset of its parts are both explicitly selected — #93's
// whole #76 (an IfcElementAssembly, never a spatial ancestor of anything) is
// never kept by backward closure, so this is the only case that pins it.
describe('buildSubset: an IfcRelAggregates keeping its whole and a strict subset of its parts', () => {
  const p = parseStep(STOREY_MODEL);
  // The assembly #76 AND one of its two parts. #71 is left out.
  const { keep, rewritten } = buildSubset(new Set([76, 70]), p);

  it('rewrites RelatedObjects and leaves RelatingObject alone', () => {
    expect(keep.has(76)).toBe(true);
    expect(keep.has(71)).toBe(false);
    expect(keep.has(93)).toBe(true);
    // The slot that shrank is the SET, not the parent. Pairing the two the other
    // way round makes `relationLine` read `(#70,#71)` as the relating parent,
    // fail `slotRef`, fall back to keep-whole, and drop #93 on the unkept
    // #71, so `keep.has(93)` is what pins the orientation and the tail pins which
    // slot was written.
    expect(rewritten.get(93)?.endsWith(',#76,(#70));')).toBe(true);
    expect(rewritten.get(93)).not.toContain('#71');
    expect(rewritten.get(93)).toContain("'RAGG000000000000000004'");
  });

  it('serializes with zero dangling references', () => {
    const out = serializeSubset({ keep, rewritten }, p);
    expectNoDanglingRefs(out);
    expect(out).toContain(',#76,(#70));');
  });
});

// Same model, but the storey containment's Name carries a `#`: free text, and
// a real exporter does write names like this (`parseStep` tokenizes instead of
// regexing for exactly that reason). `#71` is a REAL id in this model that the
// selection does NOT keep, so reading the name as a reference drops the whole
// relation and orphans the storey again.
const STOREY_MODEL_HASH_IN_NAME = STOREY_MODEL.replace("'L01 contents'", "'L01 #71 contents'");

describe('buildSubset: a `#` inside a relation Name is TEXT, not a reference', () => {
  const p = parseStep(STOREY_MODEL_HASH_IN_NAME);
  const { keep, rewritten } = buildSubset(new Set([70, 72]), p);

  it('keeps the containment, name intact, instead of reading `#71` out of it', () => {
    expect(keep.has(71)).toBe(false);
    expect(keep.has(80)).toBe(true);
    expect(rewritten.get(80)).toContain("'L01 #71 contents'");
    expect(rewritten.get(80)).toContain('(#70,#72)');
  });

  // No serialization case here on purpose: `expectNoDanglingRefs` blanks every
  // string literal before scanning, and this fixture differs from STOREY_MODEL
  // only INSIDE one, on the same selection. The helper cannot tell the two
  // outputs apart, so such a test would re-run the block above's assertion. The
  // case above is the one that fails if `#71` is read out of the name.
});

// Same shape as the fixture above, but the `#` in the Name names an id the file
// never DEFINES, and the containment's SET names it too. That is invalid STEP,
// and it is the input that separates "kept" from "defined": `forwardClosure`
// used to add #999 to `keep` on the way to looking it up, after which the SET
// intersection (which tests `keep` alone) saw a full house and re-emitted
// `(#70,#999)` verbatim, naming an id no line defines (#4128).
const STOREY_MODEL_PHANTOM_MEMBER = STOREY_MODEL.replace("'Chair 1'", "'C1 see #999'").replace(
  '(#70,#71,#72,#73),#41)',
  '(#70,#999),#41)',
);

describe('buildSubset: an id that is REFERENCED but never DEFINED', () => {
  const p = parseStep(STOREY_MODEL_PHANTOM_MEMBER);

  it('forwardClosure keeps only ids the file defines', () => {
    const keep = new Set<number>();
    forwardClosure([70, 999], p, keep);
    expect(keep.has(70)).toBe(true);
    expect(keep.has(999)).toBe(false);
  });

  it('rewrites the phantom out of the SET instead of emitting it', () => {
    const { keep, rewritten } = buildSubset(new Set([70]), p);
    expect(keep.has(999)).toBe(false);
    expect(rewritten.get(80)).toContain('(#70)');
    expect(rewritten.get(80)).not.toContain('#999');
    // The Name still carries its literal `#999`; only the SET was filtered.
    expect(rewritten.get(80)).toContain("'L01 contents'");
    expectNoDanglingRefs(serializeSubset({ keep, rewritten }, p));
  });
});

// Same model, but the storey containment carries a DEDICATED IfcOwnerHistory
// (#6) that nothing else in the file references.
const STOREY_MODEL_REL_OWNED = STOREY_MODEL.replace(
  "#80= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000001',#5,",
  "#6= IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);\n" +
    "#80= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000001',#6,",
);

describe('buildSubset: a relation reference outside the rewritten SET', () => {
  const p = parseStep(STOREY_MODEL_REL_OWNED);
  const { keep, rewritten } = buildSubset(new Set([70, 72]), p);

  it('keeps the private OwnerHistory instead of dropping the containment', () => {
    // This used to assert that #80 was DROPPED, on the reasoning that a
    // dangling `#6` is worse than a missing relation. Both are avoidable: #6 is
    // reachable from nothing else the subset keeps, so the plan reports it as
    // the one thing blocking #80, `buildSubset` closes over it and replans, and
    // the storey keeps its contents (#4126).
    expect(keep.has(6)).toBe(true);
    expect(keep.has(80)).toBe(true);
    expect(rewritten.get(80)).toContain('(#70,#72)');
  });

  it('serializes with zero dangling references', () => {
    const out = serializeSubset({ keep, rewritten }, p);
    expectNoDanglingRefs(out);
    expect(out).toContain('#6=');
    expect(out).toContain('#80=');
  });
});

// The same shape, but the private OwnerHistory owns a SUBTREE. Closing over the
// blocking id alone would keep #6 and dangle on the four records it names.
const STOREY_MODEL_REL_OWNED_SUBTREE = STOREY_MODEL.replace(
  "#80= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000001',#5,",
  "#6= IFCOWNERHISTORY(#7,#8,$,.ADDED.,$,$,$,0);\n" +
    '#7= IFCPERSONANDORGANIZATION(#9,#10,$);\n' +
    "#9= IFCPERSON($,'p',$,$,$,$,$,$);\n" +
    "#10= IFCORGANIZATION($,'o',$,$,$);\n" +
    "#8= IFCAPPLICATION(#10,'1','app','app');\n" +
    "#80= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000001',#6,",
);

describe('buildSubset: a private OwnerHistory that owns a subtree', () => {
  const p = parseStep(STOREY_MODEL_REL_OWNED_SUBTREE);
  const { keep, rewritten } = buildSubset(new Set([70, 72]), p);

  it('keeps the whole OwnerHistory subtree, not just the blocking id', () => {
    expect(keep.has(80)).toBe(true);
    for (const id of [6, 7, 8, 9, 10]) expect(keep.has(id)).toBe(true);
  });

  it('serializes with zero dangling references', () => {
    const out = serializeSubset({ keep, rewritten }, p);
    expectNoDanglingRefs(out);
    expect(out).toContain('#80=');
  });
});

// The OTHER storey's containment carries the private OwnerHistory, and the
// selection touches neither of its products. #82's relating parent #45 is not
// kept either (nothing selected sits under L02, so backward closure never
// reaches it), so #82 is dropped on the relating-parent check before the
// OwnerHistory loop — and either way it never reports #7 as blocking.
const STOREY_MODEL_UNRELATED_REL_OWNED = STOREY_MODEL.replace(
  "#82= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000002',#5,",
  "#7= IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);\n" +
    "#82= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000002',#7,",
);

describe('buildSubset: a dropped relation does not drag its OwnerHistory in', () => {
  const p = parseStep(STOREY_MODEL_UNRELATED_REL_OWNED);
  const { keep } = buildSubset(new Set([45, 70, 72]), p);

  it('reports nothing for a relation the kept intersection already dropped', () => {
    // The intersection is tested BEFORE the OwnerHistory loop for this reason.
    // Reversed, #7 is reported as blocking, force-kept, and emitted into the
    // file as an IfcOwnerHistory nothing references.
    expect(keep.has(82)).toBe(false);
    expect(keep.has(7)).toBe(false);
  });
});

// The PHANTOM variant, and the reason the two fixes are one change: #80 names an
// OwnerHistory #6 that no line DEFINES. The replan asks `forwardClosure` for #6,
// and if the closure could add an undefined id to `keep` (the #4128 defect), the
// second plan would find every reference "kept" and emit #80 with a dangling
// `#6`, a worse output than the drop this replaces. Keeping the subset to
// DEFINED ids is what makes #6 stay unkept and #80 stay dropped.
const STOREY_MODEL_REL_PHANTOM_OWNER = STOREY_MODEL.replace(
  "#80= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000001',#5,",
  "#80= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000001',#6,",
);

describe('buildSubset: a relation whose OwnerHistory is never defined', () => {
  const p = parseStep(STOREY_MODEL_REL_PHANTOM_OWNER);
  const { keep, rewritten } = buildSubset(new Set([70, 72]), p);

  it('drops the relation rather than emitting a reference to nothing', () => {
    expect(keep.has(6)).toBe(false);
    expect(keep.has(80)).toBe(false);
  });

  it('serializes with zero dangling references', () => {
    const out = serializeSubset({ keep, rewritten }, p);
    expectNoDanglingRefs(out);
    expect(out).not.toContain('#80=');
  });
});

// STOREY_MODEL plus a room (#47, an IfcSpace) aggregated under L01 (#41) and
// one product (#77) contained in the room rather than directly under the
// storey. `IfcSpace` was never in `buildSubset`'s hardcoded root-type list, so
// its `RelatingStructure` was never a kept reference and #83 (the room's
// containment) was always dropped whole, even on a strict selection under a
// real spatial container (#4124).
const STOREY_MODEL_WITH_SPACE = STOREY_MODEL.replace(
  'ENDSEC;\nEND-ISO-10303-21;\n',
  "#46= IFCLOCALPLACEMENT(#40,#21);\n" +
    "#47= IFCSPACE('SPAC000000000000000001',#5,'Room 101',$,$,#46,$,$,.ELEMENT.,$);\n" +
    "#48= IFCRELAGGREGATES('RAGG000000000000000005',#5,$,$,#41,(#47));\n" +
    "#77= IFCFURNISHINGELEMENT('FURN000000000000000007',#5,'Chair 7',$,$,#46,#64,'c7');\n" +
    "#83= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000003',#5,'Room contents',$,(#77),#47);\n" +
    'ENDSEC;\nEND-ISO-10303-21;\n',
);

describe('buildSubset: containment under an IfcSpace, not a storey (#4124)', () => {
  const p = parseStep(STOREY_MODEL_WITH_SPACE);
  const { keep, rewritten } = buildSubset(new Set([77]), p);

  it('keeps the space as a spatial ancestor and its containment relation', () => {
    expect(keep.has(47)).toBe(true); // IfcSpace
    expect(keep.has(83)).toBe(true); // containment into the space
    expect(rewritten.has(83)).toBe(false); // sole member kept → byte-identical
  });

  it('climbs the space up through its storey/building/site to the project', () => {
    for (const id of [41, 36, 34, 1]) expect(keep.has(id)).toBe(true);
  });

  it('does not force-keep the other storey (L02) nothing selected sits under', () => {
    expect(keep.has(45)).toBe(false);
  });

  it('serializes with zero dangling references', () => {
    expectNoDanglingRefs(serializeSubset({ keep, rewritten }, p));
  });
});

// A product whose ONLY path into the spatial tree is IfcRelReferencedInSpatialStructure:
// storey L03 (#43) is aggregated under the building but carries no
// IfcRelContainedInSpatialStructure at all, and #78 is named by nothing else in
// the model. Unlike #81 above (also a REFERENCED relation, but #70's RelatingStructure
// #34 is independently reached through #80's storey #41 -> #96 -> #36 -> #95 -> #34),
// this fixture makes the REFERENCED-climbing branch of `structureParents` the ONLY
// way #43 (and everything above it) gets kept — skipping that branch entirely still
// leaves every other test in this file green.
const STOREY_MODEL_REFERENCED_ONLY = STOREY_MODEL.replace(
  'ENDSEC;\nEND-ISO-10303-21;\n',
  "#42= IFCLOCALPLACEMENT(#35,#21);\n" +
    "#43= IFCBUILDINGSTOREY('STOR000000000000000003',#5,'L03',$,$,#42,$,$,.ELEMENT.,6.);\n" +
    "#97= IFCRELAGGREGATES('RAGG000000000000000006',#5,$,$,#36,(#43));\n" +
    "#78= IFCFURNISHINGELEMENT('FURN000000000000000008',#5,'Chair 8',$,$,#42,#64,'c8');\n" +
    "#84= IFCRELREFERENCEDINSPATIALSTRUCTURE('RREF000000000000000002',#5,$,$,(#78),#43);\n" +
    'ENDSEC;\nEND-ISO-10303-21;\n',
);

describe('buildSubset: a product reachable ONLY via IfcRelReferencedInSpatialStructure (#4124)', () => {
  const p = parseStep(STOREY_MODEL_REFERENCED_ONLY);
  const { keep, rewritten } = buildSubset(new Set([78]), p);

  it('keeps the storey reached only through the REFERENCED relation, and the relation itself', () => {
    expect(keep.has(43)).toBe(true); // IfcBuildingStorey L03
    expect(keep.has(84)).toBe(true); // the IfcRelReferencedInSpatialStructure
    expect(rewritten.has(84)).toBe(false); // sole member kept -> byte-identical
  });

  it('climbs from the storey through the building/site to the project', () => {
    for (const id of [97, 36, 34, 1]) expect(keep.has(id)).toBe(true);
  });

  it('does not force-keep the unrelated storeys L01/L02', () => {
    expect(keep.has(41)).toBe(false);
    expect(keep.has(45)).toBe(false);
  });

  it('serializes with zero dangling references', () => {
    expectNoDanglingRefs(serializeSubset({ keep, rewritten }, p));
  });
});

// #80 is blocked on TWO ids: a real private IfcOwnerHistory #6 (owning a
// four-record subtree) and a phantom #999 in its Description slot. #81 is
// blocked on a clean private IfcOwnerHistory #7 and nothing else. The replan
// can only rescue #81, so #6's subtree must stay out: force-keeping it emits
// five records nothing in the file references (#4150).
const STOREY_MODEL_MIXED_BLOCKERS = STOREY_MODEL.replace(
  "#80= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000001',#5,'L01 contents',$,",
  "#6= IFCOWNERHISTORY(#16,#17,$,.ADDED.,$,$,$,0);\n" +
    '#16= IFCPERSONANDORGANIZATION(#18,#19,$);\n' +
    "#18= IFCPERSON($,'p',$,$,$,$,$,$);\n" +
    "#19= IFCORGANIZATION($,'o',$,$,$);\n" +
    "#17= IFCAPPLICATION(#19,'1','app','app');\n" +
    "#80= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000001',#6,'L01 contents',#999,",
).replace(
  "#81= IFCRELREFERENCEDINSPATIALSTRUCTURE('RREF000000000000000001',#5,",
  "#7= IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);\n" +
    "#81= IFCRELREFERENCEDINSPATIALSTRUCTURE('RREF000000000000000001',#7,",
);

describe('buildSubset: a relation blocked on a private OwnerHistory AND a phantom (#4150)', () => {
  const p = parseStep(STOREY_MODEL_MIXED_BLOCKERS);
  const { keep, rewritten } = buildSubset(new Set([70, 72]), p);

  it('leaves the OwnerHistory subtree out when the replan still drops the relation', () => {
    // The phantom #999 blocks #80 in round two exactly as it did in round one,
    // so keeping #6 buys nothing and costs five orphaned records.
    expect(keep.has(80)).toBe(false);
    for (const id of [6, 16, 17, 18, 19]) expect(keep.has(id)).toBe(false);
  });

  it('still rescues a relation whose blockers are ALL a defined OwnerHistory (#4126)', () => {
    // The blockers are grouped per relation for this: #80's unresolvable group
    // must not suppress #81's resolvable one.
    expect(keep.has(81)).toBe(true);
    expect(keep.has(7)).toBe(true);
    expect(rewritten.get(81)).toContain('(#70)');
  });

  it('serializes with zero dangling references', () => {
    const out = serializeSubset({ keep, rewritten }, p);
    expectNoDanglingRefs(out);
    expect(out).not.toContain('#6=');
    expect(out).toContain('#81=');
  });
});

// #80's Description slot holds a bare `#74`, an L02 chair that no selector
// picked. Unlike the `'Chair pairs with #71'` case above it is a bare argument,
// not text, so it IS a reference and the plan reports it as blocking #80. But it
// is a PRODUCT, and closing over it drags a second storey's contents into a
// first-storey selection (#4150).
const STOREY_MODEL_PRODUCT_BLOCKER = STOREY_MODEL.replace(
  "#80= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000001',#5,'L01 contents',$,",
  "#80= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000001',#5,'L01 contents',#74,",
);

describe('buildSubset: a blocker that is a product, not an OwnerHistory (#4150)', () => {
  const p = parseStep(STOREY_MODEL_PRODUCT_BLOCKER);
  const { keep, rewritten } = buildSubset(new Set([70, 72]), p);

  it('does not extract the unselected product the blocker names', () => {
    expect(keep.has(74)).toBe(false);
  });

  it('does not resurrect the other storey containment on the second round', () => {
    // #82's member intersection with the selection is empty, so round one drops
    // it. Keeping #74 makes it non-empty, and #82 comes back rewritten to
    // `(#74)`: one selected pair of chairs, two extra records in the output.
    expect(keep.has(82)).toBe(false);
    expect(rewritten.has(82)).toBe(false);
  });

  it('drops the relation the unresolvable blocker belongs to', () => {
    expect(keep.has(80)).toBe(false);
  });

  it('serializes with zero dangling references', () => {
    const out = serializeSubset({ keep, rewritten }, p);
    expectNoDanglingRefs(out);
    expect(out).not.toContain('#74=');
  });
});

describe('planSpatialRelations: a record it cannot scan, or cannot read as six attributes', () => {
  const record = (body: string) => ({
    id: 80,
    type: 'IFCRELCONTAINEDINSPATIALSTRUCTURE',
    body,
    full: `#80= IFCRELCONTAINEDINSPATIALSTRUCTURE(${body});`,
  });

  /** What actually lands in the file for this one record, given a kept set. */
  const emit = (inst: ReturnType<typeof record>, keep: Set<number>): string => {
    const plan = planSpatialRelations([inst], keep);
    return serializeSubset(
      { keep: new Set(plan.add), rewritten: plan.rewritten },
      { header: 'DATA;\n', instances: new Map([[inst.id, inst]]), guidToId: new Map() },
    );
  };

  it.each(['()', '( /* empty */ )'])('drops empty spatial lists %s with a retained parent (#14410)', (list) => {
    for (const type of ['IFCRELAGGREGATES', 'IFCRELNESTS', 'IFCRELCONTAINEDINSPATIALSTRUCTURE']) {
      const slots = type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE' ? list + ',#1' : '#1,' + list;
      const body = "'gid',$,$,$," + slots;
      const inst = { id: 80, type, body, full: '#80=' + type + '(' + body + ');' };
      expect(planSpatialRelations([inst], new Set([1])).add).toEqual([]);
    }
  });

  // The SET has to sit at `relatedIdx` (4) for this to reach the COUNT check at
  // all. With the SET anywhere else the shape check at `relationLine` rejects the
  // record first and the count check is never consulted, so the test passes with
  // it deleted. Mutation-checked: removing `args.length !== STRUCTURE_RELATION_ATTRS`
  // fails the first assertion below and nothing else.
  it('falls back to keep-whole on a truncated attribute list, on the COUNT check', () => {
    // Five arguments, not six, DELIBERATELY arranged to put the SET at index 4.
    // This is not what dropping any one real attribute produces, and that matters:
    // `IfcRelContainedInSpatialStructure` is
    // `GlobalId, OwnerHistory, Name, Description, RelatedElements, RelatingStructure`,
    // so losing Description leaves the SET at index 3 and `#41` at index 4, which
    // the SHAPE check rejects before the count check is ever consulted. Measured:
    // with that realistic body the count check can be deleted and the whole file
    // still passes. So do NOT "correct" this body to look like a real truncation.
    // It has to reach the count check, and reaching it means the SET sits at
    // `relatedIdx` and index 5 does not exist, so without the count check
    // `args[5]` is undefined, no relating parent is found, and the record is
    // DROPPED rather than emitted verbatim.
    const truncated = record("'RCON000000000000000001',#5,$,#41,(#70)");
    expect(emit(truncated, new Set([5, 70, 41]))).toContain(truncated.full);
    expect(emit(truncated, new Set([5, 41]))).not.toContain('#80=');
  });

  // A plain `#70` in the related slot is caught by the MEMBER check further down
  // (stripping its first and last character leaves `7`, which `slotRef`
  // rejects), so it does not pin the shape check at all. A quoted STRING does:
  // strip its first and last character and `#70,#71` looks exactly like a
  // two-member SET. Mutation-checked: removing the `startsWith('(') /
  // endsWith(')')` guard fails this and nothing else.
  it('falls back to keep-whole when the related slot is a STRING, on the SHAPE check', () => {
    // Six arguments, so the count check passes. Without the shape check the
    // quotes are stripped like parens, both members parse, `#71` is unkept, and a
    // shortened `(#70)` is spliced over what was a Name-shaped literal.
    const misshaped = record("'RCON000000000000000001',#5,$,$,'#70,#71',#41");
    expect(emit(misshaped, new Set([5, 41, 70, 71]))).toContain(misshaped.full);
    expect(emit(misshaped, new Set([5, 41, 70]))).not.toContain('#80=');
  });

  // Three ways a scan is not the record's attribute list. Each still yields
  // SIX parts under a LENIENT splitter, so the attribute-count check above does
  // not catch them: the split has to reject them itself, or the rewrite reads
  // RelatingStructure and writes RelatedElements at boundaries that are
  // wherever the scanner happened to stop (LTplus-AG/ifc-lite#2470).
  const MIS_SCANS: Array<[string, string]> = [
    ['a stray closing paren', "'RCON000000000000000001',#5,$,$,(#70),#41)"],
    ['an unbalanced list', "'RCON000000000000000001',#5,$,$,(#70,#71),(#41"],
    ['an unterminated string', "'RCON000000000000000001',#5,$,$,(#70,#71),'#41"],
  ];

  for (const [label, body] of MIS_SCANS) {
    it(`emits a record with ${label} verbatim, never spliced`, () => {
      const inst = record(body);
      const out = emit(inst, new Set([5, 41, 70, 71]));
      // `toContain(inst.full)` is the whole assertion, and it discriminates on all
      // three: under a lenient splitter the unterminated-string body drops the
      // record and this fails. A `not.toContain('(#70),#41);')` used to sit here
      // and was removed as vacuous, because two of these three bodies have every
      // member in the kept set, so `relationLine` returns `inst.full` whatever the
      // splitter does and that substring is unreachable by construction.
      expect(out).toContain(inst.full);
    });

    it(`drops a record with ${label} when one of its references is unkept`, () => {
      // The fallback is keep-WHOLE-or-drop-whole, not blanket keeping: #70 is
      // not kept here, so emitting the record would dangle.
      expect(emit(record(body), new Set([5, 41]))).not.toContain('#80=');
    });
  }
});

// Two `IfcBuildingStorey`s aggregating EACH OTHER (A aggregates B, B aggregates
// A — malformed/hostile STEP, `IfcRelAggregates` has no acyclicity guarantee in
// the schema itself), with a product contained in B. `structureParents` builds a
// child→parent edge for BOTH directions here, because both #200 and #201 are
// spatial-structure types, so the parent graph itself is cyclic before
// `spatialAncestors` ever walks it. Pins the
// `if (visited.has(parentId)) continue;` guard in `step-subset-spatial-ancestors.ts`:
// without it, `stack.push(parentId)` re-enqueues #200/#201 forever and the walk
// never returns. The 55-test suite passes with that guard deleted (nothing else
// in it makes an aggregation graph cyclic), so this is the only pin.
const CYCLE_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2024',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#5= IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);
#200= IFCBUILDINGSTOREY('STOR000000000000000010',#5,'A',$,$,$,$,$,.ELEMENT.,0.);
#201= IFCBUILDINGSTOREY('STOR000000000000000011',#5,'B',$,$,$,$,$,.ELEMENT.,3.);
#202= IFCFURNISHINGELEMENT('FURN000000000000000010',#5,'Chair',$,$,$,$,'c');
#210= IFCRELCONTAINEDINSPATIALSTRUCTURE('RCON000000000000000010',#5,$,$,(#202),#201);
#211= IFCRELAGGREGATES('RAGG000000000000000010',#5,$,$,#200,(#201));
#212= IFCRELAGGREGATES('RAGG000000000000000011',#5,$,$,#201,(#200));
ENDSEC;
END-ISO-10303-21;
`;

describe('spatialAncestors: a cyclic IfcRelAggregates graph terminates', () => {
  it(
    'climbs #202 -> storey B -> storey A and stops, instead of looping forever on the A<->B cycle',
    () => {
      const p = parseStep(CYCLE_MODEL);
      const ancestors = spatialAncestors([202], p.instances);
      // Correct keep-set: exactly the two storeys, each visited once. An
      // unguarded walk never reaches `return` at all (this assertion is
      // unreachable in that case); the test's own completion inside the
      // timeout below is what proves the closure terminated.
      expect(new Set(ancestors)).toEqual(new Set([200, 201]));
      expect(ancestors.length).toBe(2);
    },
    // A regression here is an infinite synchronous loop. `spatialAncestors`
    // never awaits, so a fully synchronous `while` loop starves the event
    // loop and Vitest's own timer-based timeout cannot fire to interrupt it
    // — this 5000ms is a documented expectation, not a guaranteed abort; an
    // external process or CI-level timeout is what actually bounds the hang.
    5000,
  );
});

// The empty-intersection guard in `step-subset-relations.ts`'s `relationLine`
// (`if (kept.length === 0) return null;`) is reached only when the RELATING
// object is kept but EVERY member of the related SET is dropped. The existing
// "drops a relation whose kept intersection is empty" test above (#82, the L02
// storey) never reaches it: #82's relating parent #45 is itself unkept, so the
// EARLIER `!keep.has(Number(relating[1]))` check returns null first. This one
// selects only #72 (Chair 3): backward closure keeps #72's containment chain
// (#41 -> #36 -> #34 -> #1), which keeps #34 — the RelatingStructure of
// IfcRelReferencedInSpatialStructure #81 — WITHOUT keeping any of #81's
// RelatedElements (#70, #71, #73, none selected). So #81's relating parent is
// kept and its member intersection is empty: exactly the guarded branch.
describe('buildSubset: RelatingStructure kept, every SET member dropped (#4124 review)', () => {
  const p = parseStep(STOREY_MODEL);
  const { keep, rewritten } = buildSubset(new Set([72]), p);

  it('keeps the relating structure #34 via backward closure', () => {
    expect(keep.has(34)).toBe(true);
  });

  it('drops #81 rather than emit a schema-invalid empty RelatedElements SET', () => {
    expect(keep.has(81)).toBe(false);
    expect(rewritten.has(81)).toBe(false);
  });

  it('serializes with zero dangling references and no #81 line', () => {
    const out = serializeSubset({ keep, rewritten }, p);
    expectNoDanglingRefs(out);
    expect(out).not.toContain('#81=');
  });
});

// A wall with a window opening: IfcRelVoidsElement (rel → wall) points BACKWARD
// to the wall, and IfcRelFillsElement (rel → opening) to the filler window. The
// opening carries its own faceted-brep cutter body. Forward closure from the
// wall alone never reaches any of these.
const VOID_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2024',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1= IFCPROJECT('PROJ00000000000000000X',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCLOCALPLACEMENT($,#21);
#41= IFCBUILDINGSTOREY('STOR00000000000000000X',$,'L01',$,$,#40,$,$,.ELEMENT.,0.);
#50= IFCLOCALPLACEMENT(#40,#21);
#60= IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,2.,0.2);
#61= IFCEXTRUDEDAREASOLID(#60,#21,#62,3.);
#62= IFCDIRECTION((0.,0.,1.));
#63= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#61));
#64= IFCPRODUCTDEFINITIONSHAPE($,$,(#63));
#70= IFCWALLSTANDARDCASE('WALL00000000000000000X',$,'Wall',$,$,#50,#64,'tag');
#100= IFCEXTRUDEDAREASOLID(#60,#21,#62,3.);
#101= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#100));
#102= IFCPRODUCTDEFINITIONSHAPE($,$,(#101));
#103= IFCOPENINGELEMENT('OPEN00000000000000000X',$,'Opening',$,$,#50,#102,'op');
#104= IFCRELVOIDSELEMENT('VOID00000000000000000X',$,$,$,#70,#103);
#110= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#100));
#111= IFCPRODUCTDEFINITIONSHAPE($,$,(#110));
#112= IFCWINDOW('WIN000000000000000000X',$,'Window',$,$,#50,#111,'w',1.,1.);
#113= IFCRELFILLSELEMENT('FILL00000000000000000X',$,$,$,#103,#112);
ENDSEC;
END-ISO-10303-21;
`;

describe('buildSubset — voids and fills', () => {
  const p = parseStep(VOID_MODEL);
  const { keep, rewritten } = buildSubset(new Set([70]), p);

  it('pulls the backward IfcRelVoidsElement + its opening into a wall-only selection', () => {
    // The wall's forward closure never reaches these (the relation references
    // the wall, not vice-versa); without void inclusion the wall extracts as an
    // uncut box, hiding any void-cut defect.
    expect(keep.has(104)).toBe(true); // IfcRelVoidsElement
    expect(keep.has(103)).toBe(true); // IfcOpeningElement
    expect(keep.has(102)).toBe(true); // opening's shape (its cutter body)
    expect(keep.has(100)).toBe(true); // opening's extrusion
  });

  it('pulls the IfcRelFillsElement + its filler window once the opening is kept', () => {
    expect(keep.has(113)).toBe(true); // IfcRelFillsElement
    expect(keep.has(112)).toBe(true); // IfcWindow
    expect(keep.has(110)).toBe(true); // window shape
  });

  it('serializes with zero dangling references', () => {
    const out = serializeSubset({ keep, rewritten }, p);
    expectNoDanglingRefs(out);
  });
});

// Variant where each relation carries a DEDICATED IfcOwnerHistory (#11/#12)
// referenced by nothing else in the file. Closing over only the opening/filler
// (instead of the relation itself) used to leave these dangling in the subset.
const REL_OWNED_MODEL = VOID_MODEL.replace(
  "#104= IFCRELVOIDSELEMENT('VOID00000000000000000X',$,$,$,#70,#103);",
  "#11= IFCOWNERHISTORY(#13,#14,$,.NOCHANGE.,$,$,$,0);\n" +
    "#13= IFCPERSONANDORGANIZATION(#15,#16,$);\n" +
    "#15= IFCPERSON($,'p',$,$,$,$,$,$);\n" +
    "#16= IFCORGANIZATION($,'o',$,$,$);\n" +
    "#14= IFCAPPLICATION(#16,'1','app','app');\n" +
    "#104= IFCRELVOIDSELEMENT('VOID00000000000000000X',#11,$,$,#70,#103);",
).replace(
  "#113= IFCRELFILLSELEMENT('FILL00000000000000000X',$,$,$,#103,#112);",
  "#12= IFCOWNERHISTORY($,$,$,$,$,$,$,0);\n" +
    "#113= IFCRELFILLSELEMENT('FILL00000000000000000X',#12,$,$,#103,#112);",
);

describe('buildSubset — void/fill relations close over their own refs', () => {
  const p = parseStep(REL_OWNED_MODEL);
  const { keep, rewritten } = buildSubset(new Set([70]), p);

  it('keeps a rel-only OwnerHistory (and its subtree) for both relation kinds', () => {
    for (const id of [11, 13, 14, 15, 16, 12]) expect(keep.has(id)).toBe(true);
  });

  it('serializes with zero dangling references', () => {
    const out = serializeSubset({ keep, rewritten }, p);
    expectNoDanglingRefs(out);
  });
});

describe('buildSubset — attachment relations across storey splits and single-product subsets', () => {
  const MULTI_STOREY_ATTACHMENTS = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026-12-20T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,(#4),#5);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#5=IFCUNITASSIGNMENT((#2));
#3=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#3,$,$);
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);
#10=IFCLOCALPLACEMENT($,#6);
#11=IFCSITE('0000000000000000000011',$,'Site',$,$,#10,$,$,.ELEMENT.,$,$,$,$,$);
#12=IFCBUILDING('0000000000000000000012',$,'Bldg',$,$,#10,$,$,.ELEMENT.,$,$,$);
#13=IFCBUILDINGSTOREY('0000000000000000000013',$,'Ground Floor',$,$,#10,$,$,.ELEMENT.,0.);
#14=IFCBUILDINGSTOREY('0000000000000000000014',$,'Level 1',$,$,#10,$,$,.ELEMENT.,3.5);
#15=IFCBUILDINGSTOREY('0000000000000000000015',$,'Roof',$,$,#10,$,$,.ELEMENT.,7.0);
#20=IFCRELAGGREGATES('0000000000000000000020',$,$,$,#1,(#11));
#21=IFCRELAGGREGATES('0000000000000000000021',$,$,$,#11,(#12));
#22=IFCRELAGGREGATES('0000000000000000000022',$,$,$,#12,(#13,#14,#15));
#70=IFCMATERIAL('SharedConcrete',$,'Concrete');
#71=IFCMATERIAL('TypeBrick',$,'Masonry');
#72=IFCMATERIALLAYER(#71,0.2,$,$,$,$,$);
#73=IFCMATERIALLAYERSET((#72),'WallLayers',$);
#74=IFCWALLTYPE('0000000000000000000074',$,'WallTypeA',$,$,(#76),$,$,$,.SOLIDWALL.);
#76=IFCPROPERTYSET('0000000000000000000076',$,'Pset_WallTypeCommon',$,(#77));
#77=IFCPROPERTYSINGLEVALUE('AcousticRating',$,IFCLABEL('50dB'),$);
#78=IFCRELASSOCIATESMATERIAL('0000000000000000000078',$,$,$,(#74),#73);
#79=IFCRELDEFINESBYTYPE('0000000000000000000079',$,$,$,(#101,#111),#74);
#101=IFCWALL('0000000000000000000101',$,'Wall_G1',$,$,#10,$,$,.SOLIDWALL.);
#102=IFCOPENINGELEMENT('0000000000000000000102',$,'Op_G1',$,$,#10,$,$,.OPENING.);
#103=IFCDOOR('0000000000000000000103',$,'Door_G1',$,$,#10,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_LEFT.,$);
#104=IFCWALL('0000000000000000000104',$,'Wall_G2',$,$,#10,$,$,.SOLIDWALL.);
#105=IFCRELVOIDSELEMENT('0000000000000000000105',$,$,$,#101,#102);
#106=IFCRELFILLSELEMENT('0000000000000000000106',$,$,$,#102,#103);
#107=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('2HR'),$);
#108=IFCPROPERTYSET('0000000000000000000108',$,'Pset_WallCommon',$,(#107));
#109=IFCRELDEFINESBYPROPERTIES('0000000000000000000109',$,$,$,(#101,#104),#108);
#201=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000201',$,$,$,(#101,#103,#104),#13);
#111=IFCWALL('0000000000000000000111',$,'Wall_L1',$,$,#10,$,$,.SOLIDWALL.);
#112=IFCSLAB('0000000000000000000112',$,'Slab_L1',$,$,#10,$,$,.FLOOR.);
#113=IFCSPACE('0000000000000000000113',$,'Room_101',$,$,#10,$,$,.ELEMENT.,.INTERNAL.,$);
#202=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000202',$,$,$,(#111,#112),#14);
#203=IFCRELAGGREGATES('0000000000000000000203',$,$,$,#14,(#113));
#121=IFCROOF('0000000000000000000121',$,'Roof_Main',$,$,#10,$,$,.FLAT_ROOF.);
#204=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000204',$,$,$,(#121),#15);
#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,$,(#101,#111),#70);
ENDSEC;
END-ISO-10303-21;
`;

  it('preserves shared materials, property sets, and chained type attachments per split storey without leaking sibling products', () => {
    const p = parseStep(MULTI_STOREY_ATTACHMENTS);
    const gf = buildSubset(selectSubsetSeeds(p, { storeys: ['Ground Floor'], requireEachMatch: true, schemaVersion: 'IFC4' }), p);
    const l1 = buildSubset(selectSubsetSeeds(p, { storeys: ['Level 1'], requireEachMatch: true, schemaVersion: 'IFC4' }), p);
    const rf = buildSubset(selectSubsetSeeds(p, { storeys: ['Roof'], requireEachMatch: true, schemaVersion: 'IFC4' }), p);

    // Ground Floor keeps its own storey, elements, shared material (narrowed to #101), pset, and chained type material.
    expect(gf.keep.has(13)).toBe(true);
    expect(gf.keep.has(14)).toBe(false);
    expect(gf.keep.has(15)).toBe(false);
    for (const id of [101, 102, 103, 104, 70, 75, 107, 108, 109, 74, 76, 77, 78, 73, 72, 71, 79]) {
      expect(gf.keep.has(id)).toBe(true);
    }
    expect(gf.keep.has(111)).toBe(false);
    expect(gf.rewritten.get(75)).toContain('(#101),#70');
    expect(gf.rewritten.get(75)).not.toContain('#111');
    expect(gf.rewritten.get(79)).toContain('(#101),#74');
    expect(gf.rewritten.get(79)).not.toContain('#111');
    expect(gf.rewritten.has(109)).toBe(false); // both #101 and #104 kept -> verbatim

    // Level 1 keeps #111/#112/#113, shared material (narrowed to #111), and type attachments, without Ground Floor psets.
    for (const id of [14, 111, 112, 113, 70, 75, 74, 78, 71, 79]) expect(l1.keep.has(id)).toBe(true);
    for (const id of [13, 101, 104, 108, 109]) expect(l1.keep.has(id)).toBe(false);
    expect(l1.rewritten.get(75)).toContain('(#111),#70');

    // Roof has no material or pset associations and must not drag them in.
    expect(rf.keep.has(15)).toBe(true);
    expect(rf.keep.has(121)).toBe(true);
    for (const id of [70, 71, 74, 75, 79, 108, 109]) expect(rf.keep.has(id)).toBe(false);

    for (const split of [gf, l1, rf]) {
      expectNoDanglingRefs(serializeSubset(split, p));
    }
  });

  it('keeps IFC4 IfcPropertySetDefinitionSet list targets and rescues relation-private OwnerHistory', () => {
    const model = MULTI_STOREY_ATTACHMENTS.replace(
      "#109=IFCRELDEFINESBYPROPERTIES('0000000000000000000109',$,$,$,(#101,#104),#108);",
      "#1081=IFCPROPERTYSET('0000000000000000001081',$,'Pset_Extra',$,(#107));\n"
      + "#109=IFCRELDEFINESBYPROPERTIES('0000000000000000000109',$,$,$,(#101,#104),(#108,#1081));",
    ).replace(
      "#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,$,(#101,#111),#70);",
      "#99=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n"
      + "#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',#99,$,$,(#101,#111),#70);",
    );
    const p = parseStep(model);
    const sub = buildSubset(new Set([101]), p);
    for (const id of [101, 108, 1081, 109, 70, 75, 99]) expect(sub.keep.has(id)).toBe(true);
    expect(sub.rewritten.get(109)).toContain('(#101),(#108,#1081)');
    expectNoDanglingRefs(serializeSubset(sub, p));
  });

  it('does not pull an orphan material when the attachment relation carries an unresolvable phantom blocker', () => {
    const model = MULTI_STOREY_ATTACHMENTS.replace(
      "#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,$,(#101,#111),#70);",
      "#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,#9999,(#101,#111),#70);",
    );
    const p = parseStep(model);
    const sub = buildSubset(new Set([101]), p);
    expect(sub.keep.has(75)).toBe(false);
    expect(sub.keep.has(70)).toBe(false);
    expectNoDanglingRefs(serializeSubset(sub, p));
  });

  it('preserves property set, wall type, and type-associated material when extracting wall #1222 from hello-wall.ifc', async () => {
    const p = parseStep(await readFile(SAMPLE_IFC, 'latin1'));
    const sub = buildSubset(new Set([1222]), p);
    for (const id of [1222, 1246, 1247, 1224, 388, 389, 391, 390, 259]) {
      expect(sub.keep.has(id)).toBe(true);
    }
    expectNoDanglingRefs(serializeSubset(sub, p));
  });

  it.each([
    ['standard IFC4 select', 'IFCPROPERTYSETDEFINITIONSET((#108,#1081))'],
    ['mixed-case select with STEP trivia', '/* lead */ IfcPropertySetDefinitionSet /* mid */ ( /* in */ ( #108 , /* c */ #1081 ) )'],
  ])('keeps valid IFC4 %s targets and rewrites RelatedObjects without leaking siblings', (_label, relatingSlot) => {
    const model = MULTI_STOREY_ATTACHMENTS.replace(
      "#109=IFCRELDEFINESBYPROPERTIES('0000000000000000000109',$,$,$,(#101,#104),#108);",
      "#1082=IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,IFCREAL(0.25),$);\n"
      + "#1081=IFCPROPERTYSET('0000000000000000001081',$,'Pset_Extra',$,(#1082));\n"
      + `#109=IFCRELDEFINESBYPROPERTIES('0000000000000000000109',$,$,$,(#101,#104),${relatingSlot});`,
    );
    const p = parseStep(model);
    const sub = buildSubset(new Set([101]), p);
    for (const id of [101, 107, 108, 1081, 1082, 109]) expect(sub.keep.has(id)).toBe(true);
    expect(sub.keep.has(104)).toBe(false);
    const out = serializeSubset(sub, p);
    expect(sub.rewritten.get(109)).toContain(`(#101),${relatingSlot}`);
    expect(out).toContain(`#109=IFCRELDEFINESBYPROPERTIES('0000000000000000000109',$,$,$,(#101),${relatingSlot});`);
    expectNoDanglingRefs(out);
  });

  it.each(['(#101,)', '(#101,  )', '(#101,/* empty */)'])(
    'drops incomplete RelatedObjects %s even with an independently selected target (#14410)',
    (members) => {
      const p = parseStep(MULTI_STOREY_ATTACHMENTS.replace('(#101,#104),#108);', `${members},#108);`));
      for (const selected of [[101], [101, 108]]) {
        const sub = buildSubset(new Set(selected), p);
        expect(sub.keep.has(108)).toBe(selected.includes(108));
        expect(sub.keep.has(109)).toBe(false);
        const out = serializeSubset(sub, p);
        expect(out).not.toContain('#109=');
        expectNoDanglingRefs(out);
      }
    },
  );

  it.each([
    ['two-arg typed select', 'IFCPROPERTYSETDEFINITIONSET((#108),#1081)'],
    ['missing inner parens', 'IFCPROPERTYSETDEFINITIONSET(#108,#1081)'],
    ['empty definition set', 'IFCPROPERTYSETDEFINITIONSET(())'],
    ['nested list in definition set', 'IFCPROPERTYSETDEFINITIONSET(((#108),#1081))'],
    ['unknown select type', 'IFCOTHERSET((#108,#1081))'],
    ['undefined member in definition set', 'IFCPROPERTYSETDEFINITIONSET((#108,#9999))'],
    ['trailing comma in definition set', 'IFCPROPERTYSETDEFINITIONSET((#108,))'],
    ['trailing comma in bare list', '(#108,  )'],
  ])('drops malformed %s without pulling orphan property sets', (_label, badRelatingSlot) => {
    const model = MULTI_STOREY_ATTACHMENTS.replace(
      "#109=IFCRELDEFINESBYPROPERTIES('0000000000000000000109',$,$,$,(#101,#104),#108);",
      "#1081=IFCPROPERTYSET('0000000000000000001081',$,'Pset_Extra',$,(#107));\n"
      + `#109=IFCRELDEFINESBYPROPERTIES('0000000000000000000109',$,$,$,(#101,#104),${badRelatingSlot});`,
    );
    const p = parseStep(model);
    const sub = buildSubset(new Set([101]), p);
    for (const id of [107, 108, 1081, 109]) expect(sub.keep.has(id)).toBe(false);
    expectNoDanglingRefs(serializeSubset(sub, p));
  });

  it.each([
    '$,$,$,(#101),#70,',
    '$,$,$,(#101),#70, /* empty */',
    '$,$,,(#101),#70',
    '$,$,$,$,#70',
    '$,$,(#101),#70',
    '$,$,$,(#101),#70,$',
  ])('rejects malformed material attachment %s during expansion and emission (#14410)', (slots) => {
    const model = MULTI_STOREY_ATTACHMENTS.replace('$,$,$,(#101,#111),#70);', slots + ');');
    const p = parseStep(model);
    for (const selected of [[101], [101, 70]]) {
      const sub = buildSubset(new Set(selected), p);
      expect(sub.keep.has(70)).toBe(selected.includes(70));
      expect(sub.keep.has(75)).toBe(false);
      const out = serializeSubset(sub, p);
      expect(out).not.toContain('#75=');
      expectNoDanglingRefs(out);
    }
  });

  it.each([
    ['too few args (5) on material relation', "#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,(#101,#111),#70);"],
    ['too many args (7) on material relation', "#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,$,(#101,#111),#70,$);"],
    ['too many args (7) with single kept member', "#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,$,(#101),#70,$);"],
  ])('drops attachment relation with malformed argument length (%s) without pulling orphan targets', (_label, badLine) => {
    const model = MULTI_STOREY_ATTACHMENTS.replace(
      "#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,$,(#101,#111),#70);",
      badLine,
    );
    const p = parseStep(model);
    const sub = buildSubset(new Set([101]), p);
    expect(sub.keep.has(75)).toBe(false);
    expect(sub.keep.has(70)).toBe(false);
    expect(sub.keep.has(111)).toBe(false);
    expectNoDanglingRefs(serializeSubset(sub, p));
  });

  it('triggers earlier-declared attachments from forward-closure members and preserves non-OwnerHistory blocker semantics', () => {
    // Place #301 (schema-valid IFC4 classification on #76 IfcPropertySet, reached ONLY via #79->#74->#76)
    // and #75 (blocked on #72 + private OwnerHistory #99) BEFORE #78/#79 in the file.
    const model = MULTI_STOREY_ATTACHMENTS
      .replace("#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,$,(#101,#111),#70);\n", '')
      .replace(
        "#70=IFCMATERIAL('SharedConcrete',$,'Concrete');",
        "#99=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n"
        + "#98=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n"
        + "#300=IFCCLASSIFICATIONREFERENCE($,'M01','Brick',$,$,$);\n"
        + "#301=IFCRELASSOCIATESCLASSIFICATION('0000000000000000000301',$,$,$,(#76),#300);\n"
        + "#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',#99,$,#72,(#101,#111),#70);\n"
        + "#302=IFCMATERIAL('BlockedMaterial',$,'Blocked');\n"
        + "#303=IFCRELASSOCIATESMATERIAL('0000000000000000000303',#98,$,#111,(#101),#302);\n"
        + "#70=IFCMATERIAL('SharedConcrete',$,'Concrete');",
      );
    const p = parseStep(model);
    const sub = buildSubset(new Set([101]), p);
    // Forward closure of #74 adds #76 (triggers #301 -> pulls #300); #73 adds #72/#71 (unblocks #75 -> pulls #70, rescues #99).
    for (const id of [101, 74, 76, 73, 72, 71, 300, 301, 70, 75, 99]) expect(sub.keep.has(id)).toBe(true);
    // #303 is blocked on unkept non-OwnerHistory #111 -> stays dropped, #302 not pulled, #98 not rescued.
    for (const id of [111, 302, 303, 98]) expect(sub.keep.has(id)).toBe(false);
    expectNoDanglingRefs(serializeSubset(sub, p));
  });

  it('terminates on cyclic attachment graphs while keeping disconnected cycles isolated', () => {
    const model = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026-12-20T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);
#10=IFCWALL('0000000000000000000010',$,'A',$,$,$,$,$,$);
#11=IFCPROPERTYSET('0000000000000000000011',$,'P1',$,());
#12=IFCPROPERTYSET('0000000000000000000012',$,'P2',$,());
#20=IFCWALL('0000000000000000000020',$,'Isolated',$,$,$,$,$,$);
#21=IFCPROPERTYSET('0000000000000000000021',$,'IsoP',$,());
#33=IFCRELDEFINESBYPROPERTIES('0000000000000000000033',$,$,$,(#12),#10);
#32=IFCRELDEFINESBYPROPERTIES('0000000000000000000032',$,$,$,(#11,#21),#12);
#31=IFCRELDEFINESBYPROPERTIES('0000000000000000000031',$,$,$,(#10,#20),IFCPROPERTYSETDEFINITIONSET((#11)));
#34=IFCRELDEFINESBYPROPERTIES('0000000000000000000034',$,$,$,(#10),#10);
#41=IFCRELDEFINESBYPROPERTIES('0000000000000000000041',$,$,$,(#20),#21);
#42=IFCRELDEFINESBYPROPERTIES('0000000000000000000042',$,$,$,(#21),#20);
ENDSEC;
END-ISO-10303-21;
`;
    const p = parseStep(model);
    const sub = buildSubset(new Set([10]), p);
    for (const id of [1, 10, 11, 12, 31, 32, 33, 34]) expect(sub.keep.has(id)).toBe(true);
    for (const id of [20, 21, 41, 42]) expect(sub.keep.has(id)).toBe(false);
    expect(sub.rewritten.get(31)).toContain('(#10),IFCPROPERTYSETDEFINITIONSET((#11))');
    expect(sub.rewritten.get(32)).toContain('(#11),#12');
    expectNoDanglingRefs(serializeSubset(sub, p));
  });

  it('resolves a long reversed attachment chain in linear time while keeping sibling chains isolated', () => {
    const chainLen = 1500;
    const lines = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('m','2026-12-20T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);",
    ];
    const guid = (prefix: string, i: number) => `${prefix}${String(i).padStart(22 - prefix.length, '0')}`;
    for (let i = 0; i <= chainLen; i++) {
      const aId = 1000 + i;
      const bId = 5000 + i;
      lines.push(`#${aId}=IFCWALL('${guid('WA', i)}',$,'A${i}',$,$,$,$,$,$);`);
      lines.push(`#${bId}=IFCWALL('${guid('WB', i)}',$,'B${i}',$,$,$,$,$,$);`);
    }
    // Emit relations in strictly reverse order so a naive fixpoint loop scans O(N^2).
    // Each Chain A relation also names Chain B's peer to verify member narrowing and isolation.
    for (let i = chainLen - 1; i >= 0; i--) {
      const relA = 10000 + i;
      const relB = 20000 + i;
      lines.push(`#${relA}=IFCRELDEFINESBYPROPERTIES('${guid('RA', i)}',$,$,$,(#${1000 + i},#${5000 + i}),#${1001 + i});`);
      lines.push(`#${relB}=IFCRELDEFINESBYPROPERTIES('${guid('RB', i)}',$,$,$,(#${5000 + i}),#${5001 + i});`);
    }
    lines.push('ENDSEC;', 'END-ISO-10303-21;', '');

    const p = parseStep(lines.join('\n'));
    const sub = buildSubset(new Set([1000]), p);
    expect(sub.keep.has(1)).toBe(true);
    expect(sub.keep.has(1000)).toBe(true);
    expect(sub.keep.has(1000 + chainLen)).toBe(true);
    expect(sub.keep.has(10000)).toBe(true);
    expect(sub.keep.has(10000 + chainLen - 1)).toBe(true);
    for (let i = 0; i <= chainLen; i++) expect(sub.keep.has(5000 + i)).toBe(false);
    for (let i = 0; i < chainLen; i++) expect(sub.keep.has(20000 + i)).toBe(false);
    expect(sub.rewritten.get(10000)).toContain('(#1000),#1001');
    expect(sub.rewritten.get(10000 + chainLen - 1)).toContain(`(#${1000 + chainLen - 1}),#${1000 + chainLen}`);
    expectNoDanglingRefs(serializeSubset(sub, p));
  });
});

// Two storeys, each with its own placement chain and its own genuine wall —
