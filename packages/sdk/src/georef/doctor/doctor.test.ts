/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The georeferencing doctor end to end on `@ifc-lite/georef-check`'s
 * synthetic fixtures and real Revit exports, with the real EPSG catalogue
 * (`@ifc-lite/data`) and CRS engine (`@ifc-lite/geo`), offline:
 * check → plan → fix → export → re-parse → check again.
 */

import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCrsEngine, resolveCrs } from '@ifc-lite/geo';
import { deriveSitePosition } from './site-derivation.js';
import { openModel, type HeadlessModelSession } from '../../headless.js';
import type { GeorefCheckReport, GeorefFixPlanOptions, GeorefPlannedFix } from '../types.js';

const FIXTURES = new URL('../../../../georef-check/fixtures/', import.meta.url);
const REPO = new URL('../../../../../', import.meta.url);

async function open(bytes: Uint8Array): Promise<HeadlessModelSession> {
  return openModel(bytes, { disableWorkerScan: true });
}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`${name}.ifc`, FIXTURES)));
const codes = (r: GeorefCheckReport) => r.findings.map((f) => f.code);
const fix = (plan: { fixes: GeorefPlannedFix[] }, id: string) => plan.fixes.find((f) => f.id === id) as GeorefPlannedFix;

/** Fix, export, re-open the written bytes and check them: what a saved file says. */
async function fixAndRecheck(model: HeadlessModelSession, options: GeorefFixPlanOptions = {}) {
  const report = await model.bim.georef.check();
  const plan = model.bim.georef.planFixes(report, options);
  const result = model.bim.georef.fix(plan);
  const text = String(model.bim.export.ifc());
  const reopened = await open(new TextEncoder().encode(text));
  try {
    return { report, plan, result, text, after: await reopened.bim.georef.check() };
  } finally { reopened.close(); }
}

describe('the taught failure modes: check → fix where fixable → check again', () => {
  it('map conversion missing (a CRS, nothing placed in it): fixed once the user supplies the map position', async () => {
    const model = await open(fixture('crs-only'));
    try {
      const report = await model.bim.georef.check();
      const planned = fix(model.bim.georef.planFixes(report), 'CRS_WITHOUT_OPERATION.1');
      expect(planned.status).toBe('needs-value');
      expect(planned.needs?.map((n) => n.path)).toEqual(['MapConversion.Eastings', 'MapConversion.Northings', 'MapConversion.OrthogonalHeight']);
      const { result, after } = await fixAndRecheck(model, { values: { 'MapConversion.Eastings': 2_600_000, 'MapConversion.Northings': 1_199_650, 'MapConversion.OrthogonalHeight': 540 } });
      expect(result.applied).toEqual(['CRS_WITHOUT_OPERATION.1']);
      expect(codes(after)).toEqual([]);
      expect(after.level).toBe(50);
    } finally { model.close(); }
  });

  it('scale/unit slip: Scale set to the unit conversion, no value needed', async () => {
    const model = await open(fixture('scale-inverted'));
    try {
      const { report, result, after } = await fixAndRecheck(model);
      expect(codes(report)).toEqual(['SCALE_UNIT_MISMATCH']);
      expect(result.applied).toEqual(['SCALE_UNIT_MISMATCH.1']);
      expect(codes(after)).toEqual([]);
    } finally { model.close(); }
  });

  it('map position applied twice: nothing the doctor may apply (a placement edit, and a fix with a checker caveat)', async () => {
    const model = await open(fixture('double-site-placement'));
    try {
      const { plan, result, after } = await fixAndRecheck(model);
      expect(plan.fixes.map((f) => [f.id, f.status])).toEqual([['MAP_POSITION_APPLIED_TWICE.1', 'manual'], ['MAP_POSITION_APPLIED_TWICE.2', 'review']]);
      expect(result.applied).toEqual([]);
      expect(codes(after)).toEqual(['MAP_POSITION_APPLIED_TWICE']);
      // Choosing the caveated fix does not make it applicable.
      const chosen = model.bim.georef.planFixes(await model.bim.georef.check(), { choose: ['MAP_POSITION_APPLIED_TWICE.2'] });
      expect(fix(chosen, 'MAP_POSITION_APPLIED_TWICE.2').status).toBe('review');
    } finally { model.close(); }
  });

  it('zone prefix on the Easting: stripped; the zone-prefixed CRS is the alternative', async () => {
    const model = await open(fixture('zone-prefix'));
    try {
      const { plan, result, after } = await fixAndRecheck(model);
      expect(fix(plan, 'EASTING_ZONE_PREFIX.1').write).toEqual({ via: 'georef.update', input: { MapConversion: { Eastings: 461_000 } } });
      expect(fix(plan, 'EASTING_ZONE_PREFIX.2').alternativeTo).toBe('EASTING_ZONE_PREFIX.1');
      expect(result.applied).toEqual(['EASTING_ZONE_PREFIX.1']);
      expect(codes(after)).toEqual([]);
    } finally { model.close(); }
  });

  it('LV03 numbers declared as LV95: EPSG:21781, once the user restates the CRS fields that belonged to LV95', async () => {
    const model = await open(fixture('lv03-numbers-in-lv95'));
    try {
      const report = await model.bim.georef.check();
      const planned = fix(model.bim.georef.planFixes(report), 'LV03_LV95_MIX.1');
      expect(planned.status).toBe('needs-value');
      expect(planned.needs).toContainEqual({ path: 'ProjectedCRS.GeodeticDatum', current: 'CH1903+' });
      const { result, after, text } = await fixAndRecheck(model, {
        values: { 'ProjectedCRS.Description': 'CH1903 / LV03', 'ProjectedCRS.GeodeticDatum': 'CH1903', 'ProjectedCRS.VerticalDatum': 'EPSG:5728', 'ProjectedCRS.MapUnit': 'METRE' },
      });
      expect(result.applied).toEqual(['LV03_LV95_MIX.1']);
      expect(text).toMatch(/IFCPROJECTEDCRS\('EPSG:21781','CH1903 \/ LV03','CH1903','EPSG:5728'/);
      expect(codes(after)).toEqual([]);
    } finally { model.close(); }
  });
});

describe('a correct model', () => {
  // The export header's FILE_NAME carries a wall-clock timestamp, so two exports
  // a second apart differ by that alone: freeze Date for the byte comparison.
  afterEach(() => { vi.useRealTimers(); });

  it.each(['clean-lv95-mm', 'clean-ifc2x3-epset', 'control-terrain-epsg3006'])('%s: no finding, nothing to apply, the export unchanged by fix()', async (name) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-17T07:24:02Z') });
    const model = await open(fixture(name));
    try {
      const before = String(model.bim.export.ifc());
      const report = await model.bim.georef.check();
      expect(report.findings.filter((f) => f.severity !== 'info')).toEqual([]);
      const plan = model.bim.georef.planFixes(report);
      expect(plan.fixes.filter((f) => f.status === 'ready')).toEqual([]);
      expect(model.bim.georef.fix(plan)).toEqual({ applied: [], writes: [] });
      expect(String(model.bim.export.ifc())).toBe(before);
    } finally { model.close(); }
  });
});

