/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Degraded-mode tests for offline transform-operation probes in `georef.check()`:
 * when the EPSG extents catalogue or `resolveTransformOperation` fails, `check()`
 * and `resolveRequirements()` must return a degraded report without rejecting,
 * while failing closed on automatic site derivation and WKT axis validation.
 */

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const probeFault = vi.hoisted(() => ({
  failCatalog: false,
  failTransformOperation: false,
}));

vi.mock('@ifc-lite/data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ifc-lite/data')>();
  return {
    ...actual,
    createEpsgCrsCatalog: async (...args: Parameters<typeof actual.createEpsgCrsCatalog>) => {
      if (probeFault.failCatalog) throw new Error('simulated EPSG extents catalogue load failure');
      return actual.createEpsgCrsCatalog(...args);
    },
  };
});

vi.mock('@ifc-lite/geo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ifc-lite/geo')>();
  return {
    ...actual,
    resolveTransformOperation: async (...args: Parameters<typeof actual.resolveTransformOperation>) => {
      if (probeFault.failTransformOperation) throw new Error('simulated offline transform probe failure');
      return actual.resolveTransformOperation(...args);
    },
  };
});

import { openModel } from '../../headless.js';
import { crsEngine, resolveRequirements } from './capabilities.js';

const FIXTURES = new URL('../../../../georef-check/fixtures/', import.meta.url);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`${name}.ifc`, FIXTURES)));

const WKT_32618_WEST = 'PROJCRS["WGS 84 / UTM zone 18N",BASEGEOGCRS["WGS 84",DATUM["World Geodetic System 1984",'
  + 'ELLIPSOID["WGS 84",6378137,298.257223563]]],CONVERSION["UTM zone 18N",METHOD["Transverse Mercator"],'
  + 'PARAMETER["Latitude of natural origin",0],PARAMETER["Longitude of natural origin",-75],'
  + 'PARAMETER["Scale factor at natural origin",0.9996],PARAMETER["False easting",500000],PARAMETER["False northing",0]],'
  + 'CS[Cartesian,2],AXIS["W",west],AXIS["N",north],LENGTHUNIT["metre",1],ID["EPSG",32618]]';

function stepWithWkt(fileName: string, crsName: string, wkt: string): Uint8Array {
  const step = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    `FILE_NAME('${fileName}','',(''),(''),'','','');`, "FILE_SCHEMA(('IFC4X3_ADD2'));", 'ENDSEC;', 'DATA;',
    '#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    '#2=IFCUNITASSIGNMENT((#1));',
    '#3=IFCCARTESIANPOINT((0.,0.,0.));',
    '#4=IFCAXIS2PLACEMENT3D(#3,$,$);',
    "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);",
    "#6=IFCPROJECT('0proj0000000000000099',$,'P',$,$,$,$,(#5),#2);",
    '#7=IFCLOCALPLACEMENT($,#4);',
    "#8=IFCSITE('0site0000000000000099',$,'S',$,$,#7,$,$,.ELEMENT.,(42,21,30,240000),(-71,-3,-35,-280000),0.,$,$);",
    "#9=IFCRELAGGREGATES('0reag0000000000000099',$,$,$,#6,(#8));",
    `#10=IFCPROJECTEDCRS('${crsName}',$,$,$,$,$,#1);`,
    `#11=IFCWELLKNOWNTEXT('${wkt}',#10);`,
    '#12=IFCMAPCONVERSION(#5,#10,583960.,4507380.,0.,1.,0.,1.);',
    'ENDSEC;', 'END-ISO-10303-21;',
  ].join('\n');
  return new TextEncoder().encode(step);
}

afterEach(() => {
  probeFault.failCatalog = false;
  probeFault.failTransformOperation = false;
});

describe('degraded check when offline transform probes throw', () => {
  it('returns a degraded report without rejecting and fails closed on WKT site derivation when the probe throws', async () => {
    probeFault.failCatalog = true;
    probeFault.failTransformOperation = true;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const model = await openModel(stepWithWkt('probe-fail-wkt.ifc', 'EPSG:32618', WKT_32618_WEST), { disableWorkerScan: true });
    try {
      const report = await model.bim.georef.check();
      expect(report.capabilities.crsCatalog).toBeNull();
      expect(report.siteDerivation.blockedBy).toContainEqual(expect.objectContaining({ reason: 'unavailable' }));
      const defaultPlan = model.bim.georef.planFixes(report);
      expect(defaultPlan.fixes.find((f) => f.id === 'SITE_LOCATION_DEFAULT.1')?.status).toBe('review');
      const acceptedPlan = model.bim.georef.planFixes(report, { acceptApproximateDatum: true });
      expect(acceptedPlan.fixes.find((f) => f.id === 'SITE_LOCATION_DEFAULT.1')?.status).toBe('review');
    } finally {
      warnSpy.mockRestore();
      model.close();
    }
  });

  it('does not bypass WKT unsupported-axis blocking even if the catalogue loaded and only resolveTransformOperation throws', async () => {
    probeFault.failTransformOperation = true;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const model = await openModel(stepWithWkt('probe-only-fail-wkt.ifc', 'EPSG:32618', WKT_32618_WEST), { disableWorkerScan: true });
    try {
      const report = await model.bim.georef.check();
      expect(report.siteDerivation.datumShift).toBe('as-defined');
      expect(report.siteDerivation.blockedBy).toContainEqual(expect.objectContaining({ reason: 'unavailable' }));
      const acceptedPlan = model.bim.georef.planFixes(report, { acceptApproximateDatum: true });
      expect(acceptedPlan.fixes.find((f) => f.id === 'SITE_LOCATION_DEFAULT.1')?.status).toBe('review');
    } finally {
      warnSpy.mockRestore();
      model.close();
    }
  });

  it('withholds <= 5 m Helmert auto-write instead of rejecting when the offline EPSG probe throws', async () => {
    probeFault.failTransformOperation = true;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const model = await openModel(fixture('site-default-revit-boston'), { disableWorkerScan: true });
    try {
      model.bim.georef.set({
        ProjectedCRS: { Name: 'EPSG:26918', MapUnit: 'METRE' },
        MapConversion: { Eastings: 583_960, Northings: 4_507_380, OrthogonalHeight: 0 },
      });
      const resolved = await resolveRequirements(crsEngine(false), [{ epsg: 26918 }], false);
      expect(resolved.placementExactCodes.has(26918)).toBe(false);

      const report = await model.bim.georef.check();
      expect(report.siteDerivation.datumShift).toBe('helmert-approximation');
      expect(report.siteDerivation.blockedBy).toContainEqual(expect.objectContaining({ reason: 'approximateDatum' }));
      const plan = model.bim.georef.planFixes(report);
      expect(plan.fixes.find((f) => f.id === 'SITE_LOCATION_DEFAULT.1')?.status).toBe('review');
    } finally {
      warnSpy.mockRestore();
      model.close();
    }
  });
});
