/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeometryProcessor } from '@ifc-lite/geometry';
import { createMCPServer, fullScope, InMemoryModelRegistry, InProcessTransport, loadIfcModel } from '@ifc-lite/mcp';
import { scoreTriage, extractEntitiesCommand } from './extract-entities.js';
import { buildCommandHelp } from '../help.js';

// The subset engine itself (parseStep, buildSubset, ...) is tested next to it in
// packages/export/src/step-subset.test.ts. These cases drive the command.

const __dirname = dirname(fileURLToPath(import.meta.url));
// Committed viewer demo sample with real render geometry, needed for the
// `--detect` triage path (it meshes the model via GeometryProcessor).
const SAMPLE_IFC = join(__dirname, '../../../../apps/viewer/public/samples/hello-wall.ifc');

// #4148: a Name literal naming a REAL id in the model is not a reference.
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

describe('extract-entities --product: string text is not a reference (#4148)', () => {
  // CLI-level counterpart of the forwardClosure test in `@ifc-lite/export`'s
  // step-subset.test.ts: `forwardClosure` is an internal helper `--product`
  // runs through (see `extractEntitiesCommand`), so a regression there could pass that helper-level test while the
  // command itself still emits the wrong bytes. Exercise the actual command
  // and assert on its output file, not just the in-memory `keep` set.
  it('extracting --product #70 does not emit the lookalike id pulled in only by string text', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-extract-lookalike-'));
    const src = join(dir, 'in.ifc');
    const out = join(dir, 'sub.ifc');
    await writeFile(src, LOOKALIKE_MODEL, 'latin1');
    await extractEntitiesCommand([src, '--product', '#70', '--out', out]);
    const text = await readFile(out, 'latin1');
    expect(text).toContain('#70=');
    expect(text).toContain('#50=');
    // #71 and its own placement #51 are only mentioned inside #70's Name
    // TEXT, never referenced as an attribute — they must not be emitted.
    expect(text).not.toContain('#71=');
    expect(text).not.toContain('#51=');
  });
});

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

// L01's storey record carries a Description that is free TEXT naming L02's
// REAL IfcLocalPlacement (`'dup of #44'`), and L01's own furniture Name
// mentions L02's placement id too (`'see also #44'`). Neither is a reference;
// both are `#id`-shaped substrings a raw `/#(\d+)/g` scan cannot tell apart
// from one. #4166.
const TWO_STOREY_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2024',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('PROJ000000000000000002',#5,'Proj',$,$,$,$,(#20),#30);
#5= IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#33= IFCLOCALPLACEMENT($,#21);
#34= IFCSITE('SITE000000000000000002',#5,'Site',$,$,#33,$,$,.ELEMENT.,$,$,$,$,$);
#35= IFCLOCALPLACEMENT(#33,#21);
#36= IFCBUILDING('BLDG000000000000000002',#5,'Bldg',$,$,#35,$,$,.ELEMENT.,$,$,$);
#40= IFCLOCALPLACEMENT(#35,#21);
#41= IFCBUILDINGSTOREY('STOR000000000000000003',#5,'L01','dup of #44',$,#40,$,$,.ELEMENT.,0.);
#44= IFCLOCALPLACEMENT(#35,#21);
#45= IFCBUILDINGSTOREY('STOR000000000000000004',#5,'L02',$,$,#44,$,$,.ELEMENT.,3.);
#50= IFCLOCALPLACEMENT(#40,#21);
#54= IFCLOCALPLACEMENT(#44,#21);
#60= IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,2.,0.2);
#61= IFCEXTRUDEDAREASOLID(#60,#21,#62,3.);
#62= IFCDIRECTION((0.,0.,1.));
#63= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#61));
#64= IFCPRODUCTDEFINITIONSHAPE($,$,(#63));
#70= IFCWALLSTANDARDCASE('WALL000000000000000001',#5,'Wall L01',$,$,#50,#64,'w1');
#90= IFCWALLSTANDARDCASE('WALL000000000000000002',#5,'Wall L02',$,$,#54,#64,'w2');
#95= IFCFURNISHINGELEMENT('FURN000000000000000007',#5,'see also #44',$,$,#50,#64,'f1');
ENDSEC;
END-ISO-10303-21;
`;

it('says on stderr that IFC2X3 relations without their OwnerHistory took the one of the host (#15018)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-extract-owner-'));
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  try {
    const src = join(dir, 'in.ifc');
    const out = join(dir, 'sub.ifc');
    await writeFile(src, `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2024',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);
