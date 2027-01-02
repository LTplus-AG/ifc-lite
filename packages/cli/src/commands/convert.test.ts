/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { link, mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeConversionLoss } from '@ifc-lite/export';
import { IFCX_GEOREFERENCE, type IfcxFile } from '@ifc-lite/ifcx';
import { loadIfcFile } from '../loader.js';
import { convertCommand } from './convert.js';

// Minimal but valid IFC2X3 model: project + geometric context + a real
// OwnerHistory chain. IfcRoot.OwnerHistory is OPTIONAL in IFC4 but
// MANDATORY in IFC2X3 -- a `$` there makes the fixture schema-invalid for
// the schema it claims to be, which defeats the point of round-tripping a
// real IFC2X3 file through the converter.
const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2024',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1= IFCPROJECT('PROJ00000000000000000X',#45,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCPERSON($,$,'Tester',$,$,$,$,$);
#41= IFCORGANIZATION($,'Org',$,$,$);
#42= IFCPERSONANDORGANIZATION(#40,#41,$);
#43= IFCORGANIZATION($,'AppDev',$,$,$);
#44= IFCAPPLICATION(#43,'1.0','App','app-id');
#45= IFCOWNERHISTORY(#42,#44,$,.ADDED.,$,$,$,0);
ENDSEC;
END-ISO-10303-21;
`;

describe('convertCommand', () => {
  let stdoutBuf: string;
  let stderrBuf: string;
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
  });

  function captureStdout() {
    stdoutBuf = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdoutBuf += chunk;
      return true;
    }) as typeof process.stdout.write);
  }

  function captureStderr() {
    stderrBuf = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderrBuf += chunk;
      return true;
    }) as typeof process.stderr.write);
  }

  async function makeInput(): Promise<{ dir: string; src: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-convert-'));
    tempDirs.push(dir);
    const src = join(dir, 'in.ifc');
    await writeFile(src, MODEL);
    return { dir, src };
  }

  it('rejects a missing --schema (exit 1, no file written)', async () => {
    captureStderr();
    const { dir, src } = await makeInput();
    const out = join(dir, 'out.ifc');
    await expect(convertCommand([src, '--out', out])).rejects.toThrow();
    // Assert the failure is actually the missing---schema guard, not some
    // other exit(1) (e.g. a load failure) that `rejects.toThrow()` alone
    // cannot distinguish.
    expect(stderrBuf).toContain('--schema is required');
    await expect(stat(out)).rejects.toThrow(); // nothing written
  });

  it('rejects an unsupported --schema value (exit 1, no file written)', async () => {
    captureStderr();
    const { dir, src } = await makeInput();
    const out = join(dir, 'out.ifc');
    await expect(
      convertCommand([src, '--schema', 'IFC9999', '--out', out]),
    ).rejects.toThrow();
    expect(stderrBuf).toContain('Invalid schema: IFC9999');
    await expect(stat(out)).rejects.toThrow();
  });

  it('rejects a missing --out (exit 1)', async () => {
    captureStderr();
    const { src } = await makeInput();
    await expect(convertCommand([src, '--schema', 'IFC4'])).rejects.toThrow();
    expect(stderrBuf).toContain('--out is required');
  });

  it('rejects a missing input file argument (exit 1)', async () => {
    captureStderr();
    // Any non-dash token -- including a flag's own value -- satisfies
    // `args.find(a => !a.startsWith('-'))`'s positional-filePath detection.
    // `['--schema', 'IFC4', ...]` would silently treat "IFC4" as the file
    // path instead of exercising the missing-file guard, so this case is
    // the one genuinely-empty-of-positionals invocation: no args at all.
    await expect(convertCommand([])).rejects.toThrow();
    expect(stderrBuf).toContain('Usage: ifc-lite convert');
  });

  it('converts and reports a fileSize that matches the actual bytes written', async () => {
    captureStdout();
    captureStderr();
    const { dir, src } = await makeInput();
    const out = join(dir, 'out.ifc');

    await convertCommand([src, '--schema', 'IFC4', '--out', out, '--json']);

    const written = await readFile(out, 'utf-8');
    expect(written.length).toBeGreaterThan(0);
    expect(written).toContain("FILE_SCHEMA(('IFC4'))");

    const report = JSON.parse(stdoutBuf);
    expect(report.file).toBe(out);
    expect(report.sourceSchema).toBe('IFC2X3');
    expect(report.targetSchema).toBe('IFC4');
    // The reported size must be derived from the bytes actually written to
    // disk, not echoed from the request or computed a second, divergent way.
    expect(report.fileSize).toBe(Buffer.byteLength(written, 'utf-8'));
  });

  it('lower-cases a --schema flag correctly and still writes the file', async () => {
    captureStdout();
    captureStderr();
    const { dir, src } = await makeInput();
    const out = join(dir, 'out.ifc');

    await convertCommand([src, '--schema', 'ifc4', '--out', out, '--json']);

    const report = JSON.parse(stdoutBuf);
    expect(report.targetSchema).toBe('IFC4');
    // The report alone doesn't prove the file on disk was actually written
    // with the upper-cased schema -- read it back.
    const written = await readFile(out, 'utf-8');
    expect(written).toContain("FILE_SCHEMA(('IFC4'))");
  });

  // #4206: an entity type with no representation in the target schema, and
  // no IfcRoot ancestor, cannot be dropped or proxied — `exportToStep` throws
  // from inside `convertStepLine` rather than write a corrupt file. Before
  // this fix, `convertCommand` let that exception surface raw (a stack trace,
  // no indication of WHICH entity or that others share the problem). It
  // should now refuse cleanly, before writing anything, naming the entity.
  it('refuses an unrepresentable-and-unrooted target type before writing any file (structural load configuration → IFC2X3)', async () => {
    captureStderr();
    const { dir } = await makeInput();
    const withLoadConfig = MODEL.replace(
      'ENDSEC;\nEND-ISO-10303-21;',
      "#326= IFCSTRUCTURALLOADCONFIGURATION($,(#327),((96.)));\n" +
      "#327= IFCSTRUCTURALLOADSINGLEFORCE('F',1.,0.,0.,0.,0.,0.);\n" +
      'ENDSEC;\nEND-ISO-10303-21;',
    );
    const out = join(dir, 'out.ifc');

    // IfcStructuralLoadConfiguration is an IFC4-only type, so the source
    // must declare an IFC4 header (MODEL's own FILE_SCHEMA claims IFC2X3).
    const ifc4Src = join(dir, 'in-ifc4.ifc');
    await writeFile(
      ifc4Src,
      withLoadConfig.replace("FILE_SCHEMA(('IFC2X3'));", "FILE_SCHEMA(('IFC4'));"),
    );

    await expect(convertCommand([ifc4Src, '--schema', 'IFC2X3', '--out', out])).rejects.toThrow();
    expect(stderrBuf).toContain('IFCSTRUCTURALLOADCONFIGURATION');
    expect(stderrBuf).toContain('#326');
    expect(stderrBuf).toContain('Cannot convert');
    await expect(stat(out)).rejects.toThrow(); // nothing written
  });

  it('reports a lossy structural rename in the --json output without blocking the export', async () => {
    captureStdout();
    captureStderr();
    const { dir, src } = await makeInput();
    // Two coefficients, not three: the carrier that writes SelfWeightCoefficients
    // as a property set (#9668) refuses it, so the loss is real.
    const withLoadCase = MODEL.replace(
      'ENDSEC;\nEND-ISO-10303-21;',
      "#312= IFCSTRUCTURALLOADCASE('2fv4DZfY55exwX8QDy8dmw',#45,'Case',$,$,.LOAD_CASE.,.NOTDEFINED.,.NOTDEFINED.,1.,$,(0.,-1.));\n" +
      'ENDSEC;\nEND-ISO-10303-21;',
    ).replace("FILE_SCHEMA(('IFC2X3'));", "FILE_SCHEMA(('IFC4'));");
    await writeFile(src, withLoadCase);
    const out = join(dir, 'out.ifc');

    await convertCommand([src, '--schema', 'IFC2X3', '--out', out, '--json']);

    expect(stderrBuf).toContain('IFCSTRUCTURALLOADCASE');
    expect(stderrBuf).toContain('SelfWeightCoefficients');
    const report = JSON.parse(stdoutBuf);
    const entry = report.lossReport.find((e: { type: string }) => e.type === 'IFCSTRUCTURALLOADCASE');
    expect(entry).toMatchObject({
      targetType: 'IFCSTRUCTURALLOADGROUP',
      kind: 'lossy',
      count: 1,
      droppedAttributes: ['SelfWeightCoefficients'],
    });
    const written = await readFile(out, 'utf-8');
    expect(written).toContain('IFCSTRUCTURALLOADGROUP');
  });

  it('preserves per-record loss groups in JSON (#10597, #10670)', async () => {
    captureStdout();
    captureStderr();
    const { dir, src } = await makeInput();
    // #70 converts, but its CausedBy names a load rather than a reaction.
    // #71 names a valid reaction but falls back to a constant load: one aspect for two loads.
    const mixed = MODEL.replace('ENDSEC;\nEND-ISO-10303-21;', () => `
