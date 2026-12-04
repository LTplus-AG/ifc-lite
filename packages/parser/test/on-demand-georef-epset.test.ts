/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import { StepTokenizer } from '../src/tokenizer.js';
import { ColumnarParser } from '../src/columnar-parser.js';
import { extractGeoreferencingOnDemand } from '../src/on-demand-extractors.js';
import { EntityExtractor } from '../src/entity-extractor.js';

/**
 * The on-demand georef path (used by the viewer's properties panel) only
 * loaded IfcMapConversion/IfcProjectedCRS/IfcSite, so IFC2x3 models that carry
 * georeferencing in `ePset_MapConversion` / `ePset_ProjectedCRS` property sets
 * fell through to the legacy IfcSite EPSG:4326 fallback and displayed the wrong
 * CRS. These fixtures mirror files written by the `ifc-georeferencer` tool
 * (lowercase `ePset_`, typed IFCLABEL values).
 */
async function storeFromIfc(ifc: string) {
  const source = new TextEncoder().encode(ifc);
  const tokenizer = new StepTokenizer(source);
  const entityRefs: Array<{
    expressId: number;
    type: string;
    byteOffset: number;
    byteLength: number;
    lineNumber: number;
  }> = [];
  for (const ref of tokenizer.scanEntitiesFast()) {
    entityRefs.push({
      expressId: ref.expressId,
      type: ref.type,
      byteOffset: ref.offset,
      byteLength: ref.length,
      lineNumber: ref.line,
    });
  }
  const parser = new ColumnarParser();
  return parser.parseLite(source.buffer.slice(0), entityRefs, {});
}

