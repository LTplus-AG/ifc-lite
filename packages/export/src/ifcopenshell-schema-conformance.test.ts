/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schema-conformance check for the STEP/IFC writer, against IfcOpenShell (#4043).
 *
 * Every other fidelity test for this writer — `step-roundtrip.test.ts`,
 * `step-exporter.test.ts`, `schema-converter.test.ts` — is
 * `parse(write(x))` through `@ifc-lite/parser`, our own code reading its own
 * output. That is blind by construction to a mandatory STEP/EXPRESS
 * attribute our tolerant parser accepts but a strict engine rejects — the
 * exact shape of regression #1839 (a WHOLE number serialized into a
 * REAL-backed positional slot), which was only caught because someone ran
 * `ifcopenshell.validate` by hand once and never wired it in.
 *
 * This test re-exports two real third-party fixtures through `StepExporter`
 * (and, in its own block, an IFC4X3 set: see `IFC4X3_CONVERTED` and
 * `IFC4X3_ROUND_TRIP`, #5351) and shells out to `tools/ifcopenshell_reference/validate_export.py`, which
 * runs `ifcopenshell.validate.validate(file, logger, express_rules=True)` —
 * an external authority this codebase does not control. The two ORIGINAL
 * fixtures are validated too, as a control: if a fixture were itself
 * non-conformant, a real defect in ifc-lite's writer could hide behind it
 * (or an already-non-conformant input could be mistaken for a writer
 * defect). See `validate_export.py`'s own header for the vacuous-pass
 * refusals (zero files / missing file / ifcopenshell unavailable all fail,
 * never silently pass) and `test_validate_export.py` for the fault-injection
 * proof that the check itself has teeth.
 *
 * Requires a Python environment with `ifcopenshell` installed (see
 * `tools/ifcopenshell_reference/requirements.lock`, plus `pytest` for
 * `ifcopenshell.express.rule_executor`) — set `IFCOPENSHELL_PYTHON` to point
 * at it, or have it on `python3`. Wired in CI by
 * `.github/workflows/export-schema-conformance.yml`, gated on
 * `packages/export/**` changes so it doesn't run on every PR (see that
 * workflow's own header for the cost tradeoff). Locally, without that
 * environment, this SKIPS loudly (vitest reports it as skipped, not
 * passed) rather than passing vacuously.
 */

import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { IfcParser } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';
import { exportIfcxToStep } from './ifc5-exporter.js';
import { MergedExporter, type MergeModelInput } from './merged-exporter.js';
import { mepOccurrences } from '../test/fixtures/mep-occurrences.js';

const MODELS_DIR = resolve(__dirname, '../../../tests/models');
const TOOL_DIR = resolve(__dirname, '../../../tools/ifcopenshell_reference');
const VALIDATE_SCRIPT = resolve(TOOL_DIR, 'validate_export.py');

const FIXTURES = ['ara3d/duplex.ifc', 'ara3d/IfcOpenHouse_IFC4.ifc'];

/**
 * IFC4X3 output (#5351). CONVERTED: IFC4 fixtures exported with
 * `schema: 'IFC4X3'`, where the writer chooses the `FILE_SCHEMA` token itself.
 * They carry the two entities whose layouts IfcOpenShell's development
 * `IFC4X3` schema changed (`IfcMapConversion`, `IfcTriangulatedFaceSet`), so a
 * bare `IFC4X3` token fails them. The two fixtures above cannot be converted
 * to IFC4X3 at all (`IfcPresentationStyleAssignment` has no IFC4X3
 * representation), hence these. ROUND_TRIP: IFC4X3_ADD2 fixtures re-exported
 * in their own schema, where the source token is kept.
 */
const IFC4X3_CONVERTED = ['buildingsmart/Building-Architecture.ifc', 'buildingsmart/tessellated-item.ifc'];
const IFC4X3_ROUND_TRIP = [
  'ifc5/Georeferencing_georeferenced-bridge-deck.ifc',
  'buildingsmart/annex_e/basic-geometric-shape/triangulated-item.ifc',
];
const IFC4X3_FIXTURES = [...IFC4X3_CONVERTED, ...IFC4X3_ROUND_TRIP];

const PYTHON = process.env.IFCOPENSHELL_PYTHON || 'python3';

function fixturesAvailable(fixtures: string[] = FIXTURES): boolean {
  return fixtures.every((f) => existsSync(resolve(MODELS_DIR, f)));
}

function ifcopenshellAvailable(): boolean {
  const result = spawnSync(PYTHON, ['-c', 'import ifcopenshell, ifcopenshell.validate'], {
    stdio: 'ignore',
  });
  return result.status === 0;
}

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

async function reExport(name: string, outDir: string, schema?: 'IFC4X3'): Promise<string> {
  const parser = new IfcParser();
  const store = await parser.parseColumnar(toArrayBuffer(readFileSync(resolve(MODELS_DIR, name))));
  const result = new StepExporter(store).export({ schema: schema ?? store.schemaVersion });
  const outPath = join(outDir, name.replace(/\//g, '__'));
  writeFileSync(outPath, Buffer.from(result.content));
  return outPath;
}

/** duplex's text, a `#id` → GlobalId reader over it, and its IfcProject's `#id`. */
function readDuplex(): { text: string; guidOf: (id: string) => string; project: string } {
  const text = readFileSync(resolve(MODELS_DIR, 'ara3d/duplex.ifc'), 'latin1');
  const guidOf = (id: string) => new RegExp(`^${id}=IFC\\w+\\('([^']{22})'`, 'm').exec(text)![1];
  return { text, guidOf, project: /^(#\d+)=IFCPROJECT\(/m.exec(text)![1] };
}

/**
 * Lines #1-#11 of a small IFC2X3 model to merge into duplex: an owner history
 * (#5), metre units, a model context, and duplex's IfcProject by GlobalId (#11),
 * so the model unifies into duplex's project.
 */
const IFC2X3_PREAMBLE = (projectGuid: string): string[] => [
  "#1=IFCPERSON($,$,'author',$,$,$,$,$);", "#2=IFCORGANIZATION($,'author',$,$,$);",
  '#3=IFCPERSONANDORGANIZATION(#1,#2,$);', "#4=IFCAPPLICATION(#2,'1','author','author');",
  '#5=IFCOWNERHISTORY(#3,#4,$,.NOCHANGE.,$,$,$,0);', '#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#7=IFCUNITASSIGNMENT((#6));', '#8=IFCCARTESIANPOINT((0.,0.,0.));', '#9=IFCAXIS2PLACEMENT3D(#8,$,$);',
  "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-009,#9,$);",
  `#11=IFCPROJECT('${projectGuid}',#5,'0001',$,$,$,$,(#10),#7);`,
];

/**
 * Duplex's record `id` as a later model's `#as` repeats it: the same content,
 * which unifies by GlobalId (#12648) and so is never written. References in
 * `keep` are renumbered (a property set's members are compared by content);
 * every other one is unset.
 */
function repeatOf(duplexText: string, id: string, as: number, keep: Record<string, number> = {}): string {
  const line = new RegExp(`^${id}=[^;]*;`, 'm').exec(duplexText)![0];
  return `#${as}=${line.slice(line.indexOf('=') + 1).replace(/#\d+/g, ref => (keep[ref] === undefined ? '$' : `#${keep[ref]}`))}`;
}

/** Merge duplex (primary) with an IFC2X3 model of `lines`, as IFC2X3. */
async function mergeWithDuplex(duplexText: string, name: string, lines: string[]): Promise<string> {
  const second = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    `FILE_NAME('${name}.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');`, "FILE_SCHEMA(('IFC2X3'));",
    'ENDSEC;', 'DATA;', ...lines, 'ENDSEC;', 'END-ISO-10303-21;',
  ].join('\n');
  const parser = new IfcParser();
  const models: MergeModelInput[] = [];
  for (const [id, bytes] of [['duplex', Buffer.from(duplexText, 'latin1')], [name, Buffer.from(second)]] as const) {
    models.push({ id, name: id, dataStore: await parser.parseColumnar(toArrayBuffer(bytes)) });
  }
  return new TextDecoder().decode(new MergedExporter(models).export({ schema: 'IFC2X3' }).content);
}

/** Write a merged output to a fresh temp dir; returns its path. */
function writeMerged(content: string, tag: string): string {
  const out = join(mkdtempSync(join(tmpdir(), `ifc-lite-export-conformance-${tag}-`)), 'merged.ifc');
  writeFileSync(out, content);
  return out;
}

const canRun = fixturesAvailable() && ifcopenshellAvailable();
if (!canRun) {
  console.warn(
    '[ifcopenshell-schema-conformance] SKIPPED: ' +
      (!fixturesAvailable()
        ? 'fixtures missing — run `pnpm fixtures`.'
        : `ifcopenshell not importable via "${PYTHON}" — set IFCOPENSHELL_PYTHON or install ` +
          'tools/ifcopenshell_reference/requirements.lock (+ pytest).'),
  );
}

// Each test below shells out to a cold Python process that imports
// ifcopenshell.validate (which in turn imports ifcopenshell.express's
// rule_executor, and through it pytest's assertion rewriter — see
// validate_export.py's header) before it can check a single entity. That
// import chain, plus running express_rules=True over two real fixtures, is
// consistently 3-4s locally and measured at 7.5-7.6s on GitHub's shared
// runners — comfortably over vitest's 5000ms default. It is not repeated
// or wasted work (each test validates a different input: the original
// fixtures as a control vs. this branch's StepExporter re-export), so the
// fix is a longer timeout on these two tests specifically, not a smaller
// one elsewhere.
const IFCOPENSHELL_TEST_TIMEOUT_MS = 20_000;

describe.skipIf(!canRun)('StepExporter output is schema-conformant per IfcOpenShell', () => {
  it(
    'validates the ORIGINAL fixtures as a control (a non-conformant input must not masquerade as a writer defect)',
    () => {
      const inputs = FIXTURES.map((f) => resolve(MODELS_DIR, f));
      expect(inputs.length).toBeGreaterThan(0);
      runValidateOrThrow(inputs);
    },
    IFCOPENSHELL_TEST_TIMEOUT_MS,
  );

  it(
    'validates the full-fidelity StepExporter re-export of both fixtures',
    async () => {
      const outDir = mkdtempSync(join(tmpdir(), 'ifc-lite-export-conformance-'));
      const outputs: string[] = [];
      for (const fixture of FIXTURES) {
        outputs.push(await reExport(fixture, outDir));
      }
      expect(outputs.length).toBe(FIXTURES.length);
      runValidateOrThrow(outputs);
    },
    IFCOPENSHELL_TEST_TIMEOUT_MS,
  );

  it(
    'validates an IFC2X3 MergedExporter output that unifies a nested object (#5726)',
    async () => {
      // duplex aggregates each stair's flight and two stringers (IfcMember)
      // under the stair. The second model repeats the stringers by GlobalId
      // (so both unify onto duplex's) and NESTS one under the other, which is
      // valid on its own (IfcRelNests.WR1: same type). In IFC2X3 IfcRelNests
      // and IfcRelAggregates both fill IfcObjectDefinition.Decomposes,
      // SET [0:1], so writing that nest gives the stringer a second parent.
      const { text, guidOf, project } = readDuplex();
      const stair = /^(#\d+)=IFCSTAIR\(/m.exec(text)![1];
      const [, , first, second] = new RegExp(`^#\\d+=IFCRELAGGREGATES\\([^;]*,${stair},\\((#\\d+),(#\\d+),(#\\d+)[,)]`, 'm').exec(text)!;
      for (const stringer of [first, second]) expect(new RegExp(`^${stringer}=IFCMEMBER\\(`, 'm').test(text)).toBe(true);
      const detailing = [
        ...IFC2X3_PREAMBLE(guidOf(project)),
        repeatOf(text, first, 12),
        repeatOf(text, second, 13),
        "#14=IFCRELNESTS('3Nest5726Stringer00000',#5,$,$,#13,(#12));",
      ];
      const merged = await mergeWithDuplex(text, 'detailing', detailing);
      expect(merged.match(/=IFCMEMBER\(/g)?.length).toBe(text.match(/=IFCMEMBER\(/g)?.length); // both stringers unified
      runValidateOrThrow([writeMerged(merged, '5726')]);
    },
    IFCOPENSHELL_TEST_TIMEOUT_MS,
  );

  it(
    'validates an IFC2X3 MergedExporter output that unifies a property set by GlobalId (#5774)',
    async () => {
      // The second model repeats one of duplex's property sets and the object
      // it defines by GlobalId, and defines an object of its own with it too.
      // IFC2X3 bounds `IfcPropertySetDefinition.PropertyDefinitionOf` to one
      // IfcRelDefinesByProperties, so writing the second model's rel gave the
      // unified property set two; its new object is folded into duplex's rel.
      const { text, guidOf, project } = readDuplex();
      const [, object, pset] = /^#\d+=IFCRELDEFINESBYPROPERTIES\([^;]*,\((#\d+)\),(#\d+)\);/m.exec(text)!;
      const members = /\(([#\d,]+)\)\);$/.exec(new RegExp(`^${pset}=[^;]*;`, 'm').exec(text)![0])![1].split(',');
      const second = [
        ...IFC2X3_PREAMBLE(guidOf(project)),
        repeatOf(text, object, 12),
        "#13=IFCBUILDINGELEMENTPROXY('3New5774ProxyObject000',#5,'New',$,$,$,$,$,$);",
        ...members.map((member, i) => repeatOf(text, member, 20 + i)),
        repeatOf(text, pset, 15, Object.fromEntries(members.map((member, i) => [member, 20 + i]))),
        "#16=IFCRELDEFINESBYPROPERTIES('3Rel5774DefinesByProp0',#5,$,$,(#12,#13),#15);",
      ];
      const merged = await mergeWithDuplex(text, 'properties', second);
      runValidateOrThrow([writeMerged(merged, '5774')]);
      expect(merged).not.toContain('3Rel5774DefinesByProp0');
    },
    IFCOPENSHELL_TEST_TIMEOUT_MS,
  );

  // The coordination models carry the fixture's length unit, so they unify rather than federate.
  for (const [schema, fixture, unitPrefix] of [['IFC2X3', 'ara3d/duplex.ifc', '$'], ['IFC4', 'ara3d/IfcOpenHouse_IFC4.ifc', '.MILLI.']] as const) {
    it(
      `validates a ${schema} MergedExporter output where later models repeat a wall's containment and a property set's definer (#5923, #5774)`,
      async () => {
        // Two coordination models repeat one of the fixture's contained walls
        // and its storey by GlobalId, restate the wall's containment, and
        // define the same (by GlobalId) property set on it. The wall's
        // `ContainedInStructure` is SET [0:1], and so is the set's IFC2X3
        // `PropertyDefinitionOf`, so writing the later models' rels too gives
        // each a second and a third.
        const text = readFileSync(resolve(MODELS_DIR, fixture), 'latin1');
        const line = (id: string) => new RegExp(`^${id}=[^;]*;`, 'm').exec(text)![0];
        const [, wall, storey] = /^#\d+=IFCRELCONTAINEDINSPATIALSTRUCTURE\([^;]*\((#\d+)[,)][^;]*,(#\d+)\);/m.exec(text)!;
        const project = /^(#\d+)=IFCPROJECT\(/m.exec(text)![1];
        const guidOf = (id: string) => /\('([^']{22})'/.exec(line(id))![1];
        // The unified entities are never written, so their other references just go.
        const repeated = (id: string, as: number) => `#${as}=${line(id).slice(line(id).indexOf('=') + 1).replace(/#\d+/g, '$')}`;
        const coordination = (tag: string) => [
          'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
          "FILE_NAME('coordination.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');", `FILE_SCHEMA(('${schema}'));`,
          'ENDSEC;', 'DATA;',
          `#1=IFCPERSON($,$,'coordinator ${tag}',$,$,$,$,$);`, `#2=IFCORGANIZATION($,'coordination ${tag}',$,$,$);`,
          '#3=IFCPERSONANDORGANIZATION(#1,#2,$);', `#4=IFCAPPLICATION(#2,'1','coordination ${tag}','coordination ${tag}');`,
          '#5=IFCOWNERHISTORY(#3,#4,$,.NOCHANGE.,$,$,$,0);', `#6=IFCSIUNIT(*,.LENGTHUNIT.,${unitPrefix},.METRE.);`,
          '#7=IFCUNITASSIGNMENT((#6));', '#8=IFCCARTESIANPOINT((0.,0.,0.));', '#9=IFCAXIS2PLACEMENT3D(#8,$,$);',
          "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-009,#9,$);",
          `#11=IFCPROJECT('${guidOf(project)}',#5,'0001',$,$,$,$,(#10),#7);`,
          repeated(storey, 12), repeated(wall, 13),
          "#14=IFCPROPERTYSINGLEVALUE('Checked',$,IFCBOOLEAN(.T.),$);",
          "#15=IFCPROPERTYSET('3Pset5774Coordination0',#5,'Coordination',$,(#14));",
          `#16=IFCRELCONTAINEDINSPATIALSTRUCTURE('3Cont5923Repeated0000${tag}',#5,$,$,(#13),#12);`,
          `#17=IFCRELDEFINESBYPROPERTIES('3Defs5774Repeated0000${tag}',#5,$,$,(#13),#15);`,
          'ENDSEC;', 'END-ISO-10303-21;',
        ].join('\n');

        const parser = new IfcParser();
        const models: MergeModelInput[] = [];
        for (const [id, bytes] of [['fixture', Buffer.from(text, 'latin1')], ['b', Buffer.from(coordination('b'))], ['c', Buffer.from(coordination('c'))]] as const) {
          models.push({ id, name: id, dataStore: await parser.parseColumnar(toArrayBuffer(bytes)) });
        }
        const merged = new TextDecoder().decode(new MergedExporter(models).export({ schema }).content);
        // Not vacuous: the fixture already contains the wall, so neither later
        // containment is written. B's definer is written; C's repeats B's
        // property set, which IFC2X3 bounds to one definer and IFC4 does not.
        expect(merged).not.toContain('3Cont5923Repeated0000');
        expect(merged).toContain('3Defs5774Repeated0000b');
        expect(merged.includes('3Defs5774Repeated0000c')).toBe(schema === 'IFC4');
        const out = join(mkdtempSync(join(tmpdir(), 'ifc-lite-export-conformance-5923-')), `merged-${schema}.ifc`);
        writeFileSync(out, Buffer.from(merged));
        runValidateOrThrow([out]);
      },
      IFCOPENSHELL_TEST_TIMEOUT_MS,
    );
  }
});

/** A column on the crossing of a grid that is not at the origin, as IFC4 writes it (no PlacementRelTo). */
const GRID_COLUMN_IFC4 = [
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('grid.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPERSON($,$,'a',$,$,$,$,$);", "#2=IFCORGANIZATION($,'a',$,$,$);", '#3=IFCPERSONANDORGANIZATION(#1,#2,$);',
  "#4=IFCAPPLICATION(#2,'1','a','a');", '#5=IFCOWNERHISTORY(#3,#4,$,.NOCHANGE.,$,$,$,0);',
  '#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#7=IFCUNITASSIGNMENT((#6));', '#8=IFCCARTESIANPOINT((0.,0.,0.));',
  '#9=IFCAXIS2PLACEMENT3D(#8,$,$);', "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);",
  "#12=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',#5,'P',$,$,$,$,(#10),#7);", '#20=IFCCARTESIANPOINT((10.,20.,3.));',
  '#21=IFCAXIS2PLACEMENT3D(#20,$,$);', '#22=IFCLOCALPLACEMENT($,#21);', '#30=IFCCARTESIANPOINT((0.,0.));',
  '#31=IFCCARTESIANPOINT((12.,0.));', '#32=IFCCARTESIANPOINT((0.,8.));', '#33=IFCPOLYLINE((#30,#31));',
  '#34=IFCPOLYLINE((#30,#32));', "#35=IFCGRIDAXIS('1',#34,.T.);", "#36=IFCGRIDAXIS('A',#33,.T.);",
  "#40=IFCGRID('1YvctVUKr0kugbFTf53O9L',#5,'G',$,$,#22,$,(#35),(#36),$,.NOTDEFINED.);",
  '#50=IFCVIRTUALGRIDINTERSECTION((#35,#36),(4.,5.,0.));', '#51=IFCGRIDPLACEMENT(#50,$);',
  '#54=IFCLOCALPLACEMENT(#51,#9);', "#70=IFCCOLUMN('2YvctVUKr0kugbFTf53O9L',#5,'C',$,$,#54,$,$,.COLUMN.);",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

describe.skipIf(!ifcopenshellAvailable())('IfcGridPlacement converted to IFC4X3 is schema-conformant per IfcOpenShell (#9026 item 14)', () => {
  it(
    'validates, with the grid placement in the three-attribute layout',
    async () => {
      const store = await new IfcParser().parseColumnar(toArrayBuffer(Buffer.from(GRID_COLUMN_IFC4)));
      const content = Buffer.from(new StepExporter(store).export({ schema: 'IFC4X3' }).content);
      expect(content.toString('utf8')).toContain('#51=IFCGRIDPLACEMENT(#22,#50,$);');
      const out = join(mkdtempSync(join(tmpdir(), 'ifc-lite-export-conformance-grid-')), 'grid.ifc');
      writeFileSync(out, content);
      runValidateOrThrow([out]);
    },
    IFCOPENSHELL_TEST_TIMEOUT_MS,
  );
});

/**
 * The same model with a second, turned column on another crossing and a site
 * and building sharing one placement, as IFC4 allows (#9209).
 */
const GRID_COLUMNS_IFC4 = GRID_COLUMN_IFC4.replace('ENDSEC;\nEND-ISO-10303-21;', [
  '#60=IFCVIRTUALGRIDINTERSECTION((#35,#36),(0.,0.,0.));', '#61=IFCGRIDPLACEMENT(#60,$);',
  '#62=IFCCARTESIANPOINT((0.,0.,1.));', '#63=IFCDIRECTION((0.,0.,1.));', '#64=IFCDIRECTION((0.,1.,0.));',
  '#65=IFCAXIS2PLACEMENT3D(#62,#63,#64);', '#66=IFCLOCALPLACEMENT(#61,#65);',
  "#71=IFCCOLUMN('3YvctVUKr0kugbFTf53O9L',#5,'D',$,$,#66,$,$,.COLUMN.);",
  "#80=IFCSITE('0ZvctVUKr0kugbFTf53O9L',#5,'S',$,$,#22,$,$,.ELEMENT.,$,$,$,$,$);",
  "#81=IFCBUILDING('1ZvctVUKr0kugbFTf53O9L',#5,'B',$,$,#22,$,$,.ELEMENT.,$,$,$);",
  "#82=IFCRELAGGREGATES('2ZvctVUKr0kugbFTf53O9L',#5,$,$,#12,(#80));",
  "#83=IFCRELAGGREGATES('3ZvctVUKr0kugbFTf53O9L',#5,$,$,#80,(#81));",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n'));

describe.skipIf(!ifcopenshellAvailable())('IFC2X3 output places one product per placement per IfcOpenShell (#9209)', () => {
  it(
    'validates a grid-bound column, a turned one and a shared placement, from both writers',
    async () => {
      const store = await new IfcParser().parseColumnar(toArrayBuffer(Buffer.from(GRID_COLUMNS_IFC4)));
      const single = new TextDecoder().decode(new StepExporter(store).export({ schema: 'IFC2X3' }).content);
      expect(single).toContain('#54=IFCGRIDPLACEMENT(#50,$);');
      expect(single).toMatch(/#66=IFCLOCALPLACEMENT\(#22,#\d+\);/);
      const merged = new TextDecoder().decode(new MergedExporter([{ id: 'grid', name: 'grid', dataStore: store }]).export({ schema: 'IFC2X3' }).content);
      const dir = mkdtempSync(join(tmpdir(), 'ifc-lite-export-conformance-grid-2x3-'));
      writeFileSync(join(dir, 'single.ifc'), single);
      writeFileSync(join(dir, 'merged.ifc'), merged);
      runValidateOrThrow([join(dir, 'single.ifc'), join(dir, 'merged.ifc')]);
    },
    IFCOPENSHELL_TEST_TIMEOUT_MS,
  );
});

const canRunIfc4x3 = fixturesAvailable(IFC4X3_FIXTURES) && ifcopenshellAvailable();
if (!canRunIfc4x3) {
  console.warn('[ifcopenshell-schema-conformance] IFC4X3 block SKIPPED: fixtures missing (run `pnpm fixtures`) or ifcopenshell unavailable.');
}

describe.skipIf(!canRunIfc4x3)('StepExporter IFC4X3 output is schema-conformant per IfcOpenShell (#5351)', () => {
  it(
    'validates the ORIGINAL IFC4X3 fixtures as a control',
    () => {
      runValidateOrThrow(IFC4X3_FIXTURES.map((f) => resolve(MODELS_DIR, f)));
    },
    IFCOPENSHELL_TEST_TIMEOUT_MS,
  );

  it(
    'validates IFC4 fixtures converted to IFC4X3, declared as IFC4X3_ADD2',
    async () => {
      const outDir = mkdtempSync(join(tmpdir(), 'ifc-lite-export-conformance-4x3-'));
      const outputs: string[] = [];
      for (const fixture of IFC4X3_CONVERTED) {
        const out = await reExport(fixture, outDir, 'IFC4X3');
        expect(readFileSync(out, 'utf8')).toContain("FILE_SCHEMA(('IFC4X3_ADD2'));");
        outputs.push(out);
      }
      runValidateOrThrow(outputs);
    },
    IFCOPENSHELL_TEST_TIMEOUT_MS,
  );

  it(
    'control: the same converted bytes declared as bare IFC4X3 fail, so the identifier is what makes the difference',
    async () => {
      const outDir = mkdtempSync(join(tmpdir(), 'ifc-lite-export-conformance-4x3-bare-'));
      for (const fixture of IFC4X3_CONVERTED) {
        const out = await reExport(fixture, outDir, 'IFC4X3');
        const bare = readFileSync(out, 'utf8').replace("FILE_SCHEMA(('IFC4X3_ADD2'));", "FILE_SCHEMA(('IFC4X3'));");
        expect(bare).toContain("FILE_SCHEMA(('IFC4X3'));");
        writeFileSync(out, bare);
        const run = spawnSync(PYTHON, [VALIDATE_SCRIPT, out], { encoding: 'utf8' });
        expect(run.status, `${fixture} validated under the bare IFC4X3 token:\n${run.stdout}`).not.toBe(0);
      }
    },
    IFCOPENSHELL_TEST_TIMEOUT_MS,
  );

  it(
    'validates the MergedExporter output of the two converted fixtures, as IFC4 and IFC4X3 (#5471)',
    async () => {
      // Building-Architecture aggregates its Building under a Site;
      // tessellated-item aggregates its Building straight under the Project.
      // The Buildings unify, and the merge used to give the result both
      // parents, failing IfcSpatialStructureElement.WR41.
      const parser = new IfcParser();
      const models: MergeModelInput[] = [];
      for (const fixture of IFC4X3_CONVERTED) {
        const buffer = toArrayBuffer(readFileSync(resolve(MODELS_DIR, fixture)));
        models.push({ id: fixture, name: fixture, dataStore: await parser.parseColumnar(buffer) });
      }
      const outDir = mkdtempSync(join(tmpdir(), 'ifc-lite-export-conformance-merged-'));
      const outputs = (['IFC4', 'IFC4X3'] as const).map((schema) => {
        const out = join(outDir, `merged-${schema}.ifc`);
        writeFileSync(out, Buffer.from(new MergedExporter(models).export({ schema }).content));
        return out;
      });
      runValidateOrThrow(outputs);
    },
    IFCOPENSHELL_TEST_TIMEOUT_MS,
  );

  it(
    'validates a dropEmptyContainers merge that unifies an IfcBridge by GlobalId alone (#5937)',
    async () => {
      // bridge-deck aggregates its IfcBridge under 'My Site'. A survey model
      // repeats that bridge by GlobalId (renamed) under a site of its own, and
      // adds an empty IfcBridgePart. The bridge unifies by GlobalId only, so
      // the survey site's one aggregation is withheld and the site holds
      // nothing; the bridge part holds nothing either. Both must be dropped,
      // and the output must stay valid (no container left without a parent).
      const deck = readFileSync(resolve(MODELS_DIR, 'ifc5/Georeferencing_georeferenced-bridge-deck.ifc'), 'utf8');
      const bridge = /^#13=IFCBRIDGE\('([^']{22})'/m.exec(deck)![1];
      const survey = [
        'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('ViewDefinition[DesignTransferView]'),'2;1');",
        "FILE_NAME('survey.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');", "FILE_SCHEMA(('IFC4X3_ADD2'));", 'ENDSEC;', 'DATA;',
        "#1=IFCPROJECT('3Survey5937Project0000',$,'Survey',$,$,$,$,(#4),#3);", '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
        '#3=IFCUNITASSIGNMENT((#2));', "#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
        '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
        "#7=IFCSITE('3Survey5937Site0000000',$,'Survey Site',$,$,$,$,$,$,$,$,$,$,$);",
        `#8=IFCBRIDGE('${bridge}',$,'Golden Gate Bridge (survey)',$,$,$,$,$,$,$);`,
        "#9=IFCBRIDGEPART('3Survey5937Part0000000',$,'Deck span',$,$,$,$,$,$,.LONGITUDINAL.,$);",
        "#10=IFCRELAGGREGATES('3Survey5937Aggregate00',$,$,$,#1,(#7));",
        "#11=IFCRELAGGREGATES('3Survey5937Aggregate01',$,$,$,#7,(#8));",
        "#12=IFCRELAGGREGATES('3Survey5937Aggregate02',$,$,$,#8,(#9));",
        'ENDSEC;', 'END-ISO-10303-21;',
      ].join('\n');
      const parser = new IfcParser();
      const models: MergeModelInput[] = [];
      for (const [id, text] of [['deck', deck], ['survey', survey]] as const) {
        models.push({ id, name: id, dataStore: await parser.parseColumnar(toArrayBuffer(Buffer.from(text))) });
      }
      const merged = new MergedExporter(models).export({ schema: 'IFC4X3', dropEmptyContainers: true, mergeSites: 'by-name' });
      const out = join(mkdtempSync(join(tmpdir(), 'ifc-lite-export-conformance-5937-')), 'merged-IFC4X3.ifc');
      writeFileSync(out, Buffer.from(merged.content));
      runValidateOrThrow([out]);
      const text = new TextDecoder().decode(merged.content);
      expect(text).not.toContain('3Survey5937Site0000000');
      expect(text).not.toContain('3Survey5937Part0000000');
      expect(merged.stats.droppedContainerCount).toBe(2);
    },
    IFCOPENSHELL_TEST_TIMEOUT_MS,
  );

  it(
    'validates the round-trip re-export of IFC4X3_ADD2 fixtures',
    async () => {
      const outDir = mkdtempSync(join(tmpdir(), 'ifc-lite-export-conformance-4x3-rt-'));
      const outputs: string[] = [];
      for (const fixture of IFC4X3_ROUND_TRIP) {
        outputs.push(await reExport(fixture, outDir));
      }
      runValidateOrThrow(outputs);
    },
    IFCOPENSHELL_TEST_TIMEOUT_MS,
  );
});

/**
 * #5470: IfcOpenShell/Bonsai write FILE_NAME's author and organization as `$`,
 * which is itself invalid for a LIST [1:?], and a re-export used to turn it
 * into `()`, still invalid. The fixture's header is its ONLY defect, so the
 * control pins exactly that and the re-export must come back clean.
 */
const UNSET_AUTHOR_FIXTURE = 'ifc5/Hello_Wall_hello-wall.ifc';
const canRunUnsetAuthor = fixturesAvailable([UNSET_AUTHOR_FIXTURE]) && ifcopenshellAvailable();

describe.skipIf(!canRunUnsetAuthor)('StepExporter re-export of a `$` FILE_NAME author/organization (#5470)', () => {
  it(
    'writes the (\'\') default, and the re-export validates with 0 issues',
    async () => {
      const source = resolve(MODELS_DIR, UNSET_AUTHOR_FIXTURE);
      expect(readFileSync(source, 'utf8')).toMatch(/FILE_NAME\('[^']*','[^']*',\$,\$,/);
      const control = spawnSync(PYTHON, [VALIDATE_SCRIPT, source], { encoding: 'utf8' });
      expect(control.stdout, 'control: the source fails on its header, and only there').toContain(
        ': 2 schema-conformance issue(s)',
      );
      expect(control.stdout).toContain("Attribute 'author' has invalid type");
      expect(control.stdout).toContain("Attribute 'organization' has invalid type");

      const out = await reExport(UNSET_AUTHOR_FIXTURE, mkdtempSync(join(tmpdir(), 'ifc-lite-export-5470-')));
      expect(readFileSync(out, 'utf8')).toMatch(/FILE_NAME\('[^']*','[^']*',\(''\),\(''\),/);
      runValidateOrThrow([out]);
    },
    IFCOPENSHELL_TEST_TIMEOUT_MS,
  );
});

/**
 * Runs validate_export.py and turns a failure into a vitest assertion that
 * carries the script's own stdout — the offending entity and rule — rather
 * than a bare non-zero exit code.
 */
function runValidateOrThrow(files: string[]): void {
  expect(files.length, 'refuse to validate zero files').toBeGreaterThan(0);
  try {
    const stdout = execFileSync(PYTHON, [VALIDATE_SCRIPT, ...files], { encoding: 'utf8' });
    expect(stdout).toContain('0 issues');
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    throw new Error(
      `ifcopenshell schema-conformance check failed:\n${e.stdout ?? ''}\n${e.stderr ?? e.message ?? ''}`,
    );
  }
}

// The authored control needs no downloaded corpus fixture (#8019).
describe.skipIf(!ifcopenshellAvailable())('MEP downgrade schema oracle (#8019)', () => {
  it('validates both the IFC4 control and native-base IFC2X3 output with EXPRESS rules', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ifc-lite-mep-8019-'));
    const source = join(directory, 'source.ifc');
    const output = join(directory, 'converted.ifc');
    writeFileSync(source, mepOccurrences);
    const bytes = new TextEncoder().encode(mepOccurrences);
    const store = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
    writeFileSync(output, new StepExporter(store).export({ schema: 'IFC2X3' }).content);
    runValidateOrThrow([source, output]);
  }, IFCOPENSHELL_TEST_TIMEOUT_MS);
});

/** #10758: a profile and a transport element whose attributes a schema renamed or replaced in place. */
// Lines #1-#5 (owner history) are schema-neutral between IFC2X3 and IFC4.
const PREAMBLE_10758 = [...IFC2X3_PREAMBLE('').slice(0, 5), '#8=IFCCARTESIANPOINT((0.,0.));', '#9=IFCAXIS2PLACEMENT2D(#8,$);'];
const stepFile10758 = (schema: string, lines: string[]): string => [
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');", `FILE_SCHEMA(('${schema}'));`,
  'ENDSEC;', 'DATA;', ...PREAMBLE_10758, ...lines, 'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

describe.skipIf(!ifcopenshellAvailable())('records renamed or replaced in place convert schema-conformant (#10758)', () => {
  it('validates both sources as controls and both StepExporter conversions', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ifc-lite-10758-'));
    const cases = [
      ['IFC2X3', 'IFC4', [
        "#10=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,'A',#9,0.3,0.4,0.01,0.02,0.015,0.2,0.012,0.01,0.05);",
        "#11=IFCTRANSPORTELEMENT('0YvctVUKr0kugbFTf53O9L',#5,'Lift',$,$,$,$,$,.ELEVATOR.,1000.,8.);",
      ], ['0.01,$,$,$,$);', ".ELEVATOR.);"]],
      ['IFC4', 'IFC2X3', [
        "#10=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,'A',#9,0.3,0.4,0.01,0.02,0.015,0.2,0.012,0.01,0.005,$,$,$);",
        "#11=IFCTRANSPORTELEMENT('0YvctVUKr0kugbFTf53O9L',#5,'Lift',$,$,$,$,$,.ELEVATOR.);",
      ], ['0.01,$);', '.ELEVATOR.,$,$);']],
    ] as const;
    const files: string[] = [];
    for (const [from, to, lines, tails] of cases) {
      const source = join(directory, `${from}.ifc`);
      writeFileSync(source, stepFile10758(from, [...lines]));
      const store = await new IfcParser().parseColumnar(toArrayBuffer(readFileSync(source)), { disableWorkerScan: true });
      const text = new TextDecoder().decode(new StepExporter(store).export({ schema: to }).content);
      const records = text.split('\n').filter((line) => /^#1[01]=/.test(line));
      expect(records.map((line, i) => line.endsWith(tails[i])), records.join('\n')).toEqual([true, true]);
      const output = join(directory, `${from}-to-${to}.ifc`);
      writeFileSync(output, text);
      files.push(source, output);
    }
    runValidateOrThrow(files);
  }, IFCOPENSHELL_TEST_TIMEOUT_MS);
});

/** #10778: IfcMonetaryUnit.Currency, an enum in IFC2X3 and a label in IFC4, in both directions. */
const currencyFile = (schema: string, unit: string): string => [
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');", `FILE_SCHEMA(('${schema}'));`,
  'ENDSEC;', 'DATA;', unit, 'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

describe.skipIf(!ifcopenshellAvailable())('a retyped currency converts schema-conformant (#10778)', () => {
  it('validates both sources as controls and both StepExporter conversions', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ifc-lite-10778-'));
    const files: string[] = [];
    for (const [from, to, unit] of [['IFC2X3', 'IFC4', '#1=IFCMONETARYUNIT(.EUR.);'], ['IFC4', 'IFC2X3', "#1=IFCMONETARYUNIT('CHF');"]] as const) {
      const source = join(directory, `${from}.ifc`);
      writeFileSync(source, currencyFile(from, unit));
      const store = await new IfcParser().parseColumnar(toArrayBuffer(readFileSync(source)), { disableWorkerScan: true });
      const output = join(directory, `${from}-to-${to}.ifc`);
      writeFileSync(output, new TextDecoder().decode(new StepExporter(store).export({ schema: to }).content));
      files.push(source, output);
    }
    runValidateOrThrow(files);
  }, IFCOPENSHELL_TEST_TIMEOUT_MS);
});

/**
 * #10763: types whose attributes IFC4 inserted or reordered mid-list, as authored records of each schema.
 * Left out: an IFC4 IfcApproval downgrades with the required ApprovalDateTime `$` (counted, not invented),
 * and IfcCurrencyRelationship, which needs IfcMonetaryUnit records (their Currency is the #10778 case above).
 */
const SOURCES_10763 = {
  IFC2X3: [
    '#20=IFCCALENDARDATE(1,1,2020);', "#21=IFCAPPROVAL('desc',#20,'Approved','L1','Q','Approval A','A-1');",
    "#22=IFCAPPROVAL($,#20,$,$,$,'Approval B','A-2');", "#23=IFCAPPROVALRELATIONSHIP(#22,#21,'d','rel');",
    "#24=IFCTASK('2YvctVUKr0kugbFTf53O9L',#5,'Task',$,$,'T-1','Open',$,.F.,1);",
    "#25=IFCLABORRESOURCE('3YvctVUKr0kugbFTf53O9L',#5,'Labor',$,$,'R-1','Group',$,$,'Plumber');",
    "#26=IFCCOSTSCHEDULE('1ZvctVUKr0kugbFTf53O9L',#5,'Costs',$,$,$,$,$,'Draft',$,$,'CS-1',.BUDGET.);",
    "#27=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('x'),$);", "#28=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('y'),$);",
    "#29=IFCPROPERTYDEPENDENCYRELATIONSHIP(#27,#28,'dep',$,'B=A');",
    "#30=IFCDOCUMENTINFORMATION('D-1','Doc',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);",
    "#31=IFCDOCUMENTINFORMATION('D-2','Part',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);",
    "#32=IFCDOCUMENTINFORMATIONRELATIONSHIP(#30,(#31),'part');",
    // #10807: same arity in both schemas, so it passed through by position.
    "#46=IFCPROCEDURE('1YvctVUKr0kugbFTf53O9L',#5,'Proc',$,$,'P-1',.CALIBRATION.,$);",
    // #10824: the label of a .USERDEFINED. type moves to ObjectType.
    "#47=IFCPROCEDURE('2XvctVUKr0kugbFTf53O9L',#5,'Proc2',$,$,'P-2',.USERDEFINED.,'Flush');",
    "#34=IFCLIBRARYINFORMATION('Lib','1',#2,$,$);",
    "#40=IFCIMAGETEXTURE(.T.,.T.,.TEXTURE.,$,'tex.png');",
    "#41=IFCPERFORMANCEHISTORY('0XvctVUKr0kugbFTf53O9L',#5,'History',$,$,'Operation');",
    // #10777: an IFC2X3 subtype IFC4 deleted, written as IfcMaterialProperties.
    "#44=IFCMATERIAL('Steel');", "#45=IFCEXTENDEDMATERIALPROPERTIES(#44,(#27),'d','Pset_x');",
  ],
  IFC4: [
    "#24=IFCTASK('2YvctVUKr0kugbFTf53O9L',#5,'Task',$,$,'T-1',$,'Open',$,.F.,1,$,.CONSTRUCTION.);",
    "#25=IFCLABORRESOURCE('3YvctVUKr0kugbFTf53O9L',#5,'Labor',$,$,'R-1','Plumber',$,$,$,.GENERAL.);",
    "#26=IFCCOSTSCHEDULE('1ZvctVUKr0kugbFTf53O9L',#5,'Costs',$,$,'CS-1',.BUDGET.,'Draft',$,$);",
    "#27=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('x'),$);", "#28=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('y'),$);",
    "#29=IFCPROPERTYDEPENDENCYRELATIONSHIP('dep',$,#27,#28,'B=A');",
    "#30=IFCDOCUMENTINFORMATION('D-1','Doc',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);",
    "#31=IFCDOCUMENTINFORMATION('D-2','Part',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);",
    "#32=IFCDOCUMENTINFORMATIONRELATIONSHIP($,$,#30,(#31),'part');",
    "#46=IFCPROCEDURE('1YvctVUKr0kugbFTf53O9L',#5,'Proc',$,$,'P-1','Long text',.SHUTDOWN.);",
    "#47=IFCPROCEDURE('2XvctVUKr0kugbFTf53O9L',#5,'Proc2',$,'Flush','P-2',$,.USERDEFINED.);",
    "#34=IFCLIBRARYINFORMATION('Lib','1',#2,$,$,$);", "#42=IFCMATERIAL('Steel',$,$);",
    "#43=IFCMATERIALPROPERTIES('Pset_MaterialCommon',$,(#27),#42);",
    "#41=IFCPERFORMANCEHISTORY('0XvctVUKr0kugbFTf53O9L',#5,'History',$,$,'P-1','Operation',.NOTDEFINED.);",
  ],
};

describe.skipIf(!ifcopenshellAvailable())('records with inserted or reordered attributes convert schema-conformant (#10763)', () => {
  it('validates both sources as controls and both StepExporter conversions', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ifc-lite-10763-'));
    const files: string[] = [];
    for (const [from, to] of [['IFC2X3', 'IFC4'], ['IFC4', 'IFC2X3']] as const) {
      const source = join(directory, `${from}.ifc`);
      writeFileSync(source, stepFile10758(from, SOURCES_10763[from]));
      const store = await new IfcParser().parseColumnar(toArrayBuffer(readFileSync(source)), { disableWorkerScan: true });
      const output = join(directory, `${from}-to-${to}.ifc`);
      writeFileSync(output, new TextDecoder().decode(new StepExporter(store).export({ schema: to }).content));
      files.push(source, output);
    }
    runValidateOrThrow(files);
  }, IFCOPENSHELL_TEST_TIMEOUT_MS);
});

describe.skipIf(!ifcopenshellAvailable())('boundary stiffness conversions use conformant STEP types (#10847)', () => {
  it('validates IFC4X3 SELECT measures and rigid booleans and the IFC2X3 round trip', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ifc-lite-10847-stiffness-'));
    const input = stepFile10758('IFC2X3', [
      "#23=IFCBOUNDARYNODECONDITION('Node',1.,2.,3.,-1.,5.,6.);",
      "#24=IFCBOUNDARYNODECONDITIONWARPING('Warping node',1.,2.,3.,4.,5.,6.,-1.);",
      "#25=IFCBOUNDARYEDGECONDITION('Edge',1.,2.,3.,-1.,5.,6.);",
      "#26=IFCBOUNDARYFACECONDITION('Face',1.,-1.,3.);",
    ]);
    const parser = new IfcParser();
    const source = await parser.parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
    const up = new StepExporter(source).export({ schema: 'IFC4X3' });
    const upgraded = await parser.parseColumnar(toArrayBuffer(Buffer.from(up.content)), { disableWorkerScan: true });
    const down = new StepExporter(upgraded).export({ schema: 'IFC2X3' });
    const upperPath = join(directory, 'stiffness-ifc4x3.ifc');
    const lowerPath = join(directory, 'stiffness-ifc2x3.ifc');
    writeFileSync(upperPath, Buffer.from(up.content));
    writeFileSync(lowerPath, Buffer.from(down.content));
    runValidateOrThrow([upperPath, lowerPath]);
  }, IFCOPENSHELL_TEST_TIMEOUT_MS);
});

describe.skipIf(!ifcopenshellAvailable())('surviving IFC2X3 bounded properties satisfy WR22 (#11117)', () => {
  it('validates the exported one-sided bounds with EXPRESS rules enabled', async () => {
    const vectors: { from: 'IFC4' | 'IFC4X3'; line: string; expect?: string }[] = JSON.parse(readFileSync(
      new URL('../../../rust/export/tests/fixtures/schema_bounded_property_vectors.json', import.meta.url), 'utf8',
    ));
    const directory = mkdtempSync(join(tmpdir(), 'ifc-lite-11117-'));
    const paths: string[] = [];
    for (const [i, { from, line, expect: output }] of vectors.entries()) {
      if (!output) continue;
      const input = stepFile10758(from === 'IFC4X3' ? 'IFC4X3_ADD2' : from, [line.replace(/^#5=/, '#10=')]);
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
      const path = join(directory, `${from}-bounded-${i}.ifc`);
      writeFileSync(path, new StepExporter(store).export({ schema: 'IFC2X3' }).content);
      paths.push(path);
    }
    runValidateOrThrow(paths);
  }, IFCOPENSHELL_TEST_TIMEOUT_MS);
});

describe.skipIf(!ifcopenshellAvailable())('native IFCX -> IFC4 STEP export conforms to IFC4 EXPRESS rules', () => {
  it('validates in-tree hello-wall.ifcx and an authored edge-case IFCX control with express_rules=True', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ifc-lite-ifcx-in-tree-'));
    const helloWall = resolve(__dirname, '../../../apps/viewer/public/samples/hello-wall.ifcx');
    const authored = {
      header: { id: 'ctrl', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a'.repeat(300), timestamp: '+099999-01-01T00:00:00Z' },
      imports: [], schemas: {},
      data: [
        { path: 's1', children: { s2: 's2' }, attributes: { 'bsi::ifc::class': { code: 'IfcSite', uri: 'u' }, 'bsi::ifc::prop::Name': 'Site' } },
        { path: 's2', children: { s1: 's1', sp: 'sp', v: 'v', w: 'w', bar: 'bar' }, attributes: { 'bsi::ifc::class': { code: 'IfcBuilding', uri: 'u' }, 'bsi::ifc::prop::Name': 'Bldg' } },
        { path: 'bar', attributes: { 'bsi::ifc::class': { code: 'IfcReinforcingBar', uri: 'u' }, 'usd::xformop': { transform: [[2, 0, 0, 0], [0, 2, 0, 0], [0, 0, 2, 0], [1, 2, 3, 1]] }, 'usd::usdgeom::mesh': { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] } } },
        { path: 'proto', attributes: { 'usd::usdgeom::mesh': { points: [[0, 0, 0], [1, 0, 0], [0, 0, 1]], faceVertexIndices: [0, 1, 2] } } },
        { path: 'inst', inherits: { m: 'proto' }, attributes: { 'usd::xformop': { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [5, 0, 0, 1]] } } },
        { path: 'sp', attributes: { 'bsi::ifc::class': { code: 'IfcSpace', uri: 'u' }, 'bsi::ifc::material': { code: 'Air', uri: 'u' } } },
        { path: 'v', attributes: { 'bsi::ifc::class': { code: 'IfcVirtualElement', uri: 'u' }, 'bsi::ifc::material': { code: 'Void', uri: 'u' } } },
        {
          path: 'w', attributes: {
            'bsi::ifc::class': { code: 'IfcWall', uri: 'u' }, 'bsi::ifc::prop::Name': 'W'.repeat(270),
            'bsi::ifc::v5a::Pset_WallCommon::IsExternal': true, 'bsi::ifc::prop::BadInt': { type: 'IfcInteger', value: 3.14 },
            'bsi::ifc::material': { code: 'Concrete', uri: 'u' },
            'usd::usdgeom::mesh': { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] },
            'ifclite::georeference::v1': { IfcProjectedCRS: { Name: 'EPSG:2056' }, IfcMapConversion: { Eastings: 1, Northings: 2, OrthogonalHeight: 3, XAxisAbscissa: 1, XAxisOrdinate: 0, Scale: 1 } },
          },
        },
      ],
    };
    const p1 = join(directory, 'hello-wall.ifc');
    const p2 = join(directory, 'authored.ifc');
    writeFileSync(p1, Buffer.from(exportIfcxToStep(new Uint8Array(readFileSync(helloWall))).content));
    writeFileSync(p2, Buffer.from(exportIfcxToStep(JSON.stringify(authored)).content));
    runValidateOrThrow([p1, p2]);
  }, IFCOPENSHELL_TEST_TIMEOUT_MS);

  const IFCX_FIXTURES = ['ifc5/Hello_Wall_hello-wall.ifcx', 'ifc5/ACCA_Building_esempio_01_edificius.ifcx', 'ifc5/Georeferencing_georeferenced-bridge-deck.ifcx', 'ifc5/Point_Cloud_point-cloud.ifcx'];
  it.skipIf(!fixturesAvailable(IFCX_FIXTURES))('validates converted real IFCX corpus models with express_rules=True', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ifc-lite-ifcx-to-ifc4-'));
    const paths = IFCX_FIXTURES.map((fixture) => {
      const converted = exportIfcxToStep(new Uint8Array(readFileSync(resolve(MODELS_DIR, fixture))));
      const out = join(directory, fixture.replace(/\//g, '__').replace(/\.ifcx$/i, '.ifc'));
      writeFileSync(out, Buffer.from(converted.content));
      return out;
    });
    runValidateOrThrow(paths);
  }, IFCOPENSHELL_TEST_TIMEOUT_MS);
});