#60=IFCLOCALPLACEMENT($,#21);
#61=IFCSTRUCTURALLOADLINEARFORCE('line',0.,0.,-5.,0.,0.,0.);
#62=IFCSTRUCTURALLOADSINGLEDISPLACEMENT('disp',0.,0.,-0.001,0.,0.,0.);
#63=IFCSTRUCTURALPOINTREACTION('0KQ0efL39PrP5DeqBwaUNp',#45,'R',$,$,#60,$,#62,.GLOBAL_COORDS.);
#64=IFCSHAPEREPRESENTATION(#20,'Reference','Point',(#22));
#65=IFCSHAPEREPRESENTATION(#20,'Reference','Point',(#22));
#66=IFCPRODUCTDEFINITIONSHAPE($,$,(#64));
#67=IFCSHAPEASPECT((#64,#65,#65),'Coverage aspect',$,.T.,#66);
#68=IFCPRODUCTDEFINITIONSHAPE($,$,(#64));
#69=IFCSHAPEASPECT((#65),'Coverage aspect',$,.T.,#68);
#70=IFCSTRUCTURALLINEARACTIONVARYING('3sXjCM_kPHN8ZCpuBhV_98',#45,'V',$,$,#60,#66,#61,.GLOBAL_COORDS.,.F.,#62,.TRUE_LENGTH.,#67,(#61,#61));
#71=IFCSTRUCTURALLINEARACTIONVARYING('4sXjCM_kPHN8ZCpuBhV_98',#45,'W',$,$,#60,#68,#61,.GLOBAL_COORDS.,.F.,#63,.TRUE_LENGTH.,#69,(#61,#61));
ENDSEC;
END-ISO-10303-21;`);
    await writeFile(src, mixed);
    const expected = analyzeConversionLoss(await loadIfcFile(src), 'IFC2X3', 'IFC4').entries
      .find(e => e.sourceType === 'IFCSTRUCTURALLINEARACTIONVARYING');
    expect(expected?.recordGroups).toEqual([
      { targetType: 'IFCSTRUCTURALCURVEACTION', expressIds: [70], count: 1, droppedAttributes: ['CausedBy'] },
      { targetType: 'IFCSTRUCTURALCURVEACTION', expressIds: [71], count: 1, droppedAttributes: ['VaryingAppliedLoadLocation', 'SubsequentAppliedLoads'] },
    ]);

    await convertCommand([src, '--schema', 'IFC4', '--out', join(dir, 'out.ifc'), '--json']);

    const written = await readFile(join(dir, 'out.ifc'), 'utf8');
    const configuration = /^#(\d+)=IFCSTRUCTURALLOADCONFIGURATION\(\$,\(#61,#61,#61\),\$\);$/m.exec(written);
    expect(configuration).not.toBeNull();
    expect(written).toContain(`#70=IFCSTRUCTURALCURVEACTION('3sXjCM_kPHN8ZCpuBhV_98',#45,'V',$,$,#60,#66,#${configuration?.[1]},.GLOBAL_COORDS.,.F.,.TRUE_LENGTH.,.NOTDEFINED.);`);
    expect(written).toContain("#71=IFCSTRUCTURALCURVEACTION('4sXjCM_kPHN8ZCpuBhV_98',#45,'W',$,$,#60,#68,#61,.GLOBAL_COORDS.,.F.,.TRUE_LENGTH.,.CONST.);");
    expect(written).toMatch(/IFCRELASSIGNSTOPRODUCT\('[^']+',#45,'Causes',\$,\(#63\),\$,#71\);/);
    const entry = JSON.parse(stdoutBuf).lossReport.find(
      (e: { type: string }) => e.type === 'IFCSTRUCTURALLINEARACTIONVARYING',
    );
    expect(entry).toEqual({
      type: expected?.sourceType,
      targetType: expected?.targetType,
      kind: expected?.kind,
      count: expected?.count,
      expressIds: expected?.expressIds,
      droppedAttributes: expected?.droppedAttributes,
      recordGroups: expected?.recordGroups,
    });
  });
  describe('exporter warnings (#5365)', () => {
    // IFC4 OwnerHistory.ChangeAction .NOTDEFINED. has no IFC2X3 spelling: the
    // exporter keeps it and says so in `stats.warnings`.
    const WARNED = MODEL.replace("FILE_SCHEMA(('IFC2X3'))", "FILE_SCHEMA(('IFC4'))")
      .replace('.ADDED.,$,$,$,0', '.NOTDEFINED.,$,$,$,0');
    const WARNING = 'IFCOWNERHISTORY.ChangeAction .NOTDEFINED.';

    async function run(content: string, target: string, extra: string[] = []) {
      captureStdout();
      captureStderr();
      const { dir, src } = await makeInput();
      await writeFile(src, content);
      await convertCommand([src, '--schema', target, '--out', join(dir, 'out.ifc'), ...extra]);
    }

    it('prints each exporter warning on stderr as "Warning: ..." and leaves stdout empty', async () => {
      await run(WARNED, 'IFC2X3');
      expect(stderrBuf).toMatch(new RegExp(`^Warning: .*${WARNING.replace(/\./g, '\\.')}`, 'm'));
      expect(stdoutBuf).toBe('');
    });

    it('reports the warnings as a field of the --json output', async () => {
      await run(WARNED, 'IFC2X3', ['--json']);
      const report = JSON.parse(stdoutBuf);
      expect(report.warnings).toHaveLength(1);
      expect(report.warnings[0]).toContain(WARNING);
      expect(stderrBuf).not.toMatch(/^Warning: /m);
    });

    it('control: a conversion with nothing to warn about prints no warning', async () => {
      await run(MODEL, 'IFC4');
      expect(stderrBuf).not.toMatch(/^Warning: /m);
      expect(stderrBuf).toContain('Converted to');
    });

    it('reports an empty warnings list in --json when there is nothing to warn about', async () => {
      await run(MODEL, 'IFC4', ['--json']);
      expect(JSON.parse(stdoutBuf).warnings).toEqual([]);
    });
  });

  describe('IFC4 <-> IFC5 (IFCX) conversion', () => {
    it('writes elements that hang nowhere, and names the openings it leaves out (#14869)', async () => {
      captureStdout();
      captureStderr();
      const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-convert-elements-'));
      tempDirs.push(dir);
      const src = join(dir, 'loose.ifc'), out = join(dir, 'loose.ifcx');
      const guid = (n: number) => String(n).padStart(22, '0');
      const openings = Array.from({ length: 12 }, (_, i) => `#${60 + i}=IFCOPENINGELEMENT('${guid(60 + i)}',$,${i === 0 ? '$' : `'Hole ${i}'`},$,$,$,$,$,$);`);
      await writeFile(src, MODEL.replace('IFC2X3', 'IFC4')
        .replace('ENDSEC;\nEND-ISO', `#50=IFCWALL('${guid(50)}',$,'Loose wall',$,$,$,$,$,$);\n${openings.join('\n')}
#80=IFCGROUP('${guid(80)}',$,'Lot 1',$,$);
#81=IFCRELASSIGNSTOGROUP('${guid(81)}',$,$,$,(#50),$,#80);\nENDSEC;\nEND-ISO`));
      await convertCommand([src, '--schema', 'IFC5', '--out', out, '--json']);
      const written = JSON.parse(await readFile(out, 'utf8')) as { data: Array<{ attributes?: Record<string, unknown> }> };
      expect(written.data.map((node) => node.attributes?.['bsi::ifc::prop::Name']).filter(Boolean)).toEqual(['Proj', 'Loose wall', 'Lot 1']);
      expect(JSON.parse(stdoutBuf).warnings).toEqual([
        expect.stringMatching(/^12 openings are not written as elements of their own .*: #60, "Hole 1" \(#61\), .*"Hole 9" \(#69\) and 2 more\.$/),
        expect.stringMatching(/, so 1 group has no members in the file: "Lot 1" \(#80\)\.$/), // #14922
      ]);
    });

    it('writes the georeferencing, and says why where it cannot (#14805)', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-convert-georef-'));
      tempDirs.push(dir);
      const src = join(dir, 'in.ifc'), out = join(dir, 'out.ifcx');
      for (const [name, warnings] of [
        ['EPSG:2056', []],
        ['LV95', ['The georeferencing is not written (preserved in STEP provenance): the name of the coordinate reference system has to hold one EPSG code and is "LV95".']],
      ] as const) {
        await writeFile(src, MODEL.replace("'IFC2X3'", "'IFC4'").replace('ENDSEC;\nEND-ISO', `#60=IFCPROJECTEDCRS('${name}',$,$,$,$,$,#31);
#61=IFCMAPCONVERSION(#20,#60,2600000.,1200000.,400.,$,$,$);
ENDSEC;\nEND-ISO`));
        captureStdout();
        captureStderr();
        await convertCommand([src, '--schema', 'IFC5', '--out', out, '--json']);
        expect(JSON.parse(stdoutBuf).warnings).toEqual(warnings);
        const { data } = JSON.parse(await readFile(out, 'utf8')) as { data: Array<{ attributes?: Record<string, unknown> }> };
        const written = data.flatMap(({ attributes }) => attributes?.[IFCX_GEOREFERENCE] ?? []);
        expect(written).toEqual(warnings.length ? [] : [{
          IfcProjectedCRS: { Name: 'EPSG:2056', MapUnit: 'METRE' },
          IfcMapConversion: { Eastings: 2600000, Northings: 1200000, OrthogonalHeight: 400, XAxisAbscissa: 1, XAxisOrdinate: 0, Scale: 1 },
        }]);
      }
    });

    it('converts IFC4 -> IFC5 (IFCX) -> IFC4 losslessly and supports IFC5 -> IFC2X3 downgrade', async () => {
      const { dir } = await makeInput();
      const ifc4Src = join(dir, 'in-ifc4.ifc');
      const ifc4Content = MODEL.replace("FILE_SCHEMA(('IFC2X3'));", "FILE_SCHEMA(('IFC4'));").replace(
        'ENDSEC;\nEND-ISO-10303-21;',
        "#50=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);\n#51=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.F.),$);\n#52=IFCPROPERTYSINGLEVALUE('CustomTag',$,IFCLABEL('TAG1'),$);\n#53=IFCPROPERTYSET('012345678901234567890A',#45,'Pset_A',$,(#50,#52));\n#54=IFCPROPERTYSET('012345678901234567890B',#45,'Pset_B',$,(#51));\n#55=IFCRELDEFINESBYPROPERTIES('012345678901234567890C',#45,$,$,(#1),#53);\n#56=IFCRELDEFINESBYPROPERTIES('012345678901234567890D',#45,$,$,(#1),#54);\n#57=IFCQUANTITYLENGTH('Perimeter',$,$,4.,$);\n#58=IFCELEMENTQUANTITY('012345678901234567890E',#45,'Qto_Site',$,$,(#57));\n#59=IFCRELDEFINESBYPROPERTIES('012345678901234567890F',#45,$,$,(#1),#58);\n#60=IFCELEMENTQUANTITY('012345678901234567890G',#45,'a::b',$,$,(#57));\n#61=IFCRELDEFINESBYPROPERTIES('012345678901234567890H',#45,$,$,(#1),#60);\nENDSEC;\nEND-ISO-10303-21;",
      );
      await writeFile(ifc4Src, ifc4Content);

      const ifcxOut = join(dir, 'model.ifcx');
      captureStdout(); captureStderr();
      await convertCommand([ifc4Src, '--schema', 'IFC5', '--out', ifcxOut, '--json']);
      const toIfcxReport = JSON.parse(stdoutBuf);
      expect(toIfcxReport).toMatchObject({ file: ifcxOut, sourceSchema: 'IFC4', targetSchema: 'IFC5' });
      expect(toIfcxReport.warnings.some((w: string) => w.includes('IsExternal'))).toBe(true);
      const ifcxText = await readFile(ifcxOut, 'utf-8');
      expect(ifcxText).toContain('bsi::ifc::v5a::Pset_A::CustomTag');
      expect(ifcxText).toContain('bsi::ifc::v5a::Qto_Site::Perimeter'); // #14955
      expect(toIfcxReport.warnings.filter((w: string) => w.startsWith('Quantity'))).toEqual(['Quantity "Perimeter" of "a::b" on #1 is not among the IFC5 attributes: its name or value cannot be written (preserved in STEP provenance).']);
      expect(toIfcxReport.fileSize).toBe(Buffer.byteLength(ifcxText, 'utf-8'));
      expect(ifcxText.trimStart().startsWith('{')).toBe(true);
      const ifcxDoc = JSON.parse(ifcxText) as { header: { ifcxVersion: string }; data: unknown[] };
      expect(ifcxDoc.header.ifcxVersion).toContain('ifcx');

      const backIfc4 = join(dir, 'back-ifc4.ifc');
      captureStdout(); captureStderr();
      await convertCommand([ifcxOut, '--schema', 'IFC4', '--out', backIfc4, '--json']);
      expect(JSON.parse(stdoutBuf)).toMatchObject({ file: backIfc4, sourceSchema: 'IFC5', targetSchema: 'IFC4' });
      expect(await readFile(backIfc4, 'utf-8')).toBe(ifc4Content.replace(/^(#\d+)=\s+/gm, '$1='));

      const downgraded = join(dir, 'downgraded-ifc2x3.ifc');
      captureStdout(); captureStderr();
      await convertCommand([ifcxOut, '--schema', 'IFC2X3', '--out', downgraded, '--json']);
      expect(JSON.parse(stdoutBuf)).toMatchObject({ file: downgraded, sourceSchema: 'IFC5', targetSchema: 'IFC2X3' });
      expect(await readFile(downgraded, 'utf-8')).toContain("FILE_SCHEMA(('IFC2X3'))");

      const bomIfcx = join(dir, 'bom.ifcx');
      await writeFile(bomIfcx, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(' '.repeat(128) + ifcxText, 'utf-8')]));
      const sameIfcx = join(dir, 'same.ifcx');
      captureStdout(); captureStderr();
      await convertCommand([bomIfcx, '--schema', 'IFC5', '--out', sameIfcx, '--json']);
      expect(Buffer.compare(await readFile(sameIfcx), await readFile(bomIfcx))).toBe(0);

      const badVersion = join(dir, 'bad-ver.ifcx');
      await writeFile(badVersion, '{"header":{"ifcxVersion":123},"data":[]}');
      captureStderr();
      await expect(convertCommand([badVersion, '--schema', 'IFC5', '--out', join(dir, 'nope.ifcx')])).rejects.toThrow();
      expect(stderrBuf).toContain('Invalid IFCX file');

      const badAttributes = join(dir, 'bad-attrs.ifcx');
      await writeFile(badAttributes, '{"header":{"ifcxVersion":"ifcx_alpha"},"data":[{"path":"a","attributes":[]}]}');
      await expect(convertCommand([badAttributes, '--schema', 'IFC5', '--out', join(dir, 'nope3.ifcx')])).rejects.toThrow();

      const badUtf8 = join(dir, 'bad-utf8.ifcx');
      await writeFile(badUtf8, Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
      captureStderr();
      await expect(convertCommand([badUtf8, '--schema', 'IFC5', '--out', join(dir, 'nope2.ifcx')])).rejects.toThrow();
      expect(stderrBuf).toContain('Invalid IFCX file');
    });

    it('warns about an integer beyond 2^53 that the IFCX file holds as a bare number (#14585)', async () => {
      const { dir, src } = await makeInput();
      await writeFile(src, MODEL.replace("FILE_SCHEMA(('IFC2X3'));", "FILE_SCHEMA(('IFC4'));").replace('ENDSEC;\nEND-ISO', `#50=IFCPROPERTYSINGLEVALUE('NumberOfStoreys',$,IFCINTEGER(1234567890123456789),$);
#51=IFCPROPERTYSINGLEVALUE('Tag',$,IFCINTEGER(1234567890123456789),$);
#53=IFCPROPERTYSET('012345678901234567890A',#45,'Pset_A',$,(#50,#51));
#55=IFCRELDEFINESBYPROPERTIES('012345678901234567890C',#45,$,$,(#1),#53);
ENDSEC;
END-ISO`));
      captureStdout(); captureStderr();
      await convertCommand([src, '--schema', 'IFC5', '--out', join(dir, 'out.ifcx'), '--json']);
      expect(JSON.parse(stdoutBuf).warnings).toEqual([
        'Integer "NumberOfStoreys" of Pset_A on #1 is beyond 2^53: the file has every digit, but a reader that parses JSON numbers as doubles rounds it.',
      ]);
    });

    it('applies the ifcx-param limits to a file with its data only', async () => {
      const { dir } = await makeInput();
      const out = join(dir, 'out.ifcx');
      const twice = (row: string) => `{"header":{"ifcxVersion":"ifcx_alpha"},"data":[{"path":"b","path":"a","attributes":{"${row}":"A"}}]}`;
      const plain = join(dir, 'plain.ifcx');
      await writeFile(plain, twice('acme::row'));
      captureStdout(); captureStderr();
      await convertCommand([plain, '--schema', 'IFC5', '--out', out, '--json']);
      expect(await readFile(out, 'utf-8')).toBe(twice('acme::row'));

      const param = join(dir, 'param.ifcx');
      await writeFile(param, twice('ifcxparam::row'));
      const retained = join(dir, 'refused');
      await writeFile(retained, 'previous export');
      for (const flags of [
        ['--schema', 'IFC5'],
        ['--schema', 'IFC4'],
        ['--schema', 'IFC4X3', '--ifcx-mode', 'products'],
      ]) {
        captureStderr();
        await expect(convertCommand([param, ...flags, '--out', retained])).rejects.toThrow();
        expect(stderrBuf).toContain('(duplicateMember)');
        expect(await readFile(retained, 'utf8')).toBe('previous export');
      }
    });

    it('round-trips a native IFCX file through IFC4 STEP and upgrades cleanly to IFC4X3', async () => {
      const { dir } = await makeInput();
      const nativeDoc = {
        header: { id: 'cli-native', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 'cli', timestamp: '2026-06-01T00:00:00Z' },
        imports: [], schemas: {},
        data: [
          { path: 'proj', children: { wall: 'w1' }, attributes: { 'bsi::ifc::class': { code: 'IfcProject', uri: 'u' }, 'bsi::ifc::prop::Name': 'CLI Proj' } },
          { path: 'w1', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' }, 'bsi::ifc::prop::Name': 'CLI Wall', 'usd::usdgeom::mesh': { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] } } },
        ],
      };
      const nativeSrc = join(dir, 'native.ifcx');
      await writeFile(nativeSrc, JSON.stringify(nativeDoc));

      const ifc4Out = join(dir, 'native-ifc4.ifc');
      captureStdout(); captureStderr();
      await convertCommand([nativeSrc, '--schema', 'IFC4', '--out', ifc4Out, '--json']);
      expect(JSON.parse(stdoutBuf)).toMatchObject({ file: ifc4Out, sourceSchema: 'IFC5', targetSchema: 'IFC4' });
      const ifc4Text = await readFile(ifc4Out, 'utf-8');
      expect(ifc4Text).toContain('IFCWALL(');
      expect(ifc4Text).toContain('IFCTRIANGULATEDFACESET(');

      const backIfcx = join(dir, 'native-back.ifcx');
      captureStdout(); captureStderr();
      await convertCommand([ifc4Out, '--schema', 'IFC5', '--out', backIfcx, '--json']);
      expect(JSON.parse(stdoutBuf)).toMatchObject({ file: backIfcx, sourceSchema: 'IFC4', targetSchema: 'IFC5' });
      expect(JSON.parse(await readFile(backIfcx, 'utf-8'))).toEqual(nativeDoc);

      const ifc4x3Out = join(dir, 'native-ifc4x3.ifc');
      captureStdout(); captureStderr();
      await convertCommand([nativeSrc, '--schema', 'IFC4X3', '--out', ifc4x3Out, '--json']);
      expect(JSON.parse(stdoutBuf)).toMatchObject({ file: ifc4x3Out, sourceSchema: 'IFC5', targetSchema: 'IFC4X3' });
      expect(await readFile(ifc4x3Out, 'utf-8')).toContain("FILE_SCHEMA(('IFC4X3_ADD2'))");

      const backFrom4x3 = join(dir, 'native-back-4x3.ifcx');
      captureStdout(); captureStderr();
      await convertCommand([ifc4x3Out, '--schema', 'IFC5', '--out', backFrom4x3, '--json']);
      expect(JSON.parse(await readFile(backFrom4x3, 'utf-8'))).toEqual(nativeDoc);
    });
  });

  describe('--ifcx-mode', () => {
    const catalog = new URL('../../../../tests/vectors/ifcx-param/catalog-products.ifcx', import.meta.url);
    async function convert(...flags: string[]): Promise<{ text: string; report: { warnings: string[]; sourceSchema: string; targetSchema: string; fileSize: number }; out: string; dir: string }> {
      captureStdout();
      captureStderr();
      const { dir } = await makeInput();
      const src = join(dir, 'catalog.ifcx');
      const out = join(dir, 'out.ifc');
      await writeFile(src, await readFile(catalog));
      await convertCommand([...flags, src, '--out', out, '--json']);
      return { text: await readFile(out, 'utf-8'), report: JSON.parse(stdoutBuf), out, dir };
    }

    it('embeds the IFCX document unless told otherwise, so that it can be restored', async () => {
      const { text, out, dir } = await convert('--schema', 'IFC4');
      expect(text).toContain('IfcLite_IfcxDocument');
      expect((await convert('--schema', 'IFC4', '--ifcx-mode', 'embed')).text).toContain('IfcLite_IfcxDocument');
      const back = join(dir, 'back.ifcx');
      await convertCommand([out, '--schema', 'IFC5', '--out', back, '--json']);
      expect(JSON.parse(await readFile(back, 'utf-8'))).toEqual(JSON.parse(await readFile(catalog, 'utf-8')));
    });

    it.each([
      ['IFC4', ['--ifcx-mode', 'products']],
      ['IFC4X3', ['--ifcx-mode=products']],
    ])('writes product types, occurrences and ports as %s', async (schema, flags) => {
      const { text, report } = await convert('--schema', schema, ...flags);
      expect(text).toContain(schema === 'IFC4' ? "FILE_SCHEMA(('IFC4'))" : "FILE_SCHEMA(('IFC4X3_ADD2'))");
      expect(text.match(/=IFC(?:SANITARYTERMINAL|PIPEFITTING)TYPE\(/g)).toHaveLength(3);
      expect(text.match(/=IFC(?:SANITARYTERMINAL|PIPEFITTING)\(/g)).toHaveLength(4);
      expect(text.match(/=IFCDISTRIBUTIONPORT\(/g)).toHaveLength(14);
      expect(text).not.toContain('IfcLite_IfcxDocument');
      expect(report).toMatchObject({ sourceSchema: 'IFC5', targetSchema: schema, fileSize: Buffer.byteLength(text), warnings: [] });
    });

    it.each(['IFC4', 'IFC4X3'])('writes evaluated solids only on request in %s', async schema => {
      const flags = ['--schema', schema, '--ifcx-mode', 'products'];
      const solids = schema === 'IFC4' ? ['--ifcx-geometry', 'solids'] : ['--ifcx-geometry=solids'];
      const { text, report } = await convert(...flags, ...solids);
      // Two basin types with an outlet and two clearances each, plus the elbow.
      expect(text.match(/=IFCEXTRUDEDAREASOLID\(/g)).toHaveLength(8);
      expect(text.match(/=IFCREVOLVEDAREASOLID\(/g)).toHaveLength(1);
      expect(text).not.toContain('=IFCTRIANGULATEDFACESET(');
      expect(text.match(/=IFCDISTRIBUTIONPORT\(/g)).toHaveLength(14);
      expect(report.warnings).toEqual([]);
      const stored = await convert(...flags, '--ifcx-geometry=stored');
      expect(stored.text).toBe((await convert(...flags)).text);
      expect(stored.text.match(/=IFCTRIANGULATEDFACESET\(/g)).toHaveLength(7);
    });

    // A checksum failure used to leave a partial product export looking successful (#14357).
    async function productFixture() {
      const document = JSON.parse(await readFile(catalog, 'utf8')) as IfcxFile;
      const owner = document.data.find(node => node.attributes?.['ifcxparam::derived'] && node.children?.Body)!;
      const body = document.data.find(node => node.path === owner.children!.Body)!;
      const mesh = body.attributes!['usd::usdgeom::mesh'] as { points: number[][] };
      const derived = owner.attributes!['ifcxparam::derived'] as Record<string, unknown>;
      return { document, owner, body, mesh, derived };
    }

    it.each([
      ['IFC4', [], true, false],
      ['IFC4X3', ['--json'], false, false],
      ['IFC4', ['--ifcx-geometry', 'solids'], true, false],
      ['IFC4', ['--json'], false, true],
    ] as const)('refuses a changed shape in %s products %j', async (schema, options, existing, markerOnly) => {
      captureStdout();
      captureStderr();
      const { dir, src } = await makeInput();
      const out = join(dir, 'converted.ifc');
      const { document, owner, mesh } = await productFixture();
      if (markerOnly) delete owner.attributes!['ifcxparam::derived'];
      mesh.points[0]![0] = 42;
      await writeFile(src, JSON.stringify(document));
      if (existing) await writeFile(out, 'previous export');
      vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`exit ${code}`); });
      await expect(convertCommand([src, '--schema', schema, '--ifcx-mode', 'products', ...options, '--out', out])).rejects.toThrow('exit 1');
      expect(stderrBuf).toMatch(/checksum mismatch/i);
      expect(stderrBuf).toContain(owner.path);
      expect(stderrBuf).toContain('Body');
      expect(stderrBuf).toMatch(/regenerate/i);
      expect(stdoutBuf).toBe('');
      if (existing) expect(await readFile(out, 'utf8')).toBe('previous export');
      else await expect(stat(out)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('keeps embedding a changed shape and passing the original IFCX through', async () => {
      const { dir, src } = await makeInput();
      const out = join(dir, 'converted.ifc');
      const { document, mesh } = await productFixture();
      mesh.points[0]![0] = 42;
      const bytes = JSON.stringify(document);
      await writeFile(src, bytes);
      captureStdout();
      captureStderr();
      await convertCommand([src, '--schema', 'IFC4', '--out', out]);
      expect(await readFile(out, 'utf8')).toContain('IfcLite_IfcxDocument');
      await convertCommand([src, '--schema', 'IFC5', '--out', out]);
      expect(await readFile(out, 'utf8')).toBe(bytes);
    });

    it.each(['missing node', 'missing edge'])('refuses a recorded shape with a %s', async reason => {
      captureStdout();
      captureStderr();
      const { dir, src } = await makeInput();
      const out = join(dir, 'converted.ifc');
      const { document, owner, body } = await productFixture();
      if (reason === 'missing node') document.data = document.data.filter(node => node !== body);
      else delete owner.children!.Body;
      await writeFile(src, JSON.stringify(document));
      if (reason === 'missing edge') await writeFile(out, 'previous export');
      vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`exit ${code}`); });
      await expect(convertCommand([src, '--schema', 'IFC4X3', '--ifcx-mode', 'products', '--json', '--out', out])).rejects.toThrow('exit 1');
      expect(stderrBuf).toContain(owner.path);
      expect(stderrBuf).toMatch(/Body is missing/);
      expect(stdoutBuf).toBe('');
      if (reason === 'missing edge') expect(await readFile(out, 'utf8')).toBe('previous export');
      else await expect(stat(out)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('refuses a stored shape whose content path disagrees with its digest', async () => {
      captureStdout();
      captureStderr();
      const { dir, src } = await makeInput();
      const out = join(dir, 'converted.ifc');
      const { document, owner, body } = await productFixture();
      const previous = body.path;
      body.path = 'elsewhere';
      for (const node of document.data) {
        if (node.children?.Body === previous) node.children.Body = 'elsewhere';
      }
      await writeFile(src, JSON.stringify(document));
      vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`exit ${code}`); });
      await expect(convertCommand([src, '--schema', 'IFC4', '--ifcx-mode', 'products', '--json', '--out', out])).rejects.toThrow('exit 1');
      expect(stderrBuf).toMatch(/content path mismatch/i);
      expect(stderrBuf).not.toMatch(/checksum mismatch/i);
      expect(stderrBuf).toContain(owner.path);
      expect(stderrBuf).toContain('Body');
      expect(stderrBuf).toMatch(/regenerate/i);
      expect(stdoutBuf).toBe('');
      await expect(stat(out)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it.each([
      ['missing ifcxparam::baked attribute', (body: IfcxFile['data'][number]) => { delete body.attributes!['ifcxparam::baked']; }, /Stored shape bake marker is missing/, /bake marker is invalid/i, false],
      ['null ifcxparam::baked attribute', (body: IfcxFile['data'][number]) => { body.attributes!['ifcxparam::baked'] = null; }, /Stored shape bake marker is invalid/, /missing/i, false],
      ['empty ifcxparam::baked string', (body: IfcxFile['data'][number]) => { body.attributes!['ifcxparam::baked'] = ''; }, /Stored shape bake marker is invalid/, /missing/i, true],
      ['empty ifcxparam::baked.outputDigest', (body: IfcxFile['data'][number]) => { body.attributes!['ifcxparam::baked'] = { outputDigest: '' }; }, /Stored shape bake marker is invalid/, /missing/i, false],
      ['non-string ifcxparam::baked attribute', (body: IfcxFile['data'][number]) => { body.attributes!['ifcxparam::baked'] = 42; }, /Stored shape bake marker is invalid/, /missing/i, true],
      ['non-string ifcxparam::baked.outputDigest', (body: IfcxFile['data'][number]) => { body.attributes!['ifcxparam::baked'] = { outputDigest: 42 }; }, /Stored shape bake marker is invalid/, /missing/i, false],
    ] as const)('refuses a recorded shape with %s', async (_, mutate, expectedError, unexpectedError, existing) => {
      captureStdout();
      captureStderr();
      const { dir, src } = await makeInput();
      const out = join(dir, 'converted.ifc');
      const { document, owner, body } = await productFixture();
      mutate(body);
      await writeFile(src, JSON.stringify(document));
      if (existing) await writeFile(out, 'previous export');
      vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`exit ${code}`); });
      await expect(convertCommand([src, '--schema', 'IFC4', '--ifcx-mode', 'products', '--json', '--out', out])).rejects.toThrow('exit 1');
      expect(stderrBuf).toMatch(expectedError);
      expect(stderrBuf).not.toMatch(unexpectedError);
      expect(stderrBuf).not.toMatch(/content path mismatch|checksum mismatch/i);
      expect(stderrBuf).toContain(owner.path);
      expect(stderrBuf).toContain('Body');
      expect(stderrBuf).toMatch(/regenerate/i);
      expect(stdoutBuf).toBe('');
      if (existing) expect(await readFile(out, 'utf8')).toBe('previous export');
      else await expect(stat(out)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it.each(['unverified', 'usable template omission'] as const)(
      'keeps a warning for %s without refusing the product export', async reason => {
        const { dir, src } = await makeInput();
        const out = join(dir, 'converted.ifc');
        const { document, owner, body } = await productFixture();
        const materialPath = body.inherits?.material;
        expect(materialPath).toEqual(expect.any(String));
        if (reason === 'unverified') {
          const material = document.data.find(node => node.path === materialPath)!;
          material.attributes = {
            ...material.attributes,
            'usd::xformop': { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [5, 0, 0, 1]] },
          };
        } else {
          document.data = document.data.filter(node => node.path !== materialPath);
        }
        await writeFile(src, JSON.stringify(document));
        captureStdout();
        captureStderr();
        await convertCommand([src, '--schema', 'IFC4', '--ifcx-mode', 'products', '--out', out, '--json']);
        const { warnings } = JSON.parse(stdoutBuf) as { warnings: string[] };
        expect(warnings).toContainEqual(expect.stringContaining(owner.path));
        expect(await readFile(out, 'utf8')).toContain('IFCPROJECT(');
      },
    );

    it.each(['no digest', 'unknown language', 'wrong ports digest'])(
      'keeps a warning for %s without refusing the product export', async reason => {
        const { dir, src } = await makeInput();
        const out = join(dir, 'converted.ifc');
        const { document, owner, derived } = await productFixture();
        if (reason === 'no digest') delete derived.outputDigest;
        if (reason === 'unknown language') derived.language = 'ifcx-param/99.0';
        if (reason === 'wrong ports digest') derived.portsDigest = `sha256-${'0'.repeat(64)}`;
        await writeFile(src, JSON.stringify(document));
        captureStdout();
        captureStderr();
        await convertCommand([src, '--schema', 'IFC4', '--ifcx-mode', 'products', '--out', out, '--json']);
        const { warnings } = JSON.parse(stdoutBuf) as { warnings: string[] };
        expect(warnings).toContainEqual(expect.stringContaining(owner.path));
        expect(await readFile(out, 'utf8')).toContain('IFCPROJECT(');
      },
    );

    it('reports the path of each occurrence whose ports lack a digest', async () => {
      captureStdout();
      captureStderr();
      const { dir, src } = await makeInput();
      const out = join(dir, 'out.ifc');
      const document = JSON.parse(await readFile(catalog, 'utf8')) as IfcxFile;
      const paths: string[] = [];
      for (const { attributes, path } of document.data) {
        const derived = attributes?.['ifcxparam::derived'] as { portsDigest?: string } | undefined;
        if (derived?.portsDigest) {
          paths.push(path);
          delete derived.portsDigest;
        }
      }
      await writeFile(src, JSON.stringify(document));
      await convertCommand([src, '--schema=IFC4', '--ifcx-mode=products', `--out=${out}`, '--json']);
      expect(await readFile(out, 'utf8')).not.toContain('=IFCDISTRIBUTIONPORT(');
      const { warnings } = JSON.parse(stdoutBuf) as { warnings: string[] };
      expect(warnings).toHaveLength(4);
      for (const path of paths) expect(warnings).toContainEqual(expect.stringContaining(`loss ${path}: The ports are left out`));
    });

    it('refuses an output linked to the input and leaves the IFCX bytes intact', async () => {
      captureStderr();
      const { dir, src } = await makeInput();
      const out = join(dir, 'linked.ifc');
      const original = await readFile(catalog);
      await writeFile(src, original);
      await link(src, out);
      await expect(convertCommand([src, '--ifcx-mode=products', '--schema=IFC4X3', `--out=${out}`])).rejects.toThrow();
      expect(stderrBuf).toContain('would overwrite the input file');
      expect(await readFile(src)).toEqual(original);
    });

    it.each([
      ['another mode after an equals sign', ['--schema', 'IFC4', '--ifcx-mode=both'], '--ifcx-mode must be embed or products'],
      ['nothing after an equals sign', ['--schema', 'IFC4', '--ifcx-mode='], '--ifcx-mode must be embed or products'],
      ['another mode', ['--schema', 'IFC4', '--ifcx-mode', 'both'], '--ifcx-mode must be embed or products'],
      ['no mode', ['--schema', 'IFC4', '--ifcx-mode'], '--ifcx-mode must be embed or products'],
      ['another geometry', ['--schema', 'IFC4', '--ifcx-mode', 'products', '--ifcx-geometry=meshes'], '--ifcx-geometry must be stored or solids'],
      ['no geometry', ['--schema', 'IFC4', '--ifcx-mode', 'products', '--ifcx-geometry'], '--ifcx-geometry must be stored or solids'],
      ['empty geometry', ['--schema=IFC4', '--ifcx-mode=products', '--ifcx-geometry='], '--ifcx-geometry must be stored or solids'],
      ['conflicting geometry', ['--schema=IFC4', '--ifcx-mode=products', '--ifcx-geometry=stored', '--ifcx-geometry', 'solids'], 'Pass --ifcx-geometry only once'],
      ['a geometry for the embedded document', ['--schema', 'IFC4', '--ifcx-geometry', 'solids'], '--ifcx-geometry needs --ifcx-mode products'],
      ['conflicting modes', ['--schema', 'IFC4', '--ifcx-mode=embed', '--ifcx-mode', 'products'], 'Pass --ifcx-mode only once'],
      ['IFC5 pass-through', ['--schema', 'IFC5', '--ifcx-mode=products'], '--ifcx-mode products writes IFC4 or IFC4X3'],
      ['an unsupported revision', ['--schema', 'IFC4X3_RC1', '--ifcx-mode=products'], '--ifcx-mode products writes IFC4 or IFC4X3'],
      ['a schema it cannot write', ['--schema', 'IFC2X3', '--ifcx-mode', 'products'], '--ifcx-mode products writes IFC4 or IFC4X3'],
    ])('rejects %s and writes nothing', async (_, flags, message) => {
      captureStderr();
      const { dir } = await makeInput();
      const src = join(dir, 'catalog.ifcx');
      await writeFile(src, await readFile(catalog));
      const out = join(dir, 'out.ifc');
      await expect(convertCommand([src, '--out', out, ...flags])).rejects.toThrow();
      expect(stderrBuf).toContain(message);
      await expect(stat(out)).rejects.toThrow();
    });

    it.each(['embed', 'products'])('refuses explicit %s mode on STEP without replacing the output', async mode => {
      captureStderr();
      const { dir, src } = await makeInput();
      const out = join(dir, 'existing.ifc');
      await writeFile(out, 'previous export');
      await expect(convertCommand([src, '--schema', 'IFC4', `--ifcx-mode=${mode}`, '--out', out])).rejects.toThrow();
      expect(stderrBuf).toContain('--ifcx-mode needs an IFCX file');
      expect(await readFile(out, 'utf8')).toBe('previous export');
    });

    it('rejects products before dispatching AGS input to its own writer', async () => {
      captureStderr();
      const { dir, src } = await makeInput();
      await writeFile(src, '"GROUP","PROJ"\n');
      const out = join(dir, 'out.ifc');
      await expect(convertCommand([src, '--out', out, '--schema=IFC4X3', '--ifcx-mode=products'])).rejects.toThrow();
      expect(stderrBuf).toContain('--ifcx-mode needs an IFCX file');
      await expect(stat(out)).rejects.toThrow();
    });

    it('leaves an existing output intact if the product writer rejects the project', async () => {
      captureStderr();
      const { dir } = await makeInput();
      const src = join(dir, 'empty.ifcx');
      const out = join(dir, 'out.ifc');
      await writeFile(src, '{"header":{"ifcxVersion":"ifcx_alpha"},"data":[]}');
      await writeFile(out, 'previous export');
      await expect(convertCommand([src, '--out', out, '--schema', 'IFC4', '--ifcx-mode', 'products'])).rejects.toThrow();
      expect(stderrBuf).toMatch(/Cannot convert .*IfcProject/);
      expect(await readFile(out, 'utf8')).toBe('previous export');
    });
  });
});