describe('extractGeoreferencingOnDemand — IFC2x3 ePset fallback', () => {
  it('surfaces the custom projected CRS definition from Description (#12296)', async () => {
    const fixturePath = new URL('../../../rust/core/tests/fixtures/georef_vectors.json', import.meta.url);
    const { cases } = JSON.parse(readFileSync(fixturePath, 'utf8')) as {
      cases: { name: string; ifc: string; expect: { wellKnownText: string } }[];
    };
    const fixture = cases.find(({ name }) => name === 'ifc2x3_projected_crs_wkt_description');
    assert.ok(fixture);
    const georef = extractGeoreferencingOnDemand(await storeFromIfc(fixture.ifc));
    expect(georef?.projectedCRS?.wellKnownText).toBe(fixture.expect.wellKnownText);
  });

  it('reads a CRS-only ePSet_ProjectedCRS as that CRS with no placement (#12665)', async () => {
    const fixturePath = new URL('../../../rust/core/tests/fixtures/georef_vectors.json', import.meta.url);
    const { cases } = JSON.parse(readFileSync(fixturePath, 'utf8')) as { cases: Array<{ name: string; ifc: string }> };
    const fixture = cases.find(({ name }) => name === 'epset_projected_crs_only_ifc2x3');
    assert(fixture);
    const georef = extractGeoreferencingOnDemand(await storeFromIfc(fixture.ifc));
    expect(georef?.hasGeoreference).toBe(true);
    expect(georef?.projectedCRS?.name).toBe('EPSG:2056');
    expect(georef?.projectedCRS?.mapUnitScale).toBe(1);
    expect(georef?.mapConversion).toBeUndefined();
    expect(georef?.source).toBeUndefined();
  });

  it('surfaces the EPSG code from lowercase ePset_ProjectedCRS (RD + NAP compound)', async () => {
    const ifc = `#6=IFCPROJECT('1mj5Hja8yfJfRTJSXP39EZ',$,'P',$,$,$,$,$,$);
#30=IFCSITE('06pHC0eJnCHlVXWW2sVoPO',$,'Site',$,$,$,$,$,.ELEMENT.,(51,26,47,208626),(5,27,36,650968),$,$,$);
#1357=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:7415'),$);
#1358=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePset_ProjectedCRS',$,(#1357));
#1359=IFCRELDEFINESBYPROPERTIES('3eMryiQHj84vNzfI1G88R1',$,$,$,(#30),#1358);
#1360=IFCPROPERTYSINGLEVALUE('TargetCRS',$,IFCLABEL('EPSG:7415'),$);
#1361=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(160073528.13858587),$);
#1362=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(384153306.2191765),$);
#1363=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(0.),$);
#1364=IFCPROPERTYSINGLEVALUE('XAxisAbscissa',$,IFCREAL(0.6156614753256583),$);
#1365=IFCPROPERTYSINGLEVALUE('XAxisOrdinate',$,IFCREAL(-0.788010753606722),$);
#1366=IFCPROPERTYSINGLEVALUE('Scale',$,IFCREAL(1.),$);
#1367=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_MapConversion',$,(#1360,#1361,#1362,#1363,#1364,#1365,#1366));
#1368=IFCRELDEFINESBYPROPERTIES('0AUnylrXbCLgALz5UN_kQ2',$,$,$,(#30),#1367);`;
    const store = await storeFromIfc(ifc);
    const georef = extractGeoreferencingOnDemand(store);

    expect(georef?.hasGeoreference).toBe(true);
    expect(georef?.source).toBe('ePSetMapConversion');
    // The whole point: the file's EPSG code reaches the panel, not EPSG:4326.
    expect(georef?.projectedCRS?.name).toBe('EPSG:7415');
    expect(georef?.mapConversion?.eastings).toBeCloseTo(160073528.13858587, 3);
  });

  it('reads horizontal-only EPSG:28992 the same way', async () => {
    const ifc = `#30=IFCSITE('06pHC0eJnCHlVXWW2sVoPO',$,'Site',$,$,$,$,$,.ELEMENT.,(51,26,47,208626),(5,27,36,650968),$,$,$);
#1357=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:28992'),$);
#1358=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePset_ProjectedCRS',$,(#1357));
#1360=IFCPROPERTYSINGLEVALUE('TargetCRS',$,IFCLABEL('EPSG:28992'),$);
#1361=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(160073528.13858587),$);
#1362=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(384153306.2191765),$);
#1363=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(0.),$);
#1367=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_MapConversion',$,(#1360,#1361,#1362,#1363));`;
    const store = await storeFromIfc(ifc);
    const georef = extractGeoreferencingOnDemand(store);

    expect(georef?.source).toBe('ePSetMapConversion');
    expect(georef?.projectedCRS?.name).toBe('EPSG:28992');
  });

  it('still uses the legacy IfcSite fallback when no ePsets exist', async () => {
    const ifc = `#30=IFCSITE('06pHC0eJnCHlVXWW2sVoPO',$,'Site',$,$,$,$,$,.ELEMENT.,(51,26,47,208626),(5,27,36,650968),$,$,$);`;
    const store = await storeFromIfc(ifc);
    const georef = extractGeoreferencingOnDemand(store);

    expect(georef?.source).toBe('siteLocation');
    expect(georef?.projectedCRS?.name).toBe('EPSG:4326');
  });

  // A refused IfcMapConversion beside a CRS with no usable Name claims nothing,
  // so the entity extractor takes the ePSet path. The loader gated the ePSets on
  // the conversion's presence, never handed them over, and the browser reported
  // the site fallback where the server reported the ePSet (#4695).
  it.each(['$', "' '"])('loads the ePSets behind a refused conversion and a CRS named %s', async (name) => {
    const ifc = `#1=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,$,$);
#2=IFCPROJECTEDCRS(${name},$,$,$,$,$,$);
#3=IFCMAPCONVERSION(#1,#2,1000.,2000.,42.,1.0E999,0.,1.);
#30=IFCSITE('06pHC0eJnCHlVXWW2sVoPO',$,'Site',$,$,$,$,$,.ELEMENT.,(51,26,47,208626),(5,27,36,650968),$,$,$);
#1360=IFCPROPERTYSINGLEVALUE('TargetCRS',$,IFCLABEL('EPSG:28992'),$);
#1361=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(155000.),$);
#1367=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_MapConversion',$,(#1360,#1361));`;
    const georef = extractGeoreferencingOnDemand(await storeFromIfc(ifc));

    expect(georef?.source).toBe('ePSetMapConversion');
    expect(georef?.projectedCRS?.name).toBe('EPSG:28992');
    expect(georef?.mapConversion?.eastings).toBe(155000);
  });

  it('memoizes per store so repeated calls do not re-scan property sets', async () => {
    // The on-demand scan considers every IfcPropertySet to find ePset_MapConversion
    // when the IFC4 entities claim no georeference. The viewer calls this on the render
    // path once per streamed geometry batch, so without caching a property-heavy
    // model re-scans tens of thousands of psets per batch (regression #1404).
    const ifc = `#30=IFCSITE('06pHC0eJnCHlVXWW2sVoPO',$,'Site',$,$,$,$,$,.ELEMENT.,(51,26,47,208626),(5,27,36,650968),$,$,$);
#1357=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:28992'),$);
#1358=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePset_ProjectedCRS',$,(#1357));
#1360=IFCPROPERTYSINGLEVALUE('TargetCRS',$,IFCLABEL('EPSG:28992'),$);
#1367=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_MapConversion',$,(#1360));`;
    const store = await storeFromIfc(ifc);
    const first = extractGeoreferencingOnDemand(store);
    const second = extractGeoreferencingOnDemand(store);
    // A cache miss recomputes a fresh GeoreferenceInfo object; the cache returns
    // the identical reference. Reference equality therefore proves memoization.
    expect(first).not.toBeNull();
    expect(second).toBe(first);
  });

  // Work-count regression guard (deterministic, machine-independent — counts
  // work done, not wall-clock). The georef scan decodes one entity per property
  // set on models whose IFC4 entities claim no georeference used to dominate cold load.
  // Ordinary names need no full decode; subsequent calls remain memoized.
  it('rejects unrelated property sets before decoding and memoizes the site result', async () => {
    const PSET_COUNT = 400;
    let ifc = `#30=IFCSITE('06pHC0eJnCHlVXWW2sVoPO',$,'Site',$,$,$,$,$,.ELEMENT.,(51,26,47,208626),(5,27,36,650968),$,$,$);\n`;
    // Many non-georef property sets force the scan to run to completion (the
    // worst case: no ePset_MapConversion exists, so it never early-returns).
    for (let i = 0; i < PSET_COUNT; i += 1) {
      ifc += `#${1000 + i}=IFCPROPERTYSET('pset${i}aaaaaaaaaaaaaaaaaaaa',$,'Pset_Generic_${i}',$,());\n`;
    }
    const store = await storeFromIfc(ifc);

    const decode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
    decode.mockClear();
    const georef = extractGeoreferencingOnDemand(store);
    const firstCallDecodes = decode.mock.calls.length;
    decode.mockClear();
    extractGeoreferencingOnDemand(store);
    const secondCallDecodes = decode.mock.calls.length;
    decode.mockRestore();

    expect(georef?.projectedCRS?.name).toBe('EPSG:4326');
    // Only the real IfcSite needs decoding; unrelated psets stay in the source.
    expect(firstCallDecodes).toBe(1);
    // ...the second call did NO work — the regression (#1404) re-scanned on
    // every geometry batch, which on a real model is tens of thousands of
    // decodes per batch.
    expect(secondCallDecodes).toBe(0);
  });

  it.each([
    'ePsEt_MapConversion',
    String.raw`\X2\0065\X0\PSet_MapConversion`,
    String.raw`eP\X2\0053\X0\et_MapConversion`,
  ])('preserves canonical georeferencing for literal and encoded Name: %s', async (name) => {
    const store = await storeFromIfc(`#1=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(42.),$);
#2=IFCPROPERTYSET('g',$,'${name}',$,(#1));`);
    const georef = extractGeoreferencingOnDemand(store);
    expect(georef?.source).toBe('ePSetMapConversion');
    expect(georef?.mapConversion?.eastings).toBe(42);
  });

  it('a georeferencing token in another attribute does not identify a property set', async () => {
    const store = await storeFromIfc(`#1=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(999.),$);
#2=IFCPROPERTYSET('ePSet_MapConversion',$,'Ordinary','ePSet_ProjectedCRS',(#1));`);
    expect(extractGeoreferencingOnDemand(store)).toBeNull();
  });
});

