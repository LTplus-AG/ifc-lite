/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite georef check` / `georef fix` end to end on `@ifc-lite/georef-check`'s
 * fixtures: the exit code follows --fail-on, `fix` writes only what the plan
 * marks ready, and its --json output (re-parsed here) carries the check of the
 * written file; the written file is read back again with `georef check --json`.
 */

import { copyFileSync, existsSync, readFileSync, writeFileSync, linkSync, symlinkSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import * as loader from '../loader.js';
import { describeReport } from './georef-doctor-format.js';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { GeorefCheckReport, GeorefFixPlan } from '@ifc-lite/sdk';
import { georefCommand } from './georef.js';

const FIXTURES = fileURLToPath(new URL('../../../georef-check/fixtures/', import.meta.url));
let dir: string;
let stdout: string;
let stderr: string;

class Exit extends Error {
  constructor(readonly code: number | undefined) { super(`exit ${code}`); }
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ifc-lite-cli-georef-doctor-'));
  for (const name of ['clean-lv95-mm', 'zone-prefix', 'lv03-numbers-in-lv95', 'scale-inverted', 'crs-only', 'double-site-placement', 'site-default-revit-boston']) {
    copyFileSync(join(FIXTURES, `${name}.ifc`), join(dir, `${name}.ifc`));
  }
});
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });
afterEach(() => { vi.restoreAllMocks(); process.exitCode = undefined; });

/** Run `ifc-lite georef ...`; the exit code from process.exit (fatal) or process.exitCode. */
async function run(args: string[]): Promise<number> {
  stdout = '';
  stderr = '';
  process.exitCode = undefined;
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { stdout += String(chunk); return true; });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { stderr += String(chunk); return true; });
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Exit(code); }) as never);
  try {
    await georefCommand(args);
  } catch (err) {
    if (err instanceof Exit) return err.code ?? 0;
    throw err;
  } finally {
    vi.restoreAllMocks();
  }
  return Number(process.exitCode ?? 0);
}

const p = (name: string) => join(dir, name);
const json = <T>() => JSON.parse(stdout) as T;
type CheckJson = { report: GeorefCheckReport; plan: GeorefFixPlan };
type FixJson = CheckJson & { output: string | null; applied: string[]; after?: CheckJson };
const codes = (r: { findings: Array<{ code: string }> }) => r.findings.map((f) => f.code);

describe('ifc-lite georef check', () => {
  it('a correct model: no findings, exit 0', async () => {
    expect(await run(['check', p('clean-lv95-mm.ifc'), '--json'])).toBe(0);
    expect(codes(json<CheckJson>().report)).toEqual([]);
  });

  it('exit 1 on an error finding; --fail-on chooses the threshold', async () => {
    expect(await run(['check', p('zone-prefix.ifc')])).toBe(1);
    expect(stdout).toContain('EASTING_ZONE_PREFIX');
    expect(stdout).toContain('EASTING_ZONE_PREFIX.1  [will apply]');
    expect(await run(['check', p('zone-prefix.ifc'), '--fail-on', 'none'])).toBe(0);
    // Warnings only: exit 0 by default, 1 with --fail-on warning.
    expect(await run(['check', p('site-default-revit-boston.ifc')])).toBe(0);
    expect(await run(['check', p('site-default-revit-boston.ifc'), '--fail-on', 'warning'])).toBe(1);
  });

  it('names the flag that supplies a missing value, and lists manual fixes as manual', async () => {
    await run(['check', p('crs-only.ifc')]);
    expect(stdout).toContain('supply: --value MapConversion.Eastings=<value>');
    await run(['check', p('double-site-placement.ifc')]);
    expect(stdout).toContain('MAP_POSITION_APPLIED_TWICE.1  [manual]');
    expect(stdout).toContain('MAP_POSITION_APPLIED_TWICE.2  [not applied: review]');
    expect(stdout).toContain('to apply it yourself: ifc-lite georef update');
  });

  it('refuses fix-only flags without --fix', async () => {
    expect(await run(['check', p('zone-prefix.ifc'), '--out', p('x.ifc')])).toBe(1);
    expect(stderr).toMatch(/belong to georef fix/);
  });
});

describe('ifc-lite georef fix', () => {
  it('refuses an --out that is the input file', async () => {
    expect(await run(['fix', p('zone-prefix.ifc'), '--out', p('zone-prefix.ifc')])).toBe(1);
    expect(stderr).toMatch(/never overwrites its input/);
  });

  it('zone prefix: applies the stripped Easting, writes --out, and the written file checks clean', async () => {
    expect(await run(['fix', p('zone-prefix.ifc'), '--out', p('zone-fixed.ifc'), '--json'])).toBe(0);
    const out = json<FixJson>();
    expect(out.applied).toEqual(['EASTING_ZONE_PREFIX.1']);
    expect(codes(out.after!.report)).toEqual([]);
    expect(await run(['check', p('zone-fixed.ifc'), '--json'])).toBe(0);
    expect(json<CheckJson>().report.facts.entities?.operation?.eastings).toBe(461_000);
  });

  it('scale slip and the IFC2X3 sets on IfcSite: fixed with no value; human output shows each change', async () => {
    expect(await run(['fix', p('scale-inverted.ifc'), '--out', p('scale-fixed.ifc')])).toBe(0);
    expect(stdout).toMatch(/MapConversion\.Scale: 1000 -> 0\.001/);
    expect(stdout).toContain('No findings.');
    expect(await run(['check', p('scale-fixed.ifc'), '--json'])).toBe(0);
    expect(codes(json<CheckJson>().report)).toEqual([]);

  });

  it('map conversion missing and LV03/LV95: fixed with the values only the user knows (check --fix)', async () => {
    expect(await run(['fix', p('crs-only.ifc'), '--out', p('crs-fixed.ifc'), '--json',
      '--value', 'MapConversion.Eastings=2600000', '--value', 'MapConversion.Northings=1199650', '--value', 'MapConversion.OrthogonalHeight=540'])).toBe(0);
    expect(codes(json<FixJson>().after!.report)).toEqual([]);

    expect(await run(['check', p('lv03-numbers-in-lv95.ifc'), '--fix', '--out', p('lv-fixed.ifc'), '--json',
      '--value', 'ProjectedCRS.Description=CH1903 / LV03', '--value', 'ProjectedCRS.GeodeticDatum=CH1903',
      '--value', 'ProjectedCRS.VerticalDatum=EPSG:5728', '--value', 'ProjectedCRS.MapUnit=METRE'])).toBe(0);
    const out = json<FixJson>();
    expect(out.applied).toEqual(['LV03_LV95_MIX.1']);
    expect(codes(out.after!.report)).toEqual([]);
    expect(await run(['check', p('lv-fixed.ifc'), '--json'])).toBe(0);
    expect(json<CheckJson>().report.facts.entities?.crs?.name).toBe('EPSG:21781');
  });

  it('applied twice, and a correct model: nothing applied, no file written', async () => {
    expect(await run(['fix', p('double-site-placement.ifc'), '--out', p('double-out.ifc')])).toBe(1);
    expect(stdout).toContain('Nothing the doctor can apply; no file written.');
    expect(existsSync(p('double-out.ifc'))).toBe(false);
    expect(await run(['fix', p('clean-lv95-mm.ifc'), '--out', p('clean-out.ifc'), '--json'])).toBe(0);
    expect(json<FixJson>()).toMatchObject({ applied: [], output: null });
    expect(existsSync(p('clean-out.ifc'))).toBe(false);
  });

  it('writes the independent PROJ position for Israel 1993 (#16114)', async () => {
    expect(await run(['set', p('site-default-revit-boston.ifc'), '--out', p('israel.ifc'), '--epsg', '2039',
      '--map-unit', 'METRE', '--eastings', '193412.215923', '--northings', '585981.701027', '--height', '0'])).toBe(0);
    expect(await run(['fix', p('israel.ifc'), '--out', p('israel-fixed.ifc'), '--json'])).toBe(0);
    const out = json<FixJson>();
    expect(out.applied).toContain('SITE_LOCATION_DEFAULT.1');
    expect(out.after?.report.facts.siteLocation?.latitude).toBeCloseTo(31.365373231416484, 6);
    expect(out.after?.report.facts.siteLocation?.longitude).toBeCloseTo(34.930693978872384, 6);
  });

  it('writes <= 5 m known error by default with a clear warning in text and --json (EPSG:26918 -> 4 m, EPSG:2398 -> 5 m)', async () => {
    for (const [slug, epsg, eastings, northings, metres] of [
      ['nad83', '26918', '583960', '4507380', 4],
      ['gk4', '2398', '4500124', '5747357', 5],
    ] as const) {
      const expectedNote = `This position can be about ${metres} m off. Check it before saving.`;
      const expectedWarning = `Warning: ${expectedNote}`;
      expect(await run(['set', p('site-default-revit-boston.ifc'), '--out', p(`${slug}.ifc`), '--epsg', epsg,
        '--map-unit', 'METRE', '--eastings', eastings, '--northings', northings, '--height', '0'])).toBe(0);
      expect(await run(['fix', p(`${slug}.ifc`), '--out', p(`${slug}-text-fixed.ifc`)])).toBe(0);
      expect(stdout).toContain(expectedWarning);
      expect(stdout).toContain('Applied SITE_LOCATION_DEFAULT.1');
      expect(existsSync(p(`${slug}-text-fixed.ifc`))).toBe(true);

      expect(await run(['fix', p(`${slug}.ifc`), '--out', p(`${slug}-json-fixed.ifc`), '--json'])).toBe(0);
      const out = json<FixJson & { notes: string[] }>();
      expect(existsSync(p(`${slug}-json-fixed.ifc`))).toBe(true);
      expect(out.applied).toContain('SITE_LOCATION_DEFAULT.1');
      expect(out.notes).toEqual([expectedWarning]);
      expect(out.plan.fixes.find(f => f.id === 'SITE_LOCATION_DEFAULT.1')?.reason).toContain(expectedWarning);
      expect(out.report.capabilities.crs[0]?.note).toBe(expectedNote);
      expect(out.after?.report.capabilities.crs[0]?.note).toBe(expectedNote);
    }
  });

  it('keeps effective WKT EPSG warning consistent in CLI --json when WKT overrides Name (EPSG:32618 -> WKT EPSG:26918)', async () => {
    const wkt26918 = 'PROJCRS["NAD83 / UTM zone 18N",BASEGEOGCRS["NAD83",DATUM["North American Datum 1983",'
      + 'ELLIPSOID["GRS 1980",6378137,298.257222101]]],CONVERSION["UTM zone 18N",METHOD["Transverse Mercator"],'
      + 'PARAMETER["Latitude of natural origin",0],PARAMETER["Longitude of natural origin",-75],'
      + 'PARAMETER["Scale factor at natural origin",0.9996],PARAMETER["False easting",500000],PARAMETER["False northing",0]],'
      + 'CS[Cartesian,2],AXIS["E",east],AXIS["N",north],LENGTHUNIT["metre",1],ID["EPSG",26918]]';
    const step = [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('wkt-override.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4X3_ADD2'));", 'ENDSEC;', 'DATA;',
      '#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#2=IFCUNITASSIGNMENT((#1));',
      '#3=IFCCARTESIANPOINT((0.,0.,0.));',
      '#4=IFCAXIS2PLACEMENT3D(#3,$,$);',
      "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);",
      "#6=IFCPROJECT('0proj0000000000000002',$,'P',$,$,$,$,(#5),#2);",
      '#7=IFCLOCALPLACEMENT($,#4);',
      "#8=IFCSITE('0site0000000000000002',$,'S',$,$,#7,$,$,.ELEMENT.,(42,21,30,240000),(-71,-3,-35,-280000),0.,$,$);",
      "#9=IFCRELAGGREGATES('0reag0000000000000002',$,$,$,#6,(#8));",
      "#10=IFCPROJECTEDCRS('EPSG:32618',$,$,$,$,$,#1);",
      `#11=IFCWELLKNOWNTEXT('${wkt26918}',#10);`,
      '#12=IFCMAPCONVERSION(#5,#10,583960.,4507380.,0.,1.,0.,1.);',
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');
    writeFileSync(p('wkt-override.ifc'), step);
    const expectedNote = 'This position can be about 4 m off. Check it before saving.';
    const expectedWarning = `Warning: ${expectedNote}`;
    expect(await run(['fix', p('wkt-override.ifc'), '--out', p('wkt-override-fixed.ifc'), '--json'])).toBe(0);
    const out = json<FixJson & { notes: string[] }>();
    expect(out.applied).toContain('SITE_LOCATION_DEFAULT.1');
    expect(out.notes).toEqual([expectedWarning]);
    expect(out.plan.fixes.find(f => f.id === 'SITE_LOCATION_DEFAULT.1')?.reason).toContain(expectedWarning);
    expect(out.plan.fixes.find(f => f.id === 'SITE_LOCATION_DEFAULT.1')?.reason).not.toContain("We don't know how exact");
    expect(out.report.capabilities.crs[0]?.note).toBe(expectedNote);
    expect(out.after?.report.capabilities.crs[0]?.note).toBe(expectedNote);
  });

  it('withholds unsupported WKT axes (west, quoted-comma west, northEast/northWest), writes quoted-comma east/north with 4 m warning, blocks out-of-area WKT override, and withholds unmapped compound CRS (EPSG:5707) by default', async () => {
    const nad83Wkt = (axesClause: string) =>
      'PROJCRS["NAD83 / UTM zone 18N",BASEGEOGCRS["NAD83",DATUM["North American Datum 1983",'
      + 'ELLIPSOID["GRS 1980",6378137,298.257222101]]],CONVERSION["UTM zone 18N",METHOD["Transverse Mercator"],'
      + 'PARAMETER["Latitude of natural origin",0],PARAMETER["Longitude of natural origin",-75],'
      + 'PARAMETER["Scale factor at natural origin",0.9996],PARAMETER["False easting",500000],PARAMETER["False northing",0]],'
      + `CS[Cartesian,2],${axesClause},LENGTHUNIT["metre",1],ID["EPSG",26918]]`;
    const wkt29849 = 'PROJCRS["Timbalai 1948 / UTM zone 49N",BASEGEOGCRS["Timbalai 1948",DATUM["Timbalai 1948",'
      + 'ELLIPSOID["Everest 1830",6377298.556,300.8017]]],CONVERSION["UTM zone 49N",METHOD["Transverse Mercator"],'
      + 'PARAMETER["Latitude of natural origin",0],PARAMETER["Longitude of natural origin",111],'
      + 'PARAMETER["Scale factor at natural origin",0.9996],PARAMETER["False easting",500000],PARAMETER["False northing",0]],'
      + 'CS[Cartesian,2],AXIS["E",east],AXIS["N",north],LENGTHUNIT["metre",1],ID["EPSG",29849]]';
    const ifcWithWkt = (name: string, crsName: string, wkt: string) => [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      `FILE_NAME('${name}','',(''),(''),'','','');`, "FILE_SCHEMA(('IFC4X3_ADD2'));", 'ENDSEC;', 'DATA;',
      '#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#2=IFCUNITASSIGNMENT((#1));',
      '#3=IFCCARTESIANPOINT((0.,0.,0.));',
      '#4=IFCAXIS2PLACEMENT3D(#3,$,$);',
      "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);",
      "#6=IFCPROJECT('0proj0000000000000006',$,'P',$,$,$,$,(#5),#2);",
      '#7=IFCLOCALPLACEMENT($,#4);',
      "#8=IFCSITE('0site0000000000000006',$,'S',$,$,#7,$,$,.ELEMENT.,(42,21,30,240000),(-71,-3,-35,-280000),0.,$,$);",
      "#9=IFCRELAGGREGATES('0reag0000000000000006',$,$,$,#6,(#8));",
      `#10=IFCPROJECTEDCRS('${crsName}',$,$,$,$,$,#1);`,
      `#11=IFCWELLKNOWNTEXT('${wkt}',#10);`,
      '#12=IFCMAPCONVERSION(#5,#10,583960.,4507380.,0.,1.,0.,1.);',
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');

    for (const [slug, axesClause] of [
      ['wkt-west', 'AXIS["W",west],AXIS["N",north]'],
      ['wkt-west-comma', 'AXIS["Westing, local (W)",west],AXIS["N",north]'],
      ['wkt-intercardinal', 'AXIS["NE",northEast],AXIS["NW",northWest]'],
    ] as const) {
      writeFileSync(p(`${slug}.ifc`), ifcWithWkt(`${slug}.ifc`, 'EPSG:26918', nad83Wkt(axesClause)));
      await run(['fix', p(`${slug}.ifc`), '--out', p(`${slug}-fixed.ifc`), '--json']);
      expect(json<FixJson>().applied).toEqual([]);
      expect(json<FixJson>().plan.fixes.find(f => f.id === 'SITE_LOCATION_DEFAULT.1')?.status).toBe('review');
      expect(existsSync(p(`${slug}-fixed.ifc`))).toBe(false);
    }

    writeFileSync(
      p('wkt-east-comma.ifc'),
      ifcWithWkt('wkt-east-comma.ifc', 'EPSG:26918', nad83Wkt('AXIS["Easting, local (E)",east],AXIS["Northing, local (N)",north]')),
    );
    expect(await run(['fix', p('wkt-east-comma.ifc'), '--out', p('wkt-east-comma-fixed.ifc'), '--json'])).toBe(0);
    const eastCommaOut = json<FixJson & { notes: string[] }>();
    expect(eastCommaOut.applied).toContain('SITE_LOCATION_DEFAULT.1');
    expect(eastCommaOut.notes).toEqual(['Warning: This position can be about 4 m off. Check it before saving.']);
    expect(existsSync(p('wkt-east-comma-fixed.ifc'))).toBe(true);

    writeFileSync(p('wkt-29849.ifc'), ifcWithWkt('wkt-29849.ifc', 'EPSG:32618', wkt29849));
    await run(['fix', p('wkt-29849.ifc'), '--out', p('wkt-29849-fixed.ifc'), '--json']);
    expect(json<FixJson>().applied).toEqual([]);
    expect(existsSync(p('wkt-29849-fixed.ifc'))).toBe(false);
    await run(['fix', p('wkt-29849.ifc'), '--out', p('wkt-29849-accepted.ifc'), '--accept-approximate-datum', '--json']);
    expect(json<FixJson>().applied).toEqual([]);
    expect(existsSync(p('wkt-29849-accepted.ifc'))).toBe(false);

    expect(await run(['set', p('site-default-revit-boston.ifc'), '--out', p('compound-5707.ifc'), '--epsg', '5707',
      '--map-unit', 'METRE', '--eastings', '600990', '--northings', '1127726', '--height', '0'])).toBe(0);
    await run(['fix', p('compound-5707.ifc'), '--out', p('compound-5707-default.ifc'), '--json']);
    expect(json<FixJson>().applied).toEqual([]);
    expect(existsSync(p('compound-5707-default.ifc'))).toBe(false);
    expect(await run(['fix', p('compound-5707.ifc'), '--out', p('compound-5707-accepted.ifc'), '--accept-approximate-datum', '--json'])).toBe(0);
    expect(json<FixJson>().applied).toContain('SITE_LOCATION_DEFAULT.1');
    expect(existsSync(p('compound-5707-accepted.ifc'))).toBe(true);
  });

  it('refuses partial compound unsupported axes & parenthesis WKT1 west, accepts parenthesis WKT1 east/north, enforces approximate-datum area of use, and preserves exact-datum behaviour', async () => {
    const nad83Wkt2 = (axesClause: string) =>
      'PROJCRS["NAD83 / UTM zone 18N",BASEGEOGCRS["NAD83",DATUM["North American Datum 1983",'
      + 'ELLIPSOID["GRS 1980",6378137,298.257222101]]],CONVERSION["UTM zone 18N",METHOD["Transverse Mercator"],'
      + 'PARAMETER["Latitude of natural origin",0],PARAMETER["Longitude of natural origin",-75],'
      + 'PARAMETER["Scale factor at natural origin",0.9996],PARAMETER["False easting",500000],PARAMETER["False northing",0]],'
      + `CS[Cartesian,2],${axesClause ? `${axesClause},` : ''}LENGTHUNIT["metre",1],ID["EPSG",26918]]`;
    const nad83Wkt1 = (axesClause: string, parens = false) => {
      const raw = 'PROJCS["NAD83 / UTM zone 18N",GEOGCS["NAD83",DATUM["North_American_Datum_1983",'
        + 'SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],'
        + 'PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-75],'
        + 'PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],'
        + `UNIT["metre",1],${axesClause ? `${axesClause},` : ''}AUTHORITY["EPSG","26918"]]`;
      return parens ? raw.replace(/\[/g, '(').replace(/\]/g, ')') : raw;
    };
    const wkt25832 = 'PROJCRS["ETRS89 / UTM zone 32N",BASEGEOGCRS["ETRS89",DATUM["European Terrestrial Reference System 1989",'
      + 'ELLIPSOID["GRS 1980",6378137,298.257222101]]],CONVERSION["UTM zone 32N",METHOD["Transverse Mercator"],'
      + 'PARAMETER["Latitude of natural origin",0],PARAMETER["Longitude of natural origin",9],'
      + 'PARAMETER["Scale factor at natural origin",0.9996],PARAMETER["False easting",500000],PARAMETER["False northing",0]],'
      + 'CS[Cartesian,2],AXIS["E",east],AXIS["N",north],LENGTHUNIT["metre",1],ID["EPSG",25832]]';
    const makeIfc = (name: string, crsName: string, e: string, n: string, wkt?: string) => [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      `FILE_NAME('${name}','',(''),(''),'','','');`, "FILE_SCHEMA(('IFC4X3_ADD2'));", 'ENDSEC;', 'DATA;',
      '#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#2=IFCUNITASSIGNMENT((#1));',
      '#3=IFCCARTESIANPOINT((0.,0.,0.));',
      '#4=IFCAXIS2PLACEMENT3D(#3,$,$);',
      "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);",
      "#6=IFCPROJECT('0proj0000000000000009',$,'P',$,$,$,$,(#5),#2);",
      '#7=IFCLOCALPLACEMENT($,#4);',
      "#8=IFCSITE('0site0000000000000009',$,'S',$,$,#7,$,$,.ELEMENT.,(42,21,30,240000),(-71,-3,-35,-280000),0.,$,$);",
      "#9=IFCRELAGGREGATES('0reag0000000000000009',$,$,$,#6,(#8));",
      `#10=IFCPROJECTEDCRS('${crsName}',$,$,$,$,$,#1);`,
      ...(wkt ? [`#11=IFCWELLKNOWNTEXT('${wkt}',#10);`] : []),
      `#12=IFCMAPCONVERSION(#5,#10,${e},${n},0.,1.,0.,1.);`,
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');

    // B6: refused partial compounds (WKT1/WKT2) and parenthesis-delimited WKT1 west/north
    for (const [slug, wkt] of [
      ['b6-wkt2-west', `COMPOUNDCRS["c",${nad83Wkt2('AXIS["W",west],AXIS["N",north]')},VERTCRS["NAVD88",VDATUM["NAVD88"],CS[vertical,1],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`],
      ['b6-wkt1-west', `COMPD_CS["c",${nad83Wkt1('AXIS["W",WEST],AXIS["N",NORTH]')},VERT_CS["NAVD88",VERT_DATUM["NAVD88",2005],UNIT["metre",1],AUTHORITY["EPSG","5703"]]]`],
      ['b6-wkt2-down', `COMPOUNDCRS["c",${nad83Wkt2('')},VERTCRS["Depth",VDATUM["NAVD88"],CS[vertical,1],AXIS["D",down],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`],
      ['b6-wkt1-down', `COMPD_CS["c",${nad83Wkt1('')},VERT_CS["Depth",VERT_DATUM["NAVD88",2005],UNIT["metre",1],AXIS["D",DOWN],AUTHORITY["EPSG","5703"]]]`],
      ['b6-paren-west', nad83Wkt1('AXIS["W",WEST],AXIS["N",NORTH]', true)],
    ] as const) {
      writeFileSync(p(`${slug}.ifc`), makeIfc(`${slug}.ifc`, 'EPSG:26918', '583960.', '4507380.', wkt));
      await run(['fix', p(`${slug}.ifc`), '--out', p(`${slug}-fixed.ifc`), '--json']);
      expect(json<FixJson>().applied).toEqual([]);
      expect(json<FixJson>().plan.fixes.find(f => f.id === 'SITE_LOCATION_DEFAULT.1')?.status).toBe('review');
      expect(existsSync(p(`${slug}-fixed.ifc`))).toBe(false);
    }

    // B6 positive: parenthesis-delimited WKT1 east/north writes with 4 m warning
    writeFileSync(p('b6-paren-east.ifc'), makeIfc('b6-paren-east.ifc', 'EPSG:26918', '583960.', '4507380.', nad83Wkt1('AXIS["E",EAST],AXIS["N",NORTH]', true)));
    expect(await run(['fix', p('b6-paren-east.ifc'), '--out', p('b6-paren-east-fixed.ifc'), '--json'])).toBe(0);
    const parenEast = json<FixJson & { notes: string[] }>();
    expect(parenEast.applied).toContain('SITE_LOCATION_DEFAULT.1');
    expect(parenEast.notes).toEqual(['Warning: This position can be about 4 m off. Check it before saving.']);
    expect(existsSync(p('b6-paren-east-fixed.ifc'))).toBe(true);

    // B8: WKT2 VERTICALCRS long-form synonym, BOUNDCRS-wrapped vertical CRS, and parenthesized COMPD_CS vertical down
    const boundVert = (vertKeyword: 'VERTCRS' | 'VERTICALCRS') =>
      `BOUNDCRS[SOURCECRS[${vertKeyword}["Depth",VDATUM["NAVD88"],CS[vertical,1],AXIS["Depth",down],LENGTHUNIT["metre",1],ID["EPSG",5703]]],`
      + 'TARGETCRS[VERTCRS["Ellipsoidal",VDATUM["WGS 84"],CS[vertical,1],AXIS["h",up],LENGTHUNIT["metre",1]]],'
      + 'ABRIDGEDTRANSFORMATION["Offset",METHOD["Vertical Offset"],PARAMETER["Vertical Offset",0,LENGTHUNIT["metre",1]]]]';
    for (const [slug, wkt] of [
      ['b8-verticalcrs-down-with-horiz', `COMPOUNDCRS["c",${nad83Wkt2('AXIS["E",east],AXIS["N",north]')},VERTICALCRS["Depth",VDATUM["NAVD88"],CS[vertical,1],AXIS["Depth",down],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`],
      ['b8-verticalcrs-down-no-horiz', `COMPOUNDCRS["c",${nad83Wkt2('')},VERTICALCRS["Depth",VDATUM["NAVD88"],CS[vertical,1],AXIS["Depth",down],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`],
      ['b8-bound-vertcrs-down', `COMPOUNDCRS["c",${nad83Wkt2('AXIS["E",east],AXIS["N",north]')},${boundVert('VERTCRS')}]`],
      ['b8-bound-verticalcrs-down', `COMPOUNDCRS["c",${nad83Wkt2('AXIS["E",east],AXIS["N",north]')},${boundVert('VERTICALCRS')}]`],
      ['b8-paren-compd-vert-down', `COMPD_CS("c",${nad83Wkt1('AXIS["E",EAST],AXIS["N",NORTH]', true)},VERT_CS("Depth",VERT_DATUM("NAVD88",2005),UNIT("metre",1),AXIS("Depth",DOWN),AUTHORITY("EPSG","5703")))`],
    ] as const) {
      writeFileSync(p(`${slug}.ifc`), makeIfc(`${slug}.ifc`, 'EPSG:26918', '583960.', '4507380.', wkt));
      await run(['fix', p(`${slug}.ifc`), '--out', p(`${slug}-fixed.ifc`), '--json']);
      expect(json<FixJson>().applied).toEqual([]);
      expect(json<FixJson>().plan.fixes.find(f => f.id === 'SITE_LOCATION_DEFAULT.1')?.status).toBe('review');
      expect(existsSync(p(`${slug}-fixed.ifc`))).toBe(false);
    }

    // B8 positive: VERTICALCRS with upward gravity-related height axis writes with 4 m warning
    writeFileSync(
      p('b8-verticalcrs-up.ifc'),
      makeIfc(
        'b8-verticalcrs-up.ifc',
        'EPSG:26918',
        '583960.',
        '4507380.',
        `COMPOUNDCRS["c",${nad83Wkt2('AXIS["E",east],AXIS["N",north]')},VERTICALCRS["NAVD88",VDATUM["NAVD88"],CS[vertical,1],AXIS["Gravity-related height",up],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`,
      ),
    );
    expect(await run(['fix', p('b8-verticalcrs-up.ifc'), '--out', p('b8-verticalcrs-up-fixed.ifc'), '--json'])).toBe(0);
    const vertUpOut = json<FixJson & { notes: string[] }>();
    expect(vertUpOut.applied).toContain('SITE_LOCATION_DEFAULT.1');
    expect(vertUpOut.notes).toEqual(['Warning: This position can be about 4 m off. Check it before saving.']);
    expect(existsSync(p('b8-verticalcrs-up-fixed.ifc'))).toBe(true);

    // B9: parenthesized WKT1 preserves explicit TOWGS84(...) identically to bracketed TOWGS84[...]
    const bracketTowgs = nad83Wkt1('AXIS["E",EAST],AXIS["N",NORTH]', false)
      .replace('SPHEROID["GRS 1980",6378137,298.257222101]]', 'SPHEROID["GRS 1980",6378137,298.257222101],TOWGS84[100,100,100,0,0,0,0]]');
    const parenTowgs = bracketTowgs.replace(/\[/g, '(').replace(/\]/g, ')');
    const towgsSiteLocs: Array<{ latitude?: number; longitude?: number }> = [];
    for (const [slug, wkt] of [
      ['b9-bracket-towgs84', bracketTowgs],
      ['b9-paren-towgs84', parenTowgs],
    ] as const) {
      writeFileSync(p(`${slug}.ifc`), makeIfc(`${slug}.ifc`, 'EPSG:26918', '583960.', '4507380.', wkt));
      expect(await run(['fix', p(`${slug}.ifc`), '--out', p(`${slug}-fixed.ifc`), '--json'])).toBe(0);
      const out = json<FixJson & { notes: string[] }>();
      expect(out.report.siteDerivation.datumShift).toBe('as-defined');
      expect(out.applied).toContain('SITE_LOCATION_DEFAULT.1');
      expect(out.notes).toEqual([]);
      expect(existsSync(p(`${slug}-fixed.ifc`))).toBe(true);
      towgsSiteLocs.push({
        latitude: out.after?.report.facts.siteLocation?.latitude,
        longitude: out.after?.report.facts.siteLocation?.longitude,
      });
    }
    expect(towgsSiteLocs[0]?.latitude).toBeCloseTo(40.7141465, 6);
    expect(towgsSiteLocs[0]?.longitude).toBeCloseTo(-74.0045249, 6);
    expect(towgsSiteLocs[1]).toEqual(towgsSiteLocs[0]);

    // B10: unsupported WKT axes are withheld even when datumShift is as-defined (horizontal BOUNDCRS,
    // explicit TOWGS84, COMPD_CS vertical DOWN, and WGS84 EPSG:32618) and cannot be overridden with --accept-approximate-datum.
    const boundHoriz = (axesClause: string) =>
      `BOUNDCRS[SOURCECRS[${nad83Wkt2(axesClause)}],`
      + 'TARGETCRS[GEOGCRS["WGS 84",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,298.257223563]],'
      + 'CS[ellipsoidal,2],AXIS["lat",north],AXIS["lon",east],ANGLEUNIT["degree",0.0174532925199433]]],'
      + 'ABRIDGEDTRANSFORMATION["Shift",METHOD["Geocentric translations (geog2D domain)",ID["EPSG",9603]],'
      + 'PARAMETER["X-axis translation",100,LENGTHUNIT["metre",1]],'
      + 'PARAMETER["Y-axis translation",100,LENGTHUNIT["metre",1]],'
      + 'PARAMETER["Z-axis translation",100,LENGTHUNIT["metre",1]]]]';
    const wkt32618West = 'PROJCRS["WGS 84 / UTM zone 18N",BASEGEOGCRS["WGS 84",DATUM["World Geodetic System 1984",'
      + 'ELLIPSOID["WGS 84",6378137,298.257223563]]],CONVERSION["UTM zone 18N",METHOD["Transverse Mercator"],'
      + 'PARAMETER["Latitude of natural origin",0],PARAMETER["Longitude of natural origin",-75],'
      + 'PARAMETER["Scale factor at natural origin",0.9996],PARAMETER["False easting",500000],PARAMETER["False northing",0]],'
      + 'CS[Cartesian,2],AXIS["W",west],AXIS["N",north],LENGTHUNIT["metre",1],ID["EPSG",32618]]';
    const bracketTowgsWest = bracketTowgs.replace('AXIS["E",EAST]', 'AXIS["W",WEST]');
    const parenTowgsWest = parenTowgs.replace('AXIS("E",EAST)', 'AXIS("W",WEST)');
    const bracketCompdTowgsDown = `COMPD_CS["c",${bracketTowgs},VERT_CS["Depth",VERT_DATUM["NAVD88",2005],UNIT["metre",1],AXIS["Depth",DOWN],AUTHORITY["EPSG","5703"]]]`;
    const parenCompdTowgsDown = `COMPD_CS("c",${parenTowgs},VERT_CS("Depth",VERT_DATUM("NAVD88",2005),UNIT("metre",1),AXIS("Depth",DOWN),AUTHORITY("EPSG","5703")))`;

    for (const [slug, crsName, wkt] of [
      ['b10-boundcrs-west', 'EPSG:26918', boundHoriz('AXIS["W",west],AXIS["N",north]')],
      ['b10-paren-towgs84-west', 'EPSG:26918', parenTowgsWest],
      ['b10-bracket-towgs84-west', 'EPSG:26918', bracketTowgsWest],
      ['b10-paren-compd-towgs84-down', 'EPSG:26918', parenCompdTowgsDown],
      ['b10-bracket-compd-towgs84-down', 'EPSG:26918', bracketCompdTowgsDown],
      ['b10-32618-west', 'EPSG:32618', wkt32618West],
    ] as const) {
      writeFileSync(p(`${slug}.ifc`), makeIfc(`${slug}.ifc`, crsName, '583960.', '4507380.', wkt));
      await run(['fix', p(`${slug}.ifc`), '--out', p(`${slug}-fixed.ifc`), '--json']);
      const defaultOut = json<FixJson>();
      expect(defaultOut.report.siteDerivation.datumShift).toBe('as-defined');
      expect(defaultOut.applied).toEqual([]);
      expect(defaultOut.plan.fixes.find(f => f.id === 'SITE_LOCATION_DEFAULT.1')?.status).toBe('review');
      expect(existsSync(p(`${slug}-fixed.ifc`))).toBe(false);

      await run(['fix', p(`${slug}.ifc`), '--out', p(`${slug}-accepted.ifc`), '--accept-approximate-datum', '--json']);
      const acceptedOut = json<FixJson>();
      expect(acceptedOut.applied).toEqual([]);
      expect(acceptedOut.plan.fixes.find(f => f.id === 'SITE_LOCATION_DEFAULT.1')?.status).toBe('review');
      expect(existsSync(p(`${slug}-accepted.ifc`))).toBe(false);
    }

    // B12: compound WKT with vertical DOWN whose horizontal WKT fails parseWkt (lowercase projection[,
    // no horizontal AUTHORITY) so resolveCrs falls back to Name EPSG (26918 or 32618) must write NO file
    // under both default and --accept-approximate-datum.
    const b12Compd26918Down = bracketCompdTowgsDown
      .replace(',AUTHORITY["EPSG","26918"]', '')
      .replace('PROJECTION[', 'projection[');
    const b12Compd32618Down = 'COMPD_CS["c",PROJCS["WGS 84 / UTM zone 18N",GEOGCS["WGS 84",'
      + 'DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],'
      + 'UNIT["degree",0.0174532925199433]],projection["Transverse_Mercator"],'
      + 'PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-75],'
      + 'PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],'
      + 'UNIT["metre",1],AXIS["E",EAST],AXIS["N",NORTH]],'
      + 'VERT_CS["Depth",VERT_DATUM["NAVD88",2005],UNIT["metre",1],AXIS["Depth",DOWN],AUTHORITY["EPSG","5703"]]]';
    for (const [slug, crsName, wkt, expectedDatumShift] of [
      ['b12-26918-compd-down-fallback', 'EPSG:26918', b12Compd26918Down, 'helmert-approximation'],
      ['b12-32618-compd-down-fallback', 'EPSG:32618', b12Compd32618Down, 'as-defined'],
    ] as const) {
      writeFileSync(p(`${slug}.ifc`), makeIfc(`${slug}.ifc`, crsName, '583960.', '4507380.', wkt));
      await run(['fix', p(`${slug}.ifc`), '--out', p(`${slug}-fixed.ifc`), '--json']);
      const defaultOut = json<FixJson>();
      expect(defaultOut.report.siteDerivation.datumShift).toBe(expectedDatumShift);
      expect(defaultOut.report.siteDerivation.blockedBy).toContainEqual(expect.objectContaining({
        reason: 'unavailable',
        detail: 'The WKT declares unsupported axis directions, so the site position cannot be derived.',
      }));
      expect(defaultOut.applied).toEqual([]);
      expect(defaultOut.plan.fixes.find(f => f.id === 'SITE_LOCATION_DEFAULT.1')?.status).toBe('review');
      expect(existsSync(p(`${slug}-fixed.ifc`))).toBe(false);

      await run(['fix', p(`${slug}.ifc`), '--out', p(`${slug}-accepted.ifc`), '--accept-approximate-datum', '--json']);
      const acceptedOut = json<FixJson>();
      expect(acceptedOut.applied).toEqual([]);
      expect(acceptedOut.plan.fixes.find(f => f.id === 'SITE_LOCATION_DEFAULT.1')?.status).toBe('review');
      expect(existsSync(p(`${slug}-accepted.ifc`))).toBe(false);
    }

    // B10 positive: horizontal BOUNDCRS with east/north axes + explicit translation writes exact as-defined coordinates
    writeFileSync(p('b10-boundcrs-east.ifc'), makeIfc('b10-boundcrs-east.ifc', 'EPSG:26918', '583960.', '4507380.', boundHoriz('AXIS["E",east],AXIS["N",north]')));
    expect(await run(['fix', p('b10-boundcrs-east.ifc'), '--out', p('b10-boundcrs-east-fixed.ifc'), '--json'])).toBe(0);
    const boundEastOut = json<FixJson & { notes: string[] }>();
    expect(boundEastOut.report.siteDerivation.datumShift).toBe('as-defined');
    expect(boundEastOut.applied).toContain('SITE_LOCATION_DEFAULT.1');
    expect(boundEastOut.notes).toEqual([]);
    expect(boundEastOut.after?.report.facts.siteLocation?.latitude).toBeCloseTo(40.7141465, 6);
    expect(boundEastOut.after?.report.facts.siteLocation?.longitude).toBeCloseTo(-74.0045249, 6);
    expect(existsSync(p('b10-boundcrs-east-fixed.ifc'))).toBe(true);

    // B7: out-of-area approximate datum (lat 7.60° vs EPSG:26918 south 28.28°) blocked non-overridably for direct, matching WKT, and WKT override
    for (const [slug, crsName, wkt] of [
      ['b7-direct-26918', 'EPSG:26918', undefined],
      ['b7-matching-26918', 'EPSG:26918', nad83Wkt2('AXIS["E",east],AXIS["N",north]')],
      ['b7-override-26918', 'EPSG:32618', nad83Wkt2('AXIS["E",east],AXIS["N",north]')],
    ] as const) {
      writeFileSync(p(`${slug}.ifc`), makeIfc(`${slug}.ifc`, crsName, '609919.6051', '840253.5966', wkt));
      await run(['fix', p(`${slug}.ifc`), '--out', p(`${slug}-accepted.ifc`), '--accept-approximate-datum', '--json']);
      const out = json<FixJson>();
      expect(out.applied).toEqual([]);
      expect(out.report.siteDerivation.blockedBy).toContainEqual(expect.objectContaining({ reason: 'implausible' }));
      expect(existsSync(p(`${slug}-accepted.ifc`))).toBe(false);
    }

    // B3: exact-datum Name EPSG:32632 + WKT EPSG:25832 at E 609919.6051, N 840253.5966 preserves as-defined ready/write behaviour
    writeFileSync(p('b3-exact-32632-25832.ifc'), makeIfc('b3-exact-32632-25832.ifc', 'EPSG:32632', '609919.6051', '840253.5966', wkt25832));
    expect(await run(['fix', p('b3-exact-32632-25832.ifc'), '--out', p('b3-exact-32632-25832-fixed.ifc'), '--json'])).toBe(0);
    const exactOut = json<FixJson>();
    expect(exactOut.report.siteDerivation.datumShift).toBe('as-defined');
    expect(exactOut.applied).toContain('SITE_LOCATION_DEFAULT.1');
    expect(existsSync(p('b3-exact-32632-25832-fixed.ifc'))).toBe(true);
  });

  it('stops on > 5 m (EPSG:26902 max 8 m, EPSG:5337 5.79 m, EPSG:2978 160.06 m), unknown error (EPSG:2044), and missing grids (EPSG:28992, EPSG:27700, EPSG:3068)', async () => {
    for (const [slug, epsg, eastings, northings, expected] of [
      ['alaska', '26902', '500272', '6746637', 'about 8 m off'],
      ['competing', '5337', '499838', '8888662', 'about 5.79 m off'],
      ['islands', '2978', '623616.103', '8988912.711', 'about 160.06 m off'],
      ['hanoi', '2044', '18507452', '1754768', "We don't know how exact this position is"],
      ['rdnew', '28992', '155000', '463000', 'about 1 m off'],
      ['osgb', '27700', '530000', '180000', 'about 2 m off'],
      ['berlin', '3068', '26386', '18114', 'about 2 m off'],
    ] as const) {
      expect(await run(['set', p('site-default-revit-boston.ifc'), '--out', p(`${slug}.ifc`), '--epsg', epsg,
        '--map-unit', 'METRE', '--eastings', eastings, '--northings', northings, '--height', '0'])).toBe(0);
      await run(['fix', p(`${slug}.ifc`), '--out', p(`${slug}-fixed.ifc`)]);
      expect(stdout).toContain(expected);
      expect(existsSync(p(`${slug}-fixed.ifc`))).toBe(false);
    }
    await run(['fix', p('islands.ifc'), '--out', p('islands-fixed.ifc'), '--accept-approximate-datum', '--json']);
    expect(json<FixJson>().applied).toContain('SITE_LOCATION_DEFAULT.1');
  });

  it('refuses unsupported operations (EPSG:2000, EPSG:9311) even with approximate shifts allowed (#16114)', async () => {
    for (const [slug, epsg, eastings, northings] of [
      ['offsets', '2000', '286871.689', '2014479.544'],
      ['sphere', '9311', '-2215235', '420644'],
    ] as const) {
      expect(await run(['set', p('site-default-revit-boston.ifc'), '--out', p(`${slug}.ifc`), '--epsg', epsg,
        '--map-unit', 'METRE', '--eastings', eastings, '--northings', northings, '--height', '0'])).toBe(0);
      await run(['fix', p(`${slug}.ifc`), '--out', p(`${slug}-fixed.ifc`), '--accept-approximate-datum', '--json']);
      const out = json<FixJson>();
      expect(out.report.capabilities.crs.find(crs => crs.epsg === Number(epsg))?.note).toBe("No map position: this coordinate system isn't supported.");
      expect(out.applied).not.toContain('SITE_LOCATION_DEFAULT.1');
      expect(existsSync(p(`${slug}-fixed.ifc`))).toBe(false);
    }
  });

  it('a tool-default site with a plausible map conversion: the site position is derived and written', async () => {
    expect(await run(['set', p('site-default-revit-boston.ifc'), '--out', p('boston-lv95.ifc'), '--epsg', '2056', '--map-unit', 'METRE',
      '--vertical-datum', 'EPSG:5728', '--eastings', '2600000', '--northings', '1199650', '--height', '540'])).toBe(0);
    expect(await run(['fix', p('boston-lv95.ifc'), '--out', p('boston-fixed.ifc'), '--json'])).toBe(0);
    const out = json<FixJson>();
    expect(out.applied).toContain('SITE_LOCATION_DEFAULT.1');
    expect(codes(out.after!.report)).not.toContain('SITE_LOCATION_DEFAULT');
    expect(readFileSync(p('boston-fixed.ifc'), 'utf8')).toMatch(/IFCSITE\([^;]*\(46,56,52,\d+\),\(7,26,19,\d+\),540\.,/);
  });

  it('--dry-run shows the plan and writes nothing; an unknown --apply id is refused', async () => {
    expect(await run(['fix', p('zone-prefix.ifc'), '--dry-run'])).toBe(1);
    expect(stdout).toContain('Dry run: 1 fix would apply; no file written.');
    expect(await run(['fix', p('zone-prefix.ifc'), '--out', p('z.ifc'), '--apply', 'NOPE.1'])).toBe(1);
    expect(stderr).toMatch(/Unknown fix id: NOPE\.1/);
  });
});

// PR #10537: reject corrupt exported site coordinates before replacing any output.
it('verifies site-only exported bytes before replacing the destination', async () => {
  await run(['set', p('site-default-revit-boston.ifc'), '--out', p('verify-source.ifc'), '--epsg', '2056', '--map-unit', 'METRE', '--eastings', '2600000', '--northings', '1199650', '--height', '540']);
  const context = await loader.createHeadlessContext(p('verify-source.ifc'));
  const unchanged = String(context.bim.export.ifc());
  vi.spyOn(context.bim.export, 'ifc').mockReturnValue(unchanged);
  vi.spyOn(loader, 'createHeadlessContext').mockResolvedValue(context);
  writeFileSync(p('verify-output.ifc'), 'existing destination');
  expect(await run(['fix', p('verify-source.ifc'), '--out', p('verify-output.ifc'), '--json'])).toBe(1);
  expect(readFileSync(p('verify-output.ifc'), 'utf8')).toBe('existing destination');
});

it.each(['hard', 'symbolic'])('refuses an output %s link to the input (#10537)', async (kind) => {
  const original = p(`alias-input-${kind}.ifc`);
  const output = p(`alias-output-${kind}.ifc`);
  copyFileSync(p('zone-prefix.ifc'), original);
  const before = readFileSync(original, 'utf8');
  if (kind === 'hard') linkSync(original, output); else symlinkSync(original, output);
  expect(await run(['fix', original, '--out', output])).toBe(1);
  expect(readFileSync(original, 'utf8')).toBe(before);
});

it('generated commands keep shell substitutions literal (#10537)', async () => {
  const { bim } = await loader.createHeadlessContext(p('double-site-placement.ifc'));
  const report = await bim.georef.check();
  const marker = p('unexpected-shell-write');
  const rendered = describeReport(`$(touch '${marker}').ifc`, report, bim.georef.planFixes(report));
  const command = rendered.split('\n').find((line) => line.includes('to apply it yourself: ifc-lite'))!.split('to apply it yourself: ')[1];
  execFileSync('/bin/sh', ['-c', command.replace(/^ifc-lite /, ': ')]);
  expect(existsSync(marker)).toBe(false);
});