#30=IFCELEMENTASSEMBLY('ASSEMBLY0000000000000X',#5,'Host',$,$,$,$,$,$,$);
#40=IFCBEAM('BEAM00000000000000000X',#5,'Member',$,$,$,$,$);
#60=IFCRELAGGREGATES('REL000000000000000000X',#888,$,$,#30,(#40));
ENDSEC;
END-ISO-10303-21;
`, 'latin1');
    await extractEntitiesCommand([src, '--product', '#30', '--out', out]);
    expect(await readFile(out, 'latin1')).toContain("#60=IFCRELAGGREGATES('REL000000000000000000X',#5,$,$,#30,(#40));");
    expect(stderr.mock.calls.map(([text]) => String(text)).filter((text) => text.startsWith('Warning:')))
      .toEqual([expect.stringMatching(/1 relation\(s\).*OwnerHistory of their host/)]);
  } finally {
    stderr.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});

it('extracts the same grid-placed storey members via CLI and MCP in IFC4X3_ADD2 (#11583)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-extract-grid-storey-'));
  try {
    const src = join(dir, 'in.ifc');
    const cliPath = join(dir, 'cli.ifc');
    const mcpPath = join(dir, 'mcp.ifc');
    const fixture = TWO_STOREY_MODEL
      .replace("FILE_DESCRIPTION((''),'2;1')", "FILE_DESCRIPTION(('IFC5 Exporter'),'2;1')")
      .replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC4X3_ADD2'))")
      .replace('#50= IFCLOCALPLACEMENT(#40,#21);', [
        '#50= IFCGRIDPLACEMENT(#40,#58,$);',
        '#55= IFCPOLYLINE((#22,#23));', '#56= IFCPOLYLINE((#22,#24));',
        '#23= IFCCARTESIANPOINT((1.,0.,0.));', '#24= IFCCARTESIANPOINT((0.,1.,0.));',
        "#57= IFCGRIDAXIS('A',#55,.T.);", "#59= IFCGRIDAXIS('1',#56,.T.);",
        '#58= IFCVIRTUALGRIDINTERSECTION((#57,#59),(0.,0.));',
      ].join('\n'));
    await writeFile(src, fixture, 'latin1');
    await extractEntitiesCommand([src, '--storey', 'L01', '--out', cliPath]);
    const cli = await readFile(cliPath, 'latin1');
    expect(cli).toContain('#70= IFCWALLSTANDARDCASE');
    expect(cli).toContain('#50= IFCGRIDPLACEMENT(#40,#58,$);');
    expect(cli).not.toContain('#90=');

    const model = await loadIfcModel(src);
    const registry = new InMemoryModelRegistry();
    registry.add(model);
    const transport = new InProcessTransport();
    try {
      await transport.connect(createMCPServer({ registry, scope: fullScope(), config: { allowedPaths: [dir] } }));
      await transport.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
        protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'extract parity', version: '1' },
      } });
      await transport.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
        name: 'model_extract', arguments: { storeys: ['L01'], file_path: mcpPath },
      } });
      expect(await readFile(mcpPath, 'latin1')).toBe(cli);
    } finally {
      transport.close();
      model.backend.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each(['utf8', 'latin1'] as const)('selects %s storey Name and LongName with STEP escapes via CLI and MCP (#11583)', async (encoding) => {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-extract-storey-text-'));
  try {
    const src = join(dir, 'in.ifc');
    const authoredName = String.raw`Café \X2\00FC\X0` + '\\';
    const authoredLongName = String.raw`Étage d''été \\Annexe \X4\0001F600\X0` + '\\';
    const fixture = TWO_STOREY_MODEL
      .replace("'L01','dup of #44'", `'${authoredName}','dup of #44'`)
      .replace("'L02',$,$,#44,$,$", `'L02',$,$,#44,$,'${authoredLongName}'`);
    await writeFile(src, Buffer.from(fixture, encoding));

    const model = await loadIfcModel(src);
    const registry = new InMemoryModelRegistry();
    registry.add(model);
    const transport = new InProcessTransport();
    try {
      await transport.connect(createMCPServer({ registry, scope: fullScope(), config: { allowedPaths: [dir] } }));
      await transport.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
        protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'storey text parity', version: '1' },
      } });
      for (const [index, [selector, authored, member, excluded]] of [
        ['Café ü', authoredName, '#70=', '#90='],
        [String.raw`Étage d'été \Annexe 😀`, authoredLongName, '#90=', '#70='],
      ].entries()) {
        const cliPath = join(dir, 'cli.ifc');
        const mcpPath = join(dir, `mcp-${index}.ifc`);
        await extractEntitiesCommand([src, '--storey', selector, '--out', cliPath]);
        const cli = await readFile(cliPath);
        expect(cli.includes(Buffer.from(authored, encoding))).toBe(true);
        expect(cli.toString('latin1')).toContain(member);
        expect(cli.toString('latin1')).not.toContain(excluded);
        await transport.send({ jsonrpc: '2.0', id: 2 + index, method: 'tools/call', params: {
          name: 'model_extract', arguments: { storeys: [selector], file_path: mcpPath },
        } });
        expect(await readFile(mcpPath)).toEqual(cli);
      }
    } finally {
      transport.close();
      model.backend.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('keeps the ordered IfcRelNests list when extracting an assembly with selected parts (#11583)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-extract-nests-'));
  try {
    const src = join(dir, 'in.ifc');
    const fixture = TWO_STOREY_MODEL.replace('ENDSEC;\nEND-ISO', [
      "#76= IFCELEMENTASSEMBLY('ASSE000000000000000001',#5,'Assembly',$,$,$,$,$,.NOTDEFINED.,.NOTDEFINED.);",
      "#77= IFCRELNESTS('NEST000000000000000001',#5,$,$,#76,(#90,#70));",
      'ENDSEC;', 'END-ISO',
    ].join('\n'));
    for (const [products, sourceMembers, members, omitted] of [
      ['#76,#70', '(#90,#70)', '(#70)', '#90='],
      ['#76,#70,#90', '(#90,#95,#70)', '(#90,#70)', '#95='],
    ]) {
      await writeFile(src, fixture.replace('(#90,#70));', `${sourceMembers});`), 'latin1');
      const out = join(dir, 'sub.ifc');
      await extractEntitiesCommand([src, '--product', products, '--out', out]);
      const text = await readFile(out, 'latin1');
      expect(text).toContain('#76= IFCELEMENTASSEMBLY');
      expect(text).toContain(`#77= IFCRELNESTS('NEST000000000000000001',#5,$,$,#76,${members});`);
      expect(text).not.toContain(omitted);
      const data = text.slice(text.indexOf('DATA;')).replace(/'(?:[^']|'')*'/g, "''");
      const definitions = new Set(Array.from(data.matchAll(/^#(\d+)\s*=/gm), ([, id]) => id));
      for (const [, id] of data.matchAll(/#(\d+)/g)) expect(definitions.has(id)).toBe(true);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each(['IFCRELNESTS', 'IFCRELAGGREGATES'])('narrows split assembly records including %s across one anchor (#11583)', async (relationType) => {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-extract-split-assembly-'));
  try {
    const src = join(dir, 'in.ifc');
    const fixture = TWO_STOREY_MODEL.replace('ENDSEC;\nEND-ISO', [
      "#76= IFCELEMENTASSEMBLY('ASSE000000000000000001',#5,'Assembly A',$,$,$,$,$,.NOTDEFINED.,.NOTDEFINED.);",
      "#78= IFCELEMENTASSEMBLY('ASSE000000000000000002',#5,'Assembly B',$,$,$,$,$,.NOTDEFINED.,.NOTDEFINED.);",
      `#77= ${relationType}('RELN000000000000000001',#5,$,$,#76,(#90));`,
      "#79= IFCRELNESTS('RELN000000000000000002',#5,$,$,#76,(#70));",
      "#80= IFCRELNESTS('RELN000000000000000003',#5,$,$,#78,(#95));",
      'ENDSEC;', 'END-ISO',
    ].join('\n'));
    await writeFile(src, fixture, 'latin1');
    for (const [products, expected, excluded] of [
      ['#76,#70,#78', [70, 76, 78, 79, 80, 95], [77, 90]],
      ['#76', [70, 76, 77, 79, 90], [78, 80, 95]],
    ] as const) {
      const out = join(dir, 'sub.ifc');
      await extractEntitiesCommand([src, '--product', products, '--out', out]);
      const text = await readFile(out, 'latin1');
      const data = text.slice(text.indexOf('DATA;')).replace(/'(?:[^']|'')*'/g, "''");
      const definitions = new Set(Array.from(data.matchAll(/^#(\d+)\s*=/gm), ([, id]) => Number(id)));
      expect(text).toContain("#79= IFCRELNESTS('RELN000000000000000002',#5,$,$,#76,(#70));");
      if (products.includes('#78')) expect(text).toContain("#80= IFCRELNESTS('RELN000000000000000003',#5,$,$,#78,(#95));");
      for (const id of expected) expect(definitions.has(id), `expected #${id} for ${products}`).toBe(true);
      for (const id of excluded) expect(definitions.has(id), `unexpected #${id} for ${products}`).toBe(false);
      for (const [, id] of data.matchAll(/#(\d+)/g)) expect(definitions.has(Number(id)), `dangling #${id}`).toBe(true);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('resolves spaced comma lists, exact comma names, and mixed host placement (#11583)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-extract-storey-lists-'));
  try {
    const src = join(dir, 'in.ifc');
    const out = join(dir, 'sub.ifc');
    await writeFile(src, TWO_STOREY_MODEL);
    await extractEntitiesCommand([src, '--storey', 'L01, L02', '--out', out]);
    expect(await readFile(out, 'latin1')).toMatch(/#70=[\s\S]*#90=/);
    const splitPlacement = TWO_STOREY_MODEL.replace('ENDSEC;\nEND-ISO', [
      "#76= IFCELEMENTASSEMBLY('ASSE000000000000000001',#5,'Assembly',$,$,#50,$,$,.NOTDEFINED.,.NOTDEFINED.);",
      "#77= IFCRELNESTS('NEST000000000000000001',#5,$,$,#76,(#90));",
      'ENDSEC;', 'END-ISO',
    ].join('\n'));
    await writeFile(src, splitPlacement.replace("'L01'", "'L01, Annex'"));
    await extractEntitiesCommand([src, '--storey', 'L01, Annex', '--out', out]);
    expect(await readFile(out, 'latin1')).toMatch(/#76=[\s\S]*#77=[\s\S]*#90=/);
    await extractEntitiesCommand([src, '--storey', 'L02', '--out', out]);
    const away = await readFile(out, 'latin1');
    expect(away).toContain('#45= IFCBUILDINGSTOREY');
    expect(away).not.toMatch(/#(?:76|77|90)=/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('rejects a numeric GlobalId that also names a different express ID (#11583)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-extract-id-collision-'));
  try {
    const src = join(dir, 'in.ifc');
    const out = join(dir, 'sub.ifc');
    await writeFile(src, TWO_STOREY_MODEL.replace('WALL000000000000000001', '0000000000000000000090')
      .replace('WALL000000000000000002', '0000000000000000000099'));
    await expect(extractEntitiesCommand([src, '--product', '0000000000000000000090', '--out', out]))
      .rejects.toThrow(/Ambiguous product selector/);
    await extractEntitiesCommand([src, '--product', '0000000000000000000099', '--out', out]);
    expect(await readFile(out, 'latin1')).toContain('#90= IFCWALLSTANDARDCASE');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('selects each exact authored storey Name, including surrounding spaces (#11583)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-extract-authored-storey-'));
  try {
    const src = join(dir, 'in.ifc');
    await writeFile(src, TWO_STOREY_MODEL.replace("'L02',$,$,#44", "' L01 ',$,$,#44"), 'latin1');
    for (const [selector, expected, excluded] of [['L01', '#70=', '#90='], [' L01 ', '#90=', '#70=']]) {
      const out = join(dir, 'sub.ifc');
      await extractEntitiesCommand([src, '--storey', selector, '--out', out]);
      const text = await readFile(out, 'latin1');
      expect(text).toContain(expected);
      expect(text).not.toContain(excluded);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('extract-entities --storey: a free-text `#id` naming a real unrelated entity (#4166)', () => {
  it('picks the storey genuine placement, not the id its Description text names', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-extract-storey-'));
    const src = join(dir, 'in.ifc');
    const out = join(dir, 'sub.ifc');
    await writeFile(src, TWO_STOREY_MODEL, 'latin1');
    await extractEntitiesCommand([src, '--storey', 'L01', '--out', out]);
    const text = await readFile(out, 'latin1');
    // The genuine L01 wall is present …
    expect(text).toContain('#70=');
    // … the impostor pulled in only because #44 sits in L01's Description text
    // (a real placement, but L02's) must not be.
    expect(text).not.toContain('#90=');
  });

  it('does not seed a product into a storey extraction because its Name mentions that storey placement id', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-extract-storey-'));
    const src = join(dir, 'in.ifc');
    const out = join(dir, 'sub.ifc');
    await writeFile(src, TWO_STOREY_MODEL, 'latin1');
    // #95 is genuinely placed under L01 (#50 chains to #40), and its Name text
    // mentions L02's placement id #44. Extracting L02 must not pull it in.
    await extractEntitiesCommand([src, '--storey', 'L02', '--out', out]);
    const text = await readFile(out, 'latin1');
    expect(text).toContain('#90=');
    expect(text).not.toContain('#95=');
  });

  it('a storey/product with no string-borne ids extracts exactly as before (regression guard)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-extract-storey-'));
    const src = join(dir, 'in.ifc');
    const out = join(dir, 'sub.ifc');
    // Same shape, no poison text in Description/Name.
    const clean = TWO_STOREY_MODEL.replace("'dup of #44'", '$').replace("'see also #44'", "'Chair'");
    await writeFile(src, clean, 'latin1');
    await extractEntitiesCommand([src, '--storey', 'L01', '--out', out]);
    const text = await readFile(out, 'latin1');
    // #70 and #95 are both genuinely placed under L01 and belong in the
    // extraction; #90 is genuinely under L02 and does not.
    expect(text).toContain('#70=');
    expect(text).toContain('#95=');
    expect(text).not.toContain('#90=');
  });
});

describe('extract-entities byte fidelity', () => {
  it('round-trips raw Latin-1 high bytes unchanged (no U+FFFD mangling)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-extract-'));
    const src = join(dir, 'in.ifc');
    const out = join(dir, 'sub.ifc');
    // 0xFC ('ü' in Latin-1) is an invalid standalone UTF-8 byte; real-world
    // exports carry such raw bytes and must survive extraction untouched.
    await writeFile(src, Buffer.from(VOID_MODEL.replace("'Wall'", "'Türwand'"), 'latin1'));
    await extractEntitiesCommand([src, '--product', '#70', '--out', out]);
    const bytes = await readFile(out);
    expect(bytes.includes(Buffer.from([0xfc]))).toBe(true);
    expect(bytes.includes(Buffer.from([0xef, 0xbf, 0xbd]))).toBe(false); // U+FFFD
  });
});

describe('scoreTriage', () => {
  it('always ranks a hard defect (non-finite, then huge) above any AABB heuristic', () => {
    const nan = scoreTriage({ expressId: 1, ifcType: 'IfcWall', tris: 2, nonFinite: 1, huge: 0, aabbBlowout: 1 });
    const huge = scoreTriage({ expressId: 2, ifcType: 'IfcWall', tris: 2, nonFinite: 0, huge: 5, aabbBlowout: 999 });
    const heuristic = scoreTriage({ expressId: 3, ifcType: 'IfcSlab', tris: 2, nonFinite: 0, huge: 0, aabbBlowout: 50 });
    expect(nan).toBeGreaterThan(huge);
    expect(huge).toBeGreaterThan(heuristic);
  });
});

describe('triage (--detect) WASM disposal (#1959 P2 leak)', () => {
  let stdoutSpy: ReturnType<typeof vi.spyOn>;

  afterEach(() => {
    stdoutSpy?.mockRestore();
    vi.restoreAllMocks();
  });

  it('disposes the GeometryProcessor WASM handle on the success path', async () => {
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const disposeSpy = vi.spyOn(GeometryProcessor.prototype, 'dispose');

    await extractEntitiesCommand([SAMPLE_IFC, '--detect', '--report', '--json']);

    expect(disposeSpy).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('disposes the GeometryProcessor WASM handle when meshing throws', async () => {
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const disposeSpy = vi.spyOn(GeometryProcessor.prototype, 'dispose');
    vi.spyOn(GeometryProcessor.prototype, 'process').mockRejectedValue(new Error('forced meshing failure'));

    await expect(
      extractEntitiesCommand([SAMPLE_IFC, '--detect', '--report', '--json']),
    ).rejects.toThrow('forced meshing failure');

    expect(disposeSpy).toHaveBeenCalledTimes(1);
  }, 30_000);
});

describe('extract-entities --detect --report --json: --top', () => {
  let stdoutSpy: ReturnType<typeof vi.spyOn>;

  afterEach(() => {
    stdoutSpy?.mockRestore();
    vi.restoreAllMocks();
  });

  /** Runs the triage JSON path and returns the parsed `top` array. */
  async function runTriage(extraArgs: string[]): Promise<unknown[]> {
    const writes: string[] = [];
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    await extractEntitiesCommand([SAMPLE_IFC, '--detect', '--report', '--json', ...extraArgs]);
    const parsed = JSON.parse(writes.join(''));
    return parsed.top;
  }

  it('falls back to the default 20-row --top on a non-numeric value, not an empty array', async () => {
    const processGeometry = GeometryProcessor.prototype.process;
    vi.spyOn(GeometryProcessor.prototype, 'process').mockImplementation(async function (
      this: GeometryProcessor,
      ...args
    ) {
      const result = await processGeometry.apply(this, args);
      const seed = result.meshes[0];
      if (seed === undefined) throw new Error('fixture must produce at least one mesh');
      return {
        ...result,
        meshes: Array.from({ length: 25 }, (_, index) => ({
          ...seed,
          expressId: index + 1,
        })),
      };
    });
    const withBadTop = await runTriage(['--top', 'banana']);

    // Pin the documented default itself. Deriving this expectation from an
    // omitted --top invocation would let both paths regress to the same value.
    expect(withBadTop).toHaveLength(20);
    expect(withBadTop.map((row) => (row as { expressId: number }).expressId)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
      11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
    ]);
  }, 30_000);

  it('still honors an ordinary numeric --top', async () => {
    const baseline = await runTriage([]);
    stdoutSpy.mockRestore();
    const withTopOne = await runTriage(['--top', '1']);

    expect(baseline.length).toBeGreaterThan(1);
    expect(withTopOne).toEqual(baseline.slice(0, 1));
  }, 30_000);
});

const TWO_STOREY_SPLIT_MODEL = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('two-storey.ifc','2026-12-21T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,(#4),#5);",
  '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#5=IFCUNITASSIGNMENT((#2));',
  '#3=IFCCARTESIANPOINT((0.,0.,0.));',
  '#6=IFCAXIS2PLACEMENT3D(#3,$,$);',
  "#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);",
  '#10=IFCLOCALPLACEMENT($,#6);',
  "#11=IFCSITE('0000000000000000000011',$,'Site',$,$,#10,$,$,.ELEMENT.,$,$,$,$,$);",
  "#12=IFCBUILDING('0000000000000000000012',$,'Bldg',$,$,#10,$,$,.ELEMENT.,$,$,$);",
  "#13=IFCBUILDINGSTOREY('0000000000000000000013',$,'Ground Floor',$,$,#10,$,$,.ELEMENT.,0.);",
  "#14=IFCBUILDINGSTOREY('0000000000000000000014',$,'Level 1',$,$,#10,$,$,.ELEMENT.,3.5);",
  "#20=IFCRELAGGREGATES('0000000000000000000020',$,$,$,#1,(#11));",
  "#21=IFCRELAGGREGATES('0000000000000000000021',$,$,$,#11,(#12));",
  "#22=IFCRELAGGREGATES('0000000000000000000022',$,$,$,#12,(#13,#14));",
  "#70=IFCMATERIAL('SharedConcrete',$,'Concrete');",
  "#71=IFCMATERIAL('TypeBrick',$,'Masonry');",
  '#72=IFCMATERIALLAYER(#71,0.2,$,$,$,$,$);',
  "#73=IFCMATERIALLAYERSET((#72),'WallLayers',$);",
  "#74=IFCWALLTYPE('0000000000000000000074',$,'WallTypeA',$,$,(#76),$,$,$,.SOLIDWALL.);",
  "#76=IFCPROPERTYSET('0000000000000000000076',$,'Pset_WallTypeCommon',$,(#77));",
  "#77=IFCPROPERTYSINGLEVALUE('AcousticRating',$,IFCLABEL('50dB'),$);",
  "#78=IFCRELASSOCIATESMATERIAL('0000000000000000000078',$,$,$,(#74),#73);",
  "#79=IFCRELDEFINESBYTYPE('0000000000000000000079',$,$,$,(#101,#111),#74);",
  "#101=IFCWALL('0000000000000000000101',$,'Wall_G1',$,$,#10,$,$,.SOLIDWALL.);",
  "#102=IFCOPENINGELEMENT('0000000000000000000102',$,'Op_G1',$,$,#10,$,$,.OPENING.);",
  "#103=IFCDOOR('0000000000000000000103',$,'Door_G1',$,$,#10,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_LEFT.,$);",
  "#104=IFCWALL('0000000000000000000104',$,'Wall_G2',$,$,#10,$,$,.SOLIDWALL.);",
  "#105=IFCRELVOIDSELEMENT('0000000000000000000105',$,$,$,#101,#102);",
  "#106=IFCRELFILLSELEMENT('0000000000000000000106',$,$,$,#102,#103);",
  "#107=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('2HR'),$);",
  "#108=IFCPROPERTYSET('0000000000000000000108',$,'Pset_WallCommon',$,(#107));",
  "#109=IFCRELDEFINESBYPROPERTIES('0000000000000000000109',$,$,$,(#101,#104),#108);",
  "#130=IFCPROPERTYSINGLEVALUE('FireExit',$,IFCLABEL('true'),$);",
  "#131=IFCPROPERTYSET('0000000000000000000131',$,'Pset_DoorCommon',$,(#130));",
  "#132=IFCRELDEFINESBYPROPERTIES('0000000000000000000132',$,$,$,(#103),#131);",
  "#140=IFCPROPERTYSINGLEVALUE('UnitCost',$,IFCLABEL('SecretG2Only'),$);",
  "#141=IFCPROPERTYSET('0000000000000000000141',$,'Pset_SiblingPrivate',$,(#140));",
  "#142=IFCRELDEFINESBYPROPERTIES('0000000000000000000142',$,$,$,(#104),#141);",
  "#143=IFCMATERIAL('SecretWoodG2',$,'Timber');",
  "#144=IFCRELASSOCIATESMATERIAL('0000000000000000000144',$,$,$,(#104),#143);",
  "#145=IFCOPENINGELEMENT('0000000000000000000145',$,'Op_G2',$,$,#10,$,$,.OPENING.);",
  "#146=IFCWINDOW('0000000000000000000146',$,'Win_G2',$,$,#10,$,$,1.2,1.0,.WINDOW.,.SINGLE_PANEL.,$);",
  "#147=IFCRELVOIDSELEMENT('0000000000000000000147',$,$,$,#104,#145);",
  "#148=IFCRELFILLSELEMENT('0000000000000000000148',$,$,$,#145,#146);",
  "#201=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000201',$,$,$,(#101,#103,#104,#146),#13);",
  "#111=IFCWALL('0000000000000000000111',$,'Wall_L1',$,$,#10,$,$,.SOLIDWALL.);",
  "#112=IFCOPENINGELEMENT('0000000000000000000112',$,'Op_L1',$,$,#10,$,$,.OPENING.);",
  "#113=IFCWINDOW('0000000000000000000113',$,'Win_L1',$,$,#10,$,$,1.2,1.0,.WINDOW.,.SINGLE_PANEL.,$);",
  "#114=IFCSPACE('0000000000000000000114',$,'Room_101',$,$,#10,$,$,.ELEMENT.,.INTERNAL.,$);",
  "#115=IFCRELVOIDSELEMENT('0000000000000000000115',$,$,$,#111,#112);",
  "#116=IFCRELFILLSELEMENT('0000000000000000000116',$,$,$,#112,#113);",
  "#150=IFCPROPERTYSINGLEVALUE('TenantCode',$,IFCLABEL('SecretL1Only'),$);",
  "#151=IFCPROPERTYSET('0000000000000000000151',$,'Pset_Level1Private',$,(#150));",
  "#152=IFCRELDEFINESBYPROPERTIES('0000000000000000000152',$,$,$,(#111),#151);",
  "#202=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000202',$,$,$,(#111,#113),#14);",
  "#203=IFCRELAGGREGATES('0000000000000000000203',$,$,$,#14,(#114));",
  "#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,$,(#101,#111),#70);",
  "#160=IFCPROPERTYSINGLEVALUE('ClientCode',$,IFCLABEL('AcmeInternal'),$);",
  "#161=IFCPROPERTYSET('0000000000000000000161',$,'Pset_BuildingMeta',$,(#160));",
  "#162=IFCRELDEFINESBYPROPERTIES('0000000000000000000162',$,$,$,(#12),#161);",
  "#170=IFCPROPERTYSINGLEVALUE('StoreyNote',$,IFCLABEL('GroundOnly'),$);",
  "#171=IFCPROPERTYSET('0000000000000000000171',$,'Pset_StoreyG',$,(#170));",
  "#172=IFCRELDEFINESBYPROPERTIES('0000000000000000000172',$,$,$,(#13),#171);",
  "#173=IFCPROPERTYSINGLEVALUE('StoreyNote',$,IFCLABEL('Level1Only'),$);",
  "#174=IFCPROPERTYSET('0000000000000000000174',$,'Pset_StoreyL1',$,(#173));",
  "#175=IFCRELDEFINESBYPROPERTIES('0000000000000000000175',$,$,$,(#14),#174);",
  'ENDSEC;',
  'END-ISO-10303-21;',
  '',
].join('\n');

function expectNoDanglingStepRefs(text: string): void {
  const data = text
    .slice(text.indexOf('DATA;'))
    .split('ENDSEC;')[0]
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/'(?:[^']|'')*'/g, "''");
  const definitions = new Set(Array.from(data.matchAll(/^#(\d+)\s*=/gm), ([, id]) => Number(id)));
  expect(definitions.size).toBeGreaterThan(0);
  for (const [, id] of data.matchAll(/#(\d+)/g)) {
    expect(definitions.has(Number(id)), `dangling #${id}`).toBe(true);
  }
}

describe('extract-entities two-storey split, sibling isolation, and contract help', () => {
  it('splits a two-storey model preserving materials, property sets, and openings with identical CLI and MCP output', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-extract-two-storey-'));
    try {
      const src = join(dir, 'two-storey.ifc');
      await writeFile(src, TWO_STOREY_SPLIT_MODEL, 'latin1');

      const model = await loadIfcModel(src);
      const registry = new InMemoryModelRegistry();
      registry.add(model);
      const transport = new InProcessTransport();
      try {
        await transport.connect(createMCPServer({ registry, scope: fullScope(), config: { allowedPaths: [dir] } }));
        await transport.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
          protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'storey split', version: '1' },
        } });

        const gfCli = join(dir, 'gf-cli.ifc');
        const gfMcp = join(dir, 'gf-mcp.ifc');
        const l1Cli = join(dir, 'l1-cli.ifc');
        const l1Mcp = join(dir, 'l1-mcp.ifc');
        await extractEntitiesCommand([src, '--storey', 'Ground Floor', '--out', gfCli]);
        await extractEntitiesCommand([src, '--storey', 'Level 1', '--out', l1Cli]);
        await transport.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
          name: 'model_extract', arguments: { storeys: ['Ground Floor'], file_path: gfMcp },
        } });
        await transport.send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: {
          name: 'model_extract', arguments: { storeys: ['Level 1'], file_path: l1Mcp },
        } });

        const gfText = await readFile(gfCli, 'latin1');
        const l1Text = await readFile(l1Cli, 'latin1');
        expect(await readFile(gfMcp, 'latin1')).toBe(gfText);
        expect(await readFile(l1Mcp, 'latin1')).toBe(l1Text);
        expectNoDanglingStepRefs(gfText);
        expectNoDanglingStepRefs(l1Text);

        expect(gfText).toContain("#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,$,(#101),#70);");
        expect(gfText).toContain("#79=IFCRELDEFINESBYTYPE('0000000000000000000079',$,$,$,(#101),#74);");
        expect(gfText).toContain("#71=IFCMATERIAL('TypeBrick'");
        expect(gfText).not.toContain('SecretL1Only');
        expect(gfText).not.toContain('Pset_StoreyL1');

        expect(l1Text).toContain("#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,$,(#111),#70);");
        expect(l1Text).toContain("#79=IFCRELDEFINESBYTYPE('0000000000000000000079',$,$,$,(#111),#74);");
        expect(l1Text).toContain("#71=IFCMATERIAL('TypeBrick'");
        expect(l1Text).not.toContain('SecretG2Only');
        expect(l1Text).not.toContain('SecretWoodG2');
        expect(l1Text).not.toContain('Pset_WallCommon');
        expect(l1Text).not.toContain('Pset_StoreyG');

        const gfLoaded = await loadIfcModel(gfCli, { modelId: 'gf' });
        try {
          expect(gfLoaded.bim.storeys().map((s) => s.name)).toEqual(['Ground Floor']);
          expect(gfLoaded.bim.query().byType('IfcOpeningElement').toArray().map((e) => e.ref.expressId).sort((a, b) => a - b)).toEqual([102, 145]);
          expect(gfLoaded.bim.query().byType('IfcDoor').toArray().map((e) => e.ref.expressId)).toEqual([103]);
          expect(gfLoaded.bim.query().byType('IfcSpace').toArray()).toHaveLength(0);
          expect(gfLoaded.bim.materials({ modelId: 'gf', expressId: 101 })?.name).toBe('SharedConcrete');
          expect(gfLoaded.bim.materials({ modelId: 'gf', expressId: 104 })?.name).toBe('SecretWoodG2');
          expect(gfLoaded.bim.property({ modelId: 'gf', expressId: 101 }, 'Pset_WallCommon', 'FireRating')).toBe('2HR');
          expect(gfLoaded.bim.property({ modelId: 'gf', expressId: 103 }, 'Pset_DoorCommon', 'FireExit')).toBe('true');
          expect(gfLoaded.bim.property({ modelId: 'gf', expressId: 13 }, 'Pset_StoreyG', 'StoreyNote')).toBe('GroundOnly');
        } finally {
          gfLoaded.backend.dispose();
        }

        const l1Loaded = await loadIfcModel(l1Cli, { modelId: 'l1' });
        try {
          expect(l1Loaded.bim.storeys().map((s) => s.name)).toEqual(['Level 1']);
          expect(l1Loaded.bim.query().byType('IfcOpeningElement').toArray().map((e) => e.ref.expressId)).toEqual([112]);
          expect(l1Loaded.bim.query().byType('IfcWindow').toArray().map((e) => e.ref.expressId)).toEqual([113]);
          expect(l1Loaded.bim.query().byType('IfcSpace').toArray().map((e) => e.ref.expressId)).toEqual([114]);
          expect(l1Loaded.bim.materials({ modelId: 'l1', expressId: 111 })?.name).toBe('SharedConcrete');
          expect(l1Loaded.bim.property({ modelId: 'l1', expressId: 111 }, 'Pset_Level1Private', 'TenantCode')).toBe('SecretL1Only');
          expect(l1Loaded.bim.property({ modelId: 'l1', expressId: 14 }, 'Pset_StoreyL1', 'StoreyNote')).toBe('Level1Only');
        } finally {
          l1Loaded.backend.dispose();
        }
      } finally {
        transport.close();
        model.backend.dispose();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('honors explicit --product selection and default --type filtering without disclosing unselected sibling property data', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-extract-sibling-guard-'));
    try {
      const src = join(dir, 'two-storey.ifc');
      const oneWall = join(dir, 'wall-g1.ifc');
      const windowsOnly = join(dir, 'windows.ifc');
      await writeFile(src, TWO_STOREY_SPLIT_MODEL, 'latin1');

      await extractEntitiesCommand([src, '--product', '#101', '--out', oneWall]);
      const wallText = await readFile(oneWall, 'latin1');
      expectNoDanglingStepRefs(wallText);
      expect(wallText).toContain("#109=IFCRELDEFINESBYPROPERTIES('0000000000000000000109',$,$,$,(#101),#108);");
      expect(wallText).toContain("#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,$,(#101),#70);");
      expect(wallText).toContain("#131=IFCPROPERTYSET('0000000000000000000131',$,'Pset_DoorCommon'");
      expect(wallText).toContain("Pset_BuildingMeta");
      // Unselected same-storey sibling Wall_G2 (#104) and Level 1 (#111) private data stay out.
      for (const excluded of ['#104=', '#140=', '#141=', 'SecretG2Only', 'SecretWoodG2', '#145=', '#146=', '#111=', 'SecretL1Only', 'Pset_StoreyL1']) {
        expect(wallText).not.toContain(excluded);
      }

      await extractEntitiesCommand([src, '--type', 'IfcWindow', '--out', windowsOnly]);
      const winText = await readFile(windowsOnly, 'latin1');
      expectNoDanglingStepRefs(winText);
      expect(winText).toContain('#146=IFCWINDOW');
      expect(winText).toContain('#113=IFCWINDOW');
      for (const excluded of ['#101=', '#104=', '#111=', '#103=', 'Pset_WallCommon', 'SecretG2Only', 'SecretL1Only', 'SharedConcrete']) {
        expect(winText).not.toContain(excluded);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('documents preserved attached metadata and non-redaction in CLI help', () => {
    const cmdHelp = buildCommandHelp('test', 'extract-entities') ?? '';
    expect(cmdHelp).toContain('--type T');
    expect(cmdHelp).toContain('Preserves attached materials, property sets');
    expect(cmdHelp).toMatch(/not redaction.*anonymize/i);
  });
});