describe('a tool-default site position', () => {
  const LV95 = { ProjectedCRS: { Name: 'EPSG:2056', MapUnit: 'METRE', VerticalDatum: 'EPSG:5728' }, MapConversion: { Eastings: 2_600_000, Northings: 1_199_650, OrthogonalHeight: 540 } };

  it('with a plausible map conversion: the site position is derived from it (and RefElevation, the vertical datum being stated)', async () => {
    const model = await open(fixture('site-default-revit-boston'));
    try {
      model.bim.georef.set(LV95);
      const report = await model.bim.georef.check();
      expect(report.includesSessionEdits).toBe(true);
      expect(codes(report)).toContain('SITE_LOCATION_DEFAULT');
      const planned = fix(model.bim.georef.planFixes(report), 'SITE_LOCATION_DEFAULT.1');
      expect(planned.status).toBe('ready');
      expect(planned.derived?.RefLatitude).toBeCloseTo(46.9479, 3);
      expect(planned.derived?.RefLongitude).toBeCloseTo(7.4386, 3);
      expect(planned.derived?.RefElevation).toBe(540); // project length unit: metre
      const { after } = await fixAndRecheck(model);
      expect(codes(after)).not.toContain('SITE_LOCATION_DEFAULT');
      expect(codes(after)).not.toContain('SITE_LOCATION_CONTRADICTS_OPERATION');
      expect(after.facts.siteLocation?.latitude).toBeCloseTo(46.9479345, 6);
    } finally { model.close(); }
  });

  it('without a map conversion: the user must supply it', async () => {
    const model = await open(fixture('site-default-revit-boston'));
    try {
      const planned = fix(model.bim.georef.planFixes(await model.bim.georef.check()), 'SITE_LOCATION_DEFAULT.1');
      expect(planned.status).toBe('needs-value');
      expect(planned.needs?.map((n) => n.path)).toEqual(['IfcSite.RefLatitude', 'IfcSite.RefLongitude']);
    } finally { model.close(); }
  });

  it('stops on a missing precision grid (RD New 1 m, OSGB36 2 m) even when known error is <= 5 m', async () => {
    for (const [epsg, eastings, northings, expectedLat] of [
      ['EPSG:28992', 155_000, 463_000, 52.155],
      ['EPSG:27700', 530_000, 180_000, 51.504],
    ] as const) {
      const model = await open(fixture('site-default-revit-boston'));
      try {
        model.bim.georef.set({ ProjectedCRS: { Name: epsg, MapUnit: 'METRE' }, MapConversion: { Eastings: eastings, Northings: northings, OrthogonalHeight: 0 } });
        const report = await model.bim.georef.check();
        expect(report.siteDerivation.datumShift).toBe('helmert-approximation');
        expect(report.siteDerivation.elevation).toBeUndefined(); // no VerticalDatum stated
        expect(fix(model.bim.georef.planFixes(report), 'SITE_LOCATION_DEFAULT.1').status).toBe('review');
        const accepted = fix(model.bim.georef.planFixes(report, { acceptApproximateDatum: true }), 'SITE_LOCATION_DEFAULT.1');
        expect(accepted.status).toBe('ready');
        expect(accepted.derived?.RefLatitude).toBeCloseTo(expectedLat, 2);
      } finally { model.close(); }
    }
  });

  it('writes <= 5 m known error with a clear warning when no grid is missing (EPSG:26918 -> 4 m, EPSG:2398 -> exact 5 m boundary)', async () => {
    for (const [epsg, eastings, northings, expectedWarning] of [
      ['EPSG:26918', 583_960, 4_507_380, 'Warning: This position can be about 4 m off. Check it before saving.'],
      ['EPSG:2398', 4_500_124, 5_747_357, 'Warning: This position can be about 5 m off. Check it before saving.'],
    ] as const) {
      const model = await open(fixture('site-default-revit-boston'));
      try {
        model.bim.georef.set({ ProjectedCRS: { Name: epsg, MapUnit: 'METRE' }, MapConversion: { Eastings: eastings, Northings: northings, OrthogonalHeight: 0 } });
        const { report, plan, result, after } = await fixAndRecheck(model);
        expect(report.siteDerivation.datumShift).toBe('helmert-approximation');
        expect(report.siteDerivation.blockedBy).toEqual([]);
        const planned = fix(plan, 'SITE_LOCATION_DEFAULT.1');
        expect(planned.status).toBe('ready');
        expect(planned.reason).toContain(expectedWarning);
        expect(result.applied).toContain('SITE_LOCATION_DEFAULT.1');
        expect(result.writes.find((w) => w.via === 'georef.site')?.notes).toEqual([expectedWarning]);
        expect(codes(after)).not.toContain('SITE_LOCATION_DEFAULT');
      } finally { model.close(); }
    }
  });

  it('stops above 5 m using max(sample, accuracy), for unknown error, stripped grids, and unshifted compound CRSs', async () => {
    for (const [epsg, eastings, northings, expectedText] of [
      ['EPSG:26902', 500_272, 6_746_637, 'about 8 m off'],
      ['EPSG:5337', 499_838, 8_888_662, 'about 5.79 m off'],
      ['EPSG:23033', 500_000, 5_000_000, 'about 7 m off'],
      ['EPSG:2978', 623_616.103, 8_988_912.711, 'about 160.06 m off'],
      ['EPSG:2044', 18_507_452, 1_754_768, "We don't know how exact this position is"],
      ['EPSG:3068', 26_386, 18_114, 'about 2 m off'],
      ['EPSG:5678', 4_500_456, 5_650_532, 'about 3 m off'],
      ['EPSG:22522', 500_054, 7_359_619, 'about 5 m off'],
      ['EPSG:6190', 155_854, 132_632, "We don't know how exact this position is. Check it before saving."],
      ['EPSG:7405', 359_025, 491_802, "We don't know how exact this position is. Check it before saving."],
      ['EPSG:9920', 304_969, 610_585, "We don't know how exact this position is. Check it before saving."],
    ] as const) {
      const model = await open(fixture('site-default-revit-boston'));
      try {
        model.bim.georef.set({ ProjectedCRS: { Name: epsg, MapUnit: 'METRE' }, MapConversion: { Eastings: eastings, Northings: northings, OrthogonalHeight: 0 } });
        const report = await model.bim.georef.check();
        const planned = fix(model.bim.georef.planFixes(report), 'SITE_LOCATION_DEFAULT.1');
        expect(planned.status).toBe('review');
        expect(planned.reason).toContain(expectedText);
      } finally { model.close(); }
    }
  });

  it('direct deriveSitePosition fails closed when placementExactCodes is omitted (stripped grids and <= 5 m Helmert)', async () => {
    for (const [code, eastings, northings] of [
      [3068, 26_386, 18_114],
      [5678, 4_500_456, 5_650_532],
      [22522, 500_054, 7_359_619],
      [26918, 583_960, 4_507_380],
    ] as const) {
      const model = await open(fixture('site-default-revit-boston'));
      try {
        model.bim.georef.set({ ProjectedCRS: { Name: `EPSG:${code}`, MapUnit: 'METRE' }, MapConversion: { Eastings: eastings, Northings: northings, OrthogonalHeight: 0 } });
        const report = await model.bim.georef.check();
        const transformer = await resolveCrs({ epsg: code });
        expect(transformer).toBeTruthy();
        const derived = deriveSitePosition(report.facts, report, { epsg: code }, new Map([[code, transformer!]]), { lookup: () => undefined });
        expect(derived.blockedBy).toContainEqual(expect.objectContaining({ reason: 'approximateDatum' }));
      } finally { model.close(); }
    }
  });

  it('stops offline when IFC4X3 WKT carries EPSG:28992 with west/north axes', async () => {
    const wkt = 'PROJCRS["RD New West",BASEGEOGCRS["Amersfoort",DATUM["Amersfoort",ELLIPSOID["Bessel 1841",6377397.155,299.1528128]]],'
      + 'CONVERSION["RD",METHOD["Oblique Stereographic"],PARAMETER["Latitude of natural origin",52.15616055555555],'
      + 'PARAMETER["Longitude of natural origin",5.38763888888889],PARAMETER["Scale factor at natural origin",0.9999079],'
      + 'PARAMETER["False easting",155000],PARAMETER["False northing",463000]],'
      + 'CS[Cartesian,2],AXIS["W",west],AXIS["N",north],LENGTHUNIT["metre",1],ID["EPSG",28992]]';
    const step = [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('rd-west.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4X3_ADD2'));", 'ENDSEC;', 'DATA;',
      '#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#2=IFCUNITASSIGNMENT((#1));',
      '#3=IFCCARTESIANPOINT((0.,0.,0.));',
      '#4=IFCAXIS2PLACEMENT3D(#3,$,$);',
      "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);",
      "#6=IFCPROJECT('0proj0000000000000001',$,'P',$,$,$,$,(#5),#2);",
      '#7=IFCLOCALPLACEMENT($,#4);',
      "#8=IFCSITE('0site0000000000000001',$,'S',$,$,#7,$,$,.ELEMENT.,(42,21,30,240000),(-71,-3,-35,-280000),0.,$,$);",
      "#9=IFCRELAGGREGATES('0reag0000000000000001',$,$,$,#6,(#8));",
      "#10=IFCPROJECTEDCRS('EPSG:28992',$,$,$,$,$,#1);",
      `#11=IFCWELLKNOWNTEXT('${wkt}',#10);`,
      '#12=IFCMAPCONVERSION(#5,#10,155000.,463000.,0.,1.,0.,1.);',
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');
    const model = await open(new TextEncoder().encode(step));
    try {
      const report = await model.bim.georef.check();
      expect(report.siteDerivation.datumShift).toBe('helmert-approximation');
      expect(report.siteDerivation.blockedBy).toContainEqual(expect.objectContaining({ reason: 'approximateDatum' }));
      expect(fix(model.bim.georef.planFixes(report), 'SITE_LOCATION_DEFAULT.1').status).toBe('review');
    } finally { model.close(); }
  });

  it('does not retry network or auto-write a Helmert fallback when --allow-network grid fetches fail with 503', async () => {
    const zeroGrid = new Uint8Array(1032);
    zeroGrid.set(Buffer.from(
      'TU0AKgAAAAgAEAEAAAMAAAABAAIAAAEBAAMAAAABAAIAAAECAAMAAAACACAAIAEDAAMAAAABAAEAAAEGAAMAAAABAAEAAAERAAQAAAABAAAD6AEVAAMAAAABAAIAAAEWAAQAAAABAAAAAgEXAAQAAAABAAAAIAEcAAMAAAABAAEAAAExAAIAAAALAAAAzgFSAAMAAAAAAAAAAAFTAAMAAAACAAMAA4MOAAwAAAADAAAA2oSCAAwAAAAGAAAA8oevAAMAAAAIAAABIgAAAABnZW90aWZmLmpzAABAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAEAAAAAAAAEBLAAAAAAAAAAAAAAAAAAAAAQABAAAAAQgAAAAAARDm',
      'base64',
    ));
    let attempts = 0;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      attempts += 1;
      if (attempts <= 2) return new Response('unavailable', { status: 503 });
      return new Response(zeroGrid, { status: 200 });
    });
    const model = await open(fixture('site-default-revit-boston'));
    try {
      model.bim.georef.set({ ProjectedCRS: { Name: 'EPSG:28992', MapUnit: 'METRE' }, MapConversion: { Eastings: 155_000, Northings: 463_000, OrthogonalHeight: 0 } });
      const report = await model.bim.georef.check({ allowNetwork: true });
      // Both attempts for RD New's grid failed with 503; the offline check must
      // never make a 3rd network attempt that would succeed and mask the Helmert fallback.
      expect(attempts).toBeLessThanOrEqual(2);
      expect(report.siteDerivation.datumShift).toBe('helmert-approximation');
      expect(report.siteDerivation.blockedBy).toContainEqual(expect.objectContaining({ reason: 'approximateDatum' }));
      expect(fix(model.bim.georef.planFixes(report), 'SITE_LOCATION_DEFAULT.1').status).toBe('review');
      // Verify the 3rd-attempt payload itself is a real grid that resolves as-defined when loaded.
      const probe = createCrsEngine({ loaders: { gridFile: async () => zeroGrid.buffer.slice(0) } });
      expect((await probe.resolveCrs({ epsg: 28992 }))?.datumShift).toBe('as-defined');
    } finally {
      fetchMock.mockRestore();
      model.close();
    }
  });

  it('uses the effective WKT EPSG consistently across report, plan, write notes, and recheck when WKT overrides Name', async () => {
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
    const expectedNote = 'This position can be about 4 m off. Check it before saving.';
    const model = await open(new TextEncoder().encode(step));
    try {
      const { report, plan, result, after } = await fixAndRecheck(model);
      expect(report.capabilities.crs[0]?.note).toBe(expectedNote);
      expect(report.siteDerivation.epsg).toBe(26918);
      const planned = fix(plan, 'SITE_LOCATION_DEFAULT.1');
      expect(planned.status).toBe('ready');
      expect(planned.reason).toContain(`Warning: ${expectedNote}`);
      expect(planned.reason).not.toContain("We don't know how exact");
      expect(result.writes.find((w) => w.via === 'georef.site')?.notes).toEqual([`Warning: ${expectedNote}`]);
      expect(after.capabilities.crs[0]?.note).toBe(expectedNote);
      expect(codes(after)).not.toContain('SITE_LOCATION_DEFAULT');
    } finally { model.close(); }
  });

  it('withholds derived site coordinates when WKT declares unsupported axes (west, quoted-comma west, northEast/northWest) and writes quoted-comma east/north with 4 m warning (EPSG:26918)', async () => {
    const nad83Wkt = (axesClause: string) =>
      'PROJCRS["NAD83 / UTM zone 18N",BASEGEOGCRS["NAD83",DATUM["North American Datum 1983",'
      + 'ELLIPSOID["GRS 1980",6378137,298.257222101]]],CONVERSION["UTM zone 18N",METHOD["Transverse Mercator"],'
      + 'PARAMETER["Latitude of natural origin",0],PARAMETER["Longitude of natural origin",-75],'
      + 'PARAMETER["Scale factor at natural origin",0.9996],PARAMETER["False easting",500000],PARAMETER["False northing",0]],'
      + `CS[Cartesian,2],${axesClause},LENGTHUNIT["metre",1],ID["EPSG",26918]]`;
    const makeStep = (fileName: string, wkt: string) => [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      `FILE_NAME('${fileName}','',(''),(''),'','','');`, "FILE_SCHEMA(('IFC4X3_ADD2'));", 'ENDSEC;', 'DATA;',
      '#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#2=IFCUNITASSIGNMENT((#1));',
      '#3=IFCCARTESIANPOINT((0.,0.,0.));',
      '#4=IFCAXIS2PLACEMENT3D(#3,$,$);',
      "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);",
      "#6=IFCPROJECT('0proj0000000000000004',$,'P',$,$,$,$,(#5),#2);",
      '#7=IFCLOCALPLACEMENT($,#4);',
      "#8=IFCSITE('0site0000000000000004',$,'S',$,$,#7,$,$,.ELEMENT.,(42,21,30,240000),(-71,-3,-35,-280000),0.,$,$);",
      "#9=IFCRELAGGREGATES('0reag0000000000000004',$,$,$,#6,(#8));",
      "#10=IFCPROJECTEDCRS('EPSG:26918',$,$,$,$,$,#1);",
      `#11=IFCWELLKNOWNTEXT('${wkt}',#10);`,
      '#12=IFCMAPCONVERSION(#5,#10,583960.,4507380.,0.,1.,0.,1.);',
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');

    for (const [fileName, axesClause] of [
      ['wkt-west-axis.ifc', 'AXIS["W",west],AXIS["N",north]'],
      ['wkt-west-comma.ifc', 'AXIS["Westing, local (W)",west],AXIS["N",north]'],
      ['wkt-intercardinal.ifc', 'AXIS["NE",northEast],AXIS["NW",northWest]'],
    ] as const) {
      const model = await open(new TextEncoder().encode(makeStep(fileName, nad83Wkt(axesClause))));
      try {
        const report = await model.bim.georef.check();
        const plan = model.bim.georef.planFixes(report);
        expect(fix(plan, 'SITE_LOCATION_DEFAULT.1').status).toBe('review');
        expect(model.bim.georef.fix(plan).applied).toEqual([]);
      } finally { model.close(); }
    }

    const expectedNote = 'This position can be about 4 m off. Check it before saving.';
    const goodModel = await open(new TextEncoder().encode(
      makeStep('wkt-east-comma.ifc', nad83Wkt('AXIS["Easting, local (E)",east],AXIS["Northing, local (N)",north]')),
    ));
    try {
      const { plan, result, after } = await fixAndRecheck(goodModel);
      const planned = fix(plan, 'SITE_LOCATION_DEFAULT.1');
      expect(planned.status).toBe('ready');
      expect(planned.reason).toContain(`Warning: ${expectedNote}`);
      expect(result.applied).toContain('SITE_LOCATION_DEFAULT.1');
      expect(result.writes.find((w) => w.via === 'georef.site')?.notes).toEqual([`Warning: ${expectedNote}`]);
      expect(codes(after)).not.toContain('SITE_LOCATION_DEFAULT');
    } finally { goodModel.close(); }

    // Partial compound WKT1/WKT2 and parenthesis-delimited WKT1 axis guards.
    const wkt1Proj = (axesClause: string, parens = false) => {
      const raw = 'PROJCS["NAD83 / UTM zone 18N",GEOGCS["NAD83",DATUM["North_American_Datum_1983",'
        + 'SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],'
        + 'PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-75],'
        + 'PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],'
        + `UNIT["metre",1],${axesClause ? `${axesClause},` : ''}AUTHORITY["EPSG","26918"]]`;
      return parens ? raw.replace(/\[/g, '(').replace(/\]/g, ')') : raw;
    };
    const wkt2NoAxis = nad83Wkt('').replace(',,', ',');
    for (const [fileName, wkt] of [
      ['wkt2-compound-west-no-vert-axis.ifc', `COMPOUNDCRS["c",${nad83Wkt('AXIS["W",west],AXIS["N",north]')},VERTCRS["NAVD88",VDATUM["NAVD88"],CS[vertical,1],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`],
      ['wkt1-compound-west-no-vert-axis.ifc', `COMPD_CS["c",${wkt1Proj('AXIS["W",WEST],AXIS["N",NORTH]')},VERT_CS["NAVD88",VERT_DATUM["NAVD88",2005],UNIT["metre",1],AUTHORITY["EPSG","5703"]]]`],
      ['wkt2-compound-no-horiz-vert-down.ifc', `COMPOUNDCRS["c",${wkt2NoAxis},VERTCRS["Depth",VDATUM["NAVD88"],CS[vertical,1],AXIS["D",down],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`],
      ['wkt1-compound-no-horiz-vert-down.ifc', `COMPD_CS["c",${wkt1Proj('')},VERT_CS["Depth",VERT_DATUM["NAVD88",2005],UNIT["metre",1],AXIS["D",DOWN],AUTHORITY["EPSG","5703"]]]`],
      ['wkt1-paren-west.ifc', wkt1Proj('AXIS["W",WEST],AXIS["N",NORTH]', true)],
    ] as const) {
      const model = await open(new TextEncoder().encode(makeStep(fileName, wkt)));
      try {
        const report = await model.bim.georef.check();
        const plan = model.bim.georef.planFixes(report);
        expect(fix(plan, 'SITE_LOCATION_DEFAULT.1').status).toBe('review');
        expect(model.bim.georef.fix(plan).applied).toEqual([]);
      } finally { model.close(); }
    }

    for (const [fileName, wkt] of [
      ['wkt1-paren-east.ifc', wkt1Proj('AXIS["E",EAST],AXIS["N",NORTH]', true)],
      ['wkt2-compound-east-no-vert-axis.ifc', `COMPOUNDCRS["c",${nad83Wkt('AXIS["E",east],AXIS["N",north]')},VERTCRS["NAVD88",VDATUM["NAVD88"],CS[vertical,1],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`],
      ['wkt2-compound-no-horiz-vert-up.ifc', `COMPOUNDCRS["c",${wkt2NoAxis},VERTCRS["NAVD88",VDATUM["NAVD88"],CS[vertical,1],AXIS["H",up],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`],
      ['wkt2-compound-verticalcrs-up.ifc', `COMPOUNDCRS["c",${nad83Wkt('AXIS["E",east],AXIS["N",north]')},VERTICALCRS["NAVD88",VDATUM["NAVD88"],CS[vertical,1],AXIS["Gravity-related height",up],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`],
    ] as const) {
      const model = await open(new TextEncoder().encode(makeStep(fileName, wkt)));
      try {
        const { plan, result, after } = await fixAndRecheck(model);
        const planned = fix(plan, 'SITE_LOCATION_DEFAULT.1');
        expect(planned.status).toBe('ready');
        expect(planned.reason).toContain(`Warning: ${expectedNote}`);
        expect(result.applied).toContain('SITE_LOCATION_DEFAULT.1');
        expect(codes(after)).not.toContain('SITE_LOCATION_DEFAULT');
      } finally { model.close(); }
    }

    // B8: WKT2 VERTICALCRS long-form synonym, BOUNDCRS-wrapped vertical CRS, and parenthesized COMPD_CS vertical down.
    const boundVert = (vertKeyword: 'VERTCRS' | 'VERTICALCRS') =>
      `BOUNDCRS[SOURCECRS[${vertKeyword}["Depth",VDATUM["NAVD88"],CS[vertical,1],AXIS["Depth",down],LENGTHUNIT["metre",1],ID["EPSG",5703]]],`
      + 'TARGETCRS[VERTCRS["Ellipsoidal",VDATUM["WGS 84"],CS[vertical,1],AXIS["h",up],LENGTHUNIT["metre",1]]],'
      + 'ABRIDGEDTRANSFORMATION["Offset",METHOD["Vertical Offset"],PARAMETER["Vertical Offset",0,LENGTHUNIT["metre",1]]]]';
    for (const [fileName, wkt] of [
      ['wkt2-compound-verticalcrs-down-with-horiz.ifc', `COMPOUNDCRS["c",${nad83Wkt('AXIS["E",east],AXIS["N",north]')},VERTICALCRS["Depth",VDATUM["NAVD88"],CS[vertical,1],AXIS["Depth",down],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`],
      ['wkt2-compound-verticalcrs-down-no-horiz.ifc', `COMPOUNDCRS["c",${wkt2NoAxis},VERTICALCRS["Depth",VDATUM["NAVD88"],CS[vertical,1],AXIS["Depth",down],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`],
      ['wkt2-compound-bound-vertcrs-down.ifc', `COMPOUNDCRS["c",${nad83Wkt('AXIS["E",east],AXIS["N",north]')},${boundVert('VERTCRS')}]`],
      ['wkt2-compound-bound-verticalcrs-down.ifc', `COMPOUNDCRS["c",${nad83Wkt('AXIS["E",east],AXIS["N",north]')},${boundVert('VERTICALCRS')}]`],
      ['wkt1-paren-compd-vert-down.ifc', `COMPD_CS("c",${wkt1Proj('AXIS["E",EAST],AXIS["N",NORTH]', true)},VERT_CS("Depth",VERT_DATUM("NAVD88",2005),UNIT("metre",1),AXIS("Depth",DOWN),AUTHORITY("EPSG","5703")))`],
    ] as const) {
      const model = await open(new TextEncoder().encode(makeStep(fileName, wkt)));
      try {
        const report = await model.bim.georef.check();
        const plan = model.bim.georef.planFixes(report);
        expect(fix(plan, 'SITE_LOCATION_DEFAULT.1').status).toBe('review');
        expect(model.bim.georef.fix(plan).applied).toEqual([]);
      } finally { model.close(); }
    }

    // B9: parenthesized WKT1 preserves explicit TOWGS84(...) with identical as-defined RefLatitude/RefLongitude.
    const bracketTowgs = wkt1Proj('AXIS["E",EAST],AXIS["N",NORTH]', false)
      .replace('SPHEROID["GRS 1980",6378137,298.257222101]]', 'SPHEROID["GRS 1980",6378137,298.257222101],TOWGS84[100,100,100,0,0,0,0]]');
    const parenTowgs = bracketTowgs.replace(/\[/g, '(').replace(/\]/g, ')');
    const towgsResults: Array<{ lat: number | undefined; lon: number | undefined }> = [];
    for (const [fileName, wkt] of [
      ['wkt1-bracket-towgs84.ifc', bracketTowgs],
      ['wkt1-paren-towgs84.ifc', parenTowgs],
    ] as const) {
      const model = await open(new TextEncoder().encode(makeStep(fileName, wkt)));
      try {
        const { report, plan, result, after } = await fixAndRecheck(model);
        expect(report.siteDerivation.datumShift).toBe('as-defined');
        expect(fix(plan, 'SITE_LOCATION_DEFAULT.1').status).toBe('ready');
        expect(result.applied).toContain('SITE_LOCATION_DEFAULT.1');
        expect(codes(after)).not.toContain('SITE_LOCATION_DEFAULT');
        towgsResults.push({
          lat: after.facts.siteLocation?.latitude,
          lon: after.facts.siteLocation?.longitude,
        });
      } finally { model.close(); }
    }
    expect(towgsResults[0]?.lat).toBeCloseTo(40.7141465, 6);
    expect(towgsResults[0]?.lon).toBeCloseTo(-74.0045249, 6);
    expect(towgsResults[1]).toEqual(towgsResults[0]);

    // B10: unsupported WKT axes are withheld even when datumShift is as-defined
    // (horizontal BOUNDCRS, explicit bracketed/parenthesized TOWGS84, COMPD_CS vertical DOWN, and WGS84 EPSG:32618)
    // and cannot be overridden with acceptApproximateDatum.
    const boundHoriz = (axesClause: string) =>
      `BOUNDCRS[SOURCECRS[${nad83Wkt(axesClause)}],`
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

    for (const [fileName, wkt, crsName] of [
      ['b10-boundcrs-west.ifc', boundHoriz('AXIS["W",west],AXIS["N",north]'), 'EPSG:26918'],
      ['b10-paren-towgs84-west.ifc', parenTowgsWest, 'EPSG:26918'],
      ['b10-bracket-towgs84-west.ifc', bracketTowgsWest, 'EPSG:26918'],
      ['b10-paren-compd-towgs84-down.ifc', parenCompdTowgsDown, 'EPSG:26918'],
      ['b10-bracket-compd-towgs84-down.ifc', bracketCompdTowgsDown, 'EPSG:26918'],
      ['b10-32618-west.ifc', wkt32618West, 'EPSG:32618'],
    ] as const) {
      const step = makeStep(fileName, wkt).replace("IFCPROJECTEDCRS('EPSG:26918'", `IFCPROJECTEDCRS('${crsName}'`);
      const model = await open(new TextEncoder().encode(step));
      try {
        const report = await model.bim.georef.check();
        expect(report.siteDerivation.datumShift).toBe('as-defined');
        expect(report.siteDerivation.blockedBy).toContainEqual(expect.objectContaining({
          reason: 'unavailable',
          detail: 'The WKT declares unsupported axis directions, so the site position cannot be derived.',
        }));
        const defaultPlan = model.bim.georef.planFixes(report);
        expect(fix(defaultPlan, 'SITE_LOCATION_DEFAULT.1').status).toBe('review');
        expect(model.bim.georef.fix(defaultPlan).applied).toEqual([]);
        const acceptedPlan = model.bim.georef.planFixes(report, { acceptApproximateDatum: true });
        expect(fix(acceptedPlan, 'SITE_LOCATION_DEFAULT.1').status).toBe('review');
        expect(model.bim.georef.fix(acceptedPlan).applied).toEqual([]);
      } finally { model.close(); }
    }

    // B12: compound WKT with vertical DOWN whose horizontal WKT fails parseWkt (lowercase projection[,
    // no horizontal AUTHORITY) so resolveCrs falls back to Name EPSG (26918 helmert or 32618 as-defined)
    // must still refuse as unsupported-axis (unavailable) under both default and acceptApproximateDatum.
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
    for (const [fileName, wkt, crsName, expectedDatumShift] of [
      ['b12-26918-compd-down-fallback.ifc', b12Compd26918Down, 'EPSG:26918', 'helmert-approximation'],
      ['b12-32618-compd-down-fallback.ifc', b12Compd32618Down, 'EPSG:32618', 'as-defined'],
    ] as const) {
      const step = makeStep(fileName, wkt).replace("IFCPROJECTEDCRS('EPSG:26918'", `IFCPROJECTEDCRS('${crsName}'`);
      const model = await open(new TextEncoder().encode(step));
      try {
        const report = await model.bim.georef.check();
        expect(report.siteDerivation.datumShift).toBe(expectedDatumShift);
        expect(report.siteDerivation.blockedBy).toContainEqual(expect.objectContaining({
          reason: 'unavailable',
          detail: 'The WKT declares unsupported axis directions, so the site position cannot be derived.',
        }));
        const defaultPlan = model.bim.georef.planFixes(report);
        expect(fix(defaultPlan, 'SITE_LOCATION_DEFAULT.1').status).toBe('review');
        expect(model.bim.georef.fix(defaultPlan).applied).toEqual([]);
        const acceptedPlan = model.bim.georef.planFixes(report, { acceptApproximateDatum: true });
        expect(fix(acceptedPlan, 'SITE_LOCATION_DEFAULT.1').status).toBe('review');
        expect(model.bim.georef.fix(acceptedPlan).applied).toEqual([]);
      } finally { model.close(); }
    }

    // B10 positive control: horizontal BOUNDCRS with east/north axes + explicit translation stays ready and writes exact coordinates.
    const boundEastModel = await open(new TextEncoder().encode(makeStep('b10-boundcrs-east.ifc', boundHoriz('AXIS["E",east],AXIS["N",north]'))));
    try {
      const { report, plan, result, after } = await fixAndRecheck(boundEastModel);
      expect(report.siteDerivation.datumShift).toBe('as-defined');
      expect(report.siteDerivation.blockedBy).toEqual([]);
      expect(fix(plan, 'SITE_LOCATION_DEFAULT.1').status).toBe('ready');
      expect(result.applied).toContain('SITE_LOCATION_DEFAULT.1');
      expect(codes(after)).not.toContain('SITE_LOCATION_DEFAULT');
      expect(after.facts.siteLocation?.latitude).toBeCloseTo(40.7141465, 6);
      expect(after.facts.siteLocation?.longitude).toBeCloseTo(-74.0045249, 6);
    } finally { boundEastModel.close(); }
  });

  it('enforces catalogue area of use on all approximate-datum placements (direct, matching WKT, WKT override) while preserving exact-datum (as-defined) behaviour', async () => {
    const wkt26918 = 'PROJCRS["NAD83 / UTM zone 18N",BASEGEOGCRS["NAD83",DATUM["North American Datum 1983",'
      + 'ELLIPSOID["GRS 1980",6378137,298.257222101]]],CONVERSION["UTM zone 18N",METHOD["Transverse Mercator"],'
      + 'PARAMETER["Latitude of natural origin",0],PARAMETER["Longitude of natural origin",-75],'
      + 'PARAMETER["Scale factor at natural origin",0.9996],PARAMETER["False easting",500000],PARAMETER["False northing",0]],'
      + 'CS[Cartesian,2],AXIS["E",east],AXIS["N",north],LENGTHUNIT["metre",1],ID["EPSG",26918]]';
    const wkt25832 = 'PROJCRS["ETRS89 / UTM zone 32N",BASEGEOGCRS["ETRS89",DATUM["European Terrestrial Reference System 1989",'
      + 'ELLIPSOID["GRS 1980",6378137,298.257222101]]],CONVERSION["UTM zone 32N",METHOD["Transverse Mercator"],'
      + 'PARAMETER["Latitude of natural origin",0],PARAMETER["Longitude of natural origin",9],'
      + 'PARAMETER["Scale factor at natural origin",0.9996],PARAMETER["False easting",500000],PARAMETER["False northing",0]],'
      + 'CS[Cartesian,2],AXIS["E",east],AXIS["N",north],LENGTHUNIT["metre",1],ID["EPSG",25832]]';
    const makeStep = (fileName: string, crsName: string, wkt?: string) => [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      `FILE_NAME('${fileName}','',(''),(''),'','','');`, "FILE_SCHEMA(('IFC4X3_ADD2'));", 'ENDSEC;', 'DATA;',
      '#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#2=IFCUNITASSIGNMENT((#1));',
      '#3=IFCCARTESIANPOINT((0.,0.,0.));',
      '#4=IFCAXIS2PLACEMENT3D(#3,$,$);',
      "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);",
      "#6=IFCPROJECT('0proj0000000000000008',$,'P',$,$,$,$,(#5),#2);",
      '#7=IFCLOCALPLACEMENT($,#4);',
      "#8=IFCSITE('0site0000000000000008',$,'S',$,$,#7,$,$,.ELEMENT.,(42,21,30,240000),(-71,-3,-35,-280000),0.,$,$);",
      "#9=IFCRELAGGREGATES('0reag0000000000000008',$,$,$,#6,(#8));",
      `#10=IFCPROJECTEDCRS('${crsName}',$,$,$,$,$,#1);`,
      ...(wkt ? [`#11=IFCWELLKNOWNTEXT('${wkt}',#10);`] : []),
      '#12=IFCMAPCONVERSION(#5,#10,609919.6051,840253.5966,0.,1.,0.,1.);',
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');

    // E 609919.6051, N 840253.5966 -> lat 7.60° (>20° south of EPSG:26918's 28.28° southern limit).
    for (const [fileName, crsName, wkt] of [
      ['direct-26918-low-lat.ifc', 'EPSG:26918', undefined],
      ['matching-wkt-26918-low-lat.ifc', 'EPSG:26918', wkt26918],
      ['override-wkt-26918-low-lat.ifc', 'EPSG:32618', wkt26918],
    ] as const) {
      const model = await open(new TextEncoder().encode(makeStep(fileName, crsName, wkt)));
      try {
        const report = await model.bim.georef.check();
        expect(report.siteDerivation.epsg).toBe(26918);
        expect(report.siteDerivation.blockedBy).toContainEqual(expect.objectContaining({ reason: 'implausible' }));
        const acceptedPlan = model.bim.georef.planFixes(report, { acceptApproximateDatum: true });
        expect(fix(acceptedPlan, 'SITE_LOCATION_DEFAULT.1').status).toBe('review');
        expect(model.bim.georef.fix(acceptedPlan).applied).toEqual([]);
      } finally { model.close(); }
    }

    // Exact-datum (as-defined) Name EPSG:32632 + WKT EPSG:25832 preserves existing behaviour unchanged.
    const exactModel = await open(new TextEncoder().encode(makeStep('exact-32632-wkt-25832.ifc', 'EPSG:32632', wkt25832)));
    try {
      const { report, plan, result, after } = await fixAndRecheck(exactModel);
      expect(report.siteDerivation.datumShift).toBe('as-defined');
      expect(report.siteDerivation.epsg).toBe(25832);
      expect(report.siteDerivation.blockedBy).toEqual([]);
      expect(fix(plan, 'SITE_LOCATION_DEFAULT.1').status).toBe('ready');
      expect(result.applied).toContain('SITE_LOCATION_DEFAULT.1');
      expect(codes(after)).not.toContain('SITE_LOCATION_DEFAULT');
    } finally { exactModel.close(); }
  });

  it('enforces the same 0.5° area-of-use border margin on WKT-overridden CRSs as direct declarations (EPSG:29849)', async () => {
    const wkt29849 = 'PROJCRS["Timbalai 1948 / UTM zone 49N",BASEGEOGCRS["Timbalai 1948",DATUM["Timbalai 1948",'
      + 'ELLIPSOID["Everest 1830",6377298.556,300.8017]]],CONVERSION["UTM zone 49N",METHOD["Transverse Mercator"],'
      + 'PARAMETER["Latitude of natural origin",0],PARAMETER["Longitude of natural origin",111],'
      + 'PARAMETER["Scale factor at natural origin",0.9996],PARAMETER["False easting",500000],PARAMETER["False northing",0]],'
      + 'CS[Cartesian,2],AXIS["E",east],AXIS["N",north],LENGTHUNIT["metre",1],ID["EPSG",29849]]';
    const timbalai = await resolveCrs({ epsg: 29849 });
    expect(timbalai).toBeTruthy();
    const insideMargin = timbalai!.fromWgs84([112, 7.6])!;
    const outsideMargin = timbalai!.fromWgs84([112, 8.0])!;
    const makeStep = (fileName: string, crsName: string, e: number, n: number, wkt?: string) => [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      `FILE_NAME('${fileName}','',(''),(''),'','','');`, "FILE_SCHEMA(('IFC4X3_ADD2'));", 'ENDSEC;', 'DATA;',
      '#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#2=IFCUNITASSIGNMENT((#1));',
      '#3=IFCCARTESIANPOINT((0.,0.,0.));',
      '#4=IFCAXIS2PLACEMENT3D(#3,$,$);',
      "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);",
      "#6=IFCPROJECT('0proj0000000000000007',$,'P',$,$,$,$,(#5),#2);",
      '#7=IFCLOCALPLACEMENT($,#4);',
      "#8=IFCSITE('0site0000000000000007',$,'S',$,$,#7,$,$,.ELEMENT.,(42,21,30,240000),(-71,-3,-35,-280000),0.,$,$);",
      "#9=IFCRELAGGREGATES('0reag0000000000000007',$,$,$,#6,(#8));",
      `#10=IFCPROJECTEDCRS('${crsName}',$,$,$,$,$,#1);`,
      ...(wkt ? [`#11=IFCWELLKNOWNTEXT('${wkt}',#10);`] : []),
      `#12=IFCMAPCONVERSION(#5,#10,${e.toFixed(3)},${n.toFixed(3)},0.,1.,0.,1.);`,
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');

    // 7.6° / 112° is 0.23° north of EPSG:29849's 7.37° limit (inside the 0.5° margin):
    // both direct EPSG:29849 and WKT-overridden EPSG:32649 -> EPSG:29849 pass the area check identically.
    for (const [slug, crsName, wkt] of [
      ['direct-29849-margin.ifc', 'EPSG:29849', undefined],
      ['wkt-29849-margin.ifc', 'EPSG:32649', wkt29849],
    ] as const) {
      const model = await open(new TextEncoder().encode(makeStep(slug, crsName, insideMargin[0], insideMargin[1], wkt)));
      try {
        const report = await model.bim.georef.check();
        expect(report.siteDerivation.epsg).toBe(29849);
        expect(report.siteDerivation.blockedBy).toEqual([]);
        const plan = model.bim.georef.planFixes(report);
        expect(fix(plan, 'SITE_LOCATION_DEFAULT.1').status).toBe('ready');
      } finally { model.close(); }
    }

    // 8.0° / 112° (0.63° past 7.37°) and 40.713° / 111.998° (33.3° past 7.37°) are outside the 0.5° margin:
    // both are blocked as implausible even with acceptApproximateDatum.
    for (const [slug, e, n] of [
      ['wkt-29849-8deg.ifc', outsideMargin[0], outsideMargin[1]],
      ['wkt-29849-40deg.ifc', 583_960, 4_507_380],
    ] as const) {
      const model = await open(new TextEncoder().encode(makeStep(slug, 'EPSG:32649', e, n, wkt29849)));
      try {
        const report = await model.bim.georef.check();
        expect(report.siteDerivation.epsg).toBe(29849);
        expect(report.siteDerivation.blockedBy).toContainEqual(expect.objectContaining({ reason: 'implausible' }));
        const acceptedPlan = model.bim.georef.planFixes(report, { acceptApproximateDatum: true });
        expect(fix(acceptedPlan, 'SITE_LOCATION_DEFAULT.1').status).toBe('review');
        expect(model.bim.georef.fix(acceptedPlan).applied).toEqual([]);
      } finally { model.close(); }
    }
  });

  it('blocks as implausible when WKT overrides Name into a CRS whose area of use excludes the derived position (EPSG:32618 -> WKT EPSG:29849)', async () => {
    const wkt29849 = 'PROJCRS["Timbalai 1948 / UTM zone 49N",BASEGEOGCRS["Timbalai 1948",DATUM["Timbalai 1948",'
      + 'ELLIPSOID["Everest 1830",6377298.556,300.8017]]],CONVERSION["UTM zone 49N",METHOD["Transverse Mercator"],'
      + 'PARAMETER["Latitude of natural origin",0],PARAMETER["Longitude of natural origin",111],'
      + 'PARAMETER["Scale factor at natural origin",0.9996],PARAMETER["False easting",500000],PARAMETER["False northing",0]],'
      + 'CS[Cartesian,2],AXIS["E",east],AXIS["N",north],LENGTHUNIT["metre",1],ID["EPSG",29849]]';
    const step = [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('wkt-outside-area.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4X3_ADD2'));", 'ENDSEC;', 'DATA;',
      '#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#2=IFCUNITASSIGNMENT((#1));',
      '#3=IFCCARTESIANPOINT((0.,0.,0.));',
      '#4=IFCAXIS2PLACEMENT3D(#3,$,$);',
      "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);",
      "#6=IFCPROJECT('0proj0000000000000005',$,'P',$,$,$,$,(#5),#2);",
      '#7=IFCLOCALPLACEMENT($,#4);',
      "#8=IFCSITE('0site0000000000000005',$,'S',$,$,#7,$,$,.ELEMENT.,(42,21,30,240000),(-71,-3,-35,-280000),0.,$,$);",
      "#9=IFCRELAGGREGATES('0reag0000000000000005',$,$,$,#6,(#8));",
      "#10=IFCPROJECTEDCRS('EPSG:32618',$,$,$,$,$,#1);",
      `#11=IFCWELLKNOWNTEXT('${wkt29849}',#10);`,
      '#12=IFCMAPCONVERSION(#5,#10,583960.,4507380.,0.,1.,0.,1.);',
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');
    const model = await open(new TextEncoder().encode(step));
    try {
      const report = await model.bim.georef.check();
      expect(report.siteDerivation.epsg).toBe(29849);
      expect(report.siteDerivation.blockedBy).toContainEqual(expect.objectContaining({
        reason: 'implausible',
      }));
      const defaultPlan = model.bim.georef.planFixes(report);
      expect(fix(defaultPlan, 'SITE_LOCATION_DEFAULT.1').status).toBe('review');
      const acceptedPlan = model.bim.georef.planFixes(report, { acceptApproximateDatum: true });
      expect(fix(acceptedPlan, 'SITE_LOCATION_DEFAULT.1').status).toBe('review');
      expect(model.bim.georef.fix(acceptedPlan).applied).toEqual([]);
    } finally { model.close(); }
  });

  it('withholds an unmapped compound CRS (EPSG:5707, 2 m known error) by default and permits it with acceptApproximateDatum', async () => {
    const model = await open(fixture('site-default-revit-boston'));
    try {
      model.bim.georef.set({
        ProjectedCRS: { Name: 'EPSG:5707', MapUnit: 'METRE' },
        MapConversion: { Eastings: 600_990, Northings: 1_127_726, OrthogonalHeight: 0 },
      });
      const report = await model.bim.georef.check();
      const defaultPlan = model.bim.georef.planFixes(report);
      expect(fix(defaultPlan, 'SITE_LOCATION_DEFAULT.1').status).toBe('review');
      expect(model.bim.georef.fix(defaultPlan).applied).toEqual([]);
      const acceptedPlan = model.bim.georef.planFixes(report, { acceptApproximateDatum: true });
      expect(fix(acceptedPlan, 'SITE_LOCATION_DEFAULT.1').status).toBe('ready');
      const result = model.bim.georef.fix(acceptedPlan);
      expect(result.applied).toContain('SITE_LOCATION_DEFAULT.1');
    } finally { model.close(); }
  });

  it('withholds derived site coordinates for EPSG:2044 while still applying independent ready fixes', async () => {
    const step = [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('hanoi-independent.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      '#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#2=IFCUNITASSIGNMENT((#1));',
      '#3=IFCCARTESIANPOINT((0.,0.,0.));',
      '#4=IFCAXIS2PLACEMENT3D(#3,$,$);',
      "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);",
      "#6=IFCPROJECT('0proj0000000000000003',$,'P',$,$,$,$,(#5),#2);",
      '#7=IFCLOCALPLACEMENT($,#4);',
      "#8=IFCSITE('0site0000000000000003',$,'S',$,$,#7,$,$,.ELEMENT.,(42,21,30,240000),(-71,-3,-35,-280000),0.,$,$);",
      "#9=IFCRELAGGREGATES('0reag0000000000000003',$,$,$,#6,(#8));",
      "#10=IFCPROJECTEDCRS('EPSG:2044',$,$,$,$,$,$);",
      '#11=IFCMAPCONVERSION(#5,#10,18507452.,1754768.,0.,1.,0.,1.);',
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');
    const model = await open(new TextEncoder().encode(step));
    try {
      const { plan, result, after } = await fixAndRecheck(model);
      expect(fix(plan, 'MAP_UNIT_MISSING.1').status).toBe('ready');
      expect(fix(plan, 'SITE_LOCATION_DEFAULT.1').status).toBe('review');
      expect(result.applied).toEqual(['MAP_UNIT_MISSING.1']);
      expect(codes(after)).not.toContain('MAP_UNIT_MISSING');
      expect(codes(after)).toContain('SITE_LOCATION_DEFAULT');
    } finally { model.close(); }
  });

  it('refuses unsupported CRSs (EPSG:2000, EPSG:9311) even with acceptApproximateDatum', async () => {
    for (const [epsg, eastings, northings] of [
      ['EPSG:2000', 286_871.689, 2_014_479.544],
      ['EPSG:9311', -2_215_235, 420_644],
    ] as const) {
      const model = await open(fixture('site-default-revit-boston'));
      try {
        model.bim.georef.set({ ProjectedCRS: { Name: epsg, MapUnit: 'METRE' }, MapConversion: { Eastings: eastings, Northings: northings, OrthogonalHeight: 0 } });
        const report = await model.bim.georef.check();
        expect(report.siteDerivation.blockedBy).toContainEqual(expect.objectContaining({
          reason: 'unavailable',
          detail: "No map position: this coordinate system isn't supported.",
        }));
        const accepted = fix(model.bim.georef.planFixes(report, { acceptApproximateDatum: true }), 'SITE_LOCATION_DEFAULT.1');
        expect(accepted.status).toBe('needs-value');
      } finally { model.close(); }
    }
  });

  it('a Revit export with the default (issue_098_wall_W.ifc, Revit IFC exporter 22) gets the warning', async () => {
    const model = await open(new Uint8Array(readFileSync(new URL('rust/geometry/tests/fixtures/issue_098_wall_W.ifc', REPO))));
    try {
      expect(codes(await model.bim.georef.check())).toContain('SITE_LOCATION_DEFAULT');
    } finally { model.close(); }
  });

  const rvt01 = new URL('tests/models/various/rvt01.ifc', REPO);
  it.skipIf(!existsSync(rvt01))('rvt01.ifc (Revit 24) with a zero-offset conversion over its absolute placements: a derived site position (run `pnpm fixtures` to fetch it)', async () => {
    const model = await open(new Uint8Array(readFileSync(rvt01)));
    try {
      expect(codes(await model.bim.georef.check())).toContain('SITE_LOCATION_DEFAULT');
      // Not the model's real CRS: one where its placements (E 500 373, N 2 780 224 m) are a plausible place.
      model.bim.georef.set({ ProjectedCRS: { Name: 'EPSG:32617', MapUnit: 'METRE' }, MapConversion: { Eastings: 0, Northings: 0, OrthogonalHeight: 0 } });
      const { plan, after } = await fixAndRecheck(model);
      expect(fix(plan, 'SITE_LOCATION_DEFAULT.1').status).toBe('ready');
      expect(codes(after)).not.toContain('SITE_LOCATION_DEFAULT');
      expect(after.facts.siteLocation?.longitude).toBeCloseTo(-81, 0);
    } finally { model.close(); }
  });
});

describe('capabilities', () => {
  it('a map position east of the date line in EPSG:3460 (Fiji) is inside its area of use', async () => {
    const fiji = await resolveCrs({ epsg: 3460 });
    const point = fiji?.fromWgs84([-178.8, -18.2]);
    expect(point).toBeTruthy();
    const [e, n] = point as [number, number];
    const model = await open(fixture('no-georef'));
    try {
      model.bim.georef.set({ ProjectedCRS: { Name: 'EPSG:3460', MapUnit: 'METRE' }, MapConversion: { Eastings: e, Northings: n, OrthogonalHeight: 10, Scale: 0.001 } });
      const report = await model.bim.georef.check();
      expect(report.capabilities.crs).toEqual([expect.objectContaining({ epsg: 3460, resolved: true })]);
      expect(report.skipped.map((s) => s.code)).not.toContain('OUTSIDE_CRS_AREA');
      expect(codes(report)).not.toContain('OUTSIDE_CRS_AREA');
    } finally { model.close(); }
  });

  it('offline, a CRS the engine cannot resolve is reported as skipped with what would enable it', async () => {
    const model = await open(fixture('no-georef'));
    try {
      model.bim.georef.set({ ProjectedCRS: { Name: 'EPSG:999999', MapUnit: 'METRE' }, MapConversion: { Eastings: 500_000, Northings: 5_000_000, OrthogonalHeight: 0, Scale: 0.001 } });
      const report = await model.bim.georef.check();
      expect(report.capabilities.network).toBe(false);
      expect(report.capabilities.crs).toEqual([expect.objectContaining({ epsg: 999999, resolved: false })]);
      expect(report.skipped.find((s) => s.code === 'OUTSIDE_CRS_AREA')?.reason).toMatch(/allow network access/);
      expect(codes(report)).toContain('CRS_CODE_NOT_LISTED');
    } finally { model.close(); }
  });
});

// Doctor port: non-uniform factors scale the local axes before rotation.
it('derives the site from a rotated scaled conversion without exchanging the axis factors', async () => {
  const model = await open(fixture('clean-lv95-mm'));
  try {
    const report = await model.bim.georef.check();
    const transformer = await resolveCrs({ epsg: 2056 });
    expect(transformer).toBeTruthy();
    const facts = { ...report.facts, coordinates: { ...report.facts.coordinates!, siteOrigin: { x: 10, y: 20, z: 0 } }, entities: {
      ...report.facts.entities!, operation: { ...report.facts.entities!.operation!, eastings: 2600000, northings: 1200000,
        xAxisAbscissa: 0, xAxisOrdinate: 1, scale: 2, factorX: 3, factorY: 4 },
    } };
    const derived = deriveSitePosition(facts, report, { epsg: 2056 }, new Map([[2056, transformer!]]), { lookup: () => undefined });
    const expected = transformer!.toWgs84([2599840, 1200060])!;
    expect(derived.longitude).toBeCloseTo(expected[0], 6);
    expect(derived.latitude).toBeCloseTo(expected[1], 6);
  } finally { model.close(); }
});