/**
 * The IFC4X3 operations carried into IFC2x3/IFC4 as property sets
 * (`ePset_MapConversionScaled`, `ePset_RigidOperation`, `ePset_GeographicCRS`,
 * Jaud/Max). The on-demand loader only pulled in the two IFC2x3 guide names,
 * so these never reached the reader on the viewer's path.
 */
describe('extractGeoreferencingOnDemand — IFC4X3 operation ePsets (#12262)', () => {
  it('reads ePset_MapConversionScaled with its per-axis factors', async () => {
    const ifc = `#20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#21=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePset_ProjectedCRS',$,(#20));
#10=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);
#11=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(1200000.),$);
#12=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(400.),$);
#13=IFCPROPERTYSINGLEVALUE('FactorX',$,IFCREAL(0.9996),$);
#14=IFCPROPERTYSINGLEVALUE('FactorY',$,IFCREAL(0.9996),$);
#15=IFCPROPERTYSINGLEVALUE('FactorZ',$,IFCREAL(1.),$);
#16=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_MapConversionScaled',$,(#10,#11,#12,#13,#14,#15));`;
    const georef = extractGeoreferencingOnDemand(await storeFromIfc(ifc));

    expect(georef?.source).toBe('ePSetMapConversion');
    expect(georef?.projectedCRS?.name).toBe('EPSG:2056');
    expect(georef?.mapConversion).toMatchObject({ eastings: 2600000, northings: 1200000, orthogonalHeight: 400, factorX: 0.9996, factorY: 0.9996 });
    // Column-major: the X column carries FactorX.
    expect(georef?.transformMatrix?.[0]).toBeCloseTo(0.9996, 12);
  });

  it('reads ePset_RigidOperation in lengths as a rigid translation', async () => {
    const ifc = `#20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#21=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePset_ProjectedCRS',$,(#20));
#10=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,IFCLENGTHMEASURE(2600000.),$);
#11=IFCPROPERTYSINGLEVALUE('SecondCoordinate',$,IFCLENGTHMEASURE(1200000.),$);
#12=IFCPROPERTYSINGLEVALUE('Height',$,IFCLENGTHMEASURE(400.),$);
#16=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_RigidOperation',$,(#10,#11,#12));`;
    const georef = extractGeoreferencingOnDemand(await storeFromIfc(ifc));

    expect(georef?.source).toBe('ePSetMapConversion');
    expect(georef?.mapConversion).toMatchObject({
      operation: 'rigidOperation', eastings: 2600000, northings: 1200000, orthogonalHeight: 400, scale: 1,
    });
  });

  it('reads plane-angle ePset_RigidOperation against ePset_GeographicCRS in the project angle unit', async () => {
    // No AngleUnit on the CRS set: the project's DEGREE unit applies, which the
    // loader must pull in (IfcProject → IfcUnitAssignment → conversion-based unit).
    const ifc = `#1=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#2=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.017453292519943295),#1);
#3=IFCCONVERSIONBASEDUNIT(*,.PLANEANGLEUNIT.,'DEGREE',#2);
#4=IFCUNITASSIGNMENT((#3));
#6=IFCPROJECT('1mj5Hja8yfJfRTJSXP39EZ',$,'P',$,$,$,$,$,#4);
#20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:4326'),$);
#21=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePset_GeographicCRS',$,(#20));
#10=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,IFCPLANEANGLEMEASURE(8.5),$);
#11=IFCPROPERTYSINGLEVALUE('SecondCoordinate',$,IFCPLANEANGLEMEASURE(47.25),$);
#16=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_RigidOperation',$,(#10,#11));`;
    const georef = extractGeoreferencingOnDemand(await storeFromIfc(ifc));

    expect(georef?.projectedCRS).toMatchObject({ kind: 'geographic', name: 'EPSG:4326', mapUnit: 'DEGREE' });
    expect(georef?.mapConversion?.operation).toBe('rigidOperation');
    expect(georef?.mapConversion?.eastings).toBeCloseTo(8.5, 12);
    expect(georef?.mapConversion?.northings).toBeCloseTo(47.25, 12);
  });
});
