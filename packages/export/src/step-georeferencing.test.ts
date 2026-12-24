/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The tests that travel with `step-georeferencing.ts` (#2475 step 2a).
 *
 * Membership was established by MUTATION, not by name: disabling the phase at
 * its call site in `step-exporter.ts` kills 13 of the 15 tests below, and a
 * per-site sweep over all 43 guards and ledger calls in the moved region kills
 * the same named sets here as it did with the code in `step-exporter.ts`. The
 * two survivors of the whole-phase disable belong here for the same reason
 * their siblings do: "reports nothing when no georeferencing was requested" is
 * the control that keeps the refusal tests around it honest, and "writing the
 * Name the IfcProjectedCRS already has claims nothing" is killed by mutating
 * the CRS branch's `modifiedAttributes` initialisation rather than by removing
 * the phase, because with no phase nothing is claimed either.
 *
 * Three near-misses stayed behind deliberately. `rejects georeferencing edits
 * for IFC2X3 export` (`step-exporter.test.ts`) throws in `export()`'s setup,
 * before this phase runs. `reuses the project length unit when exporting
 * property units` (same file) reaches `findLengthUnitReference` through
 * `findUnitId` on the property-set path, not through georeferencing. And
 * `unit-normalize.test.ts`'s "excludes unit-definition and georeferencing
 * entities" exercises an unrelated classification table and touches none of
 * this module.
 *
 * The blocks below keep their original `describe` names so the suite reports
 * the same full test names it reported before the move.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, asSourceBytes, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { PropertyValueType } from '@ifc-lite/data';
import { extractPropertiesOnDemand } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';
import { normalizeMapUnitName } from './step-map-unit.js';

/** Decode Uint8Array content to string for test assertions */
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** The "N modification(s)" the HEADER's FILE_DESCRIPTION claims, or null when
 *  it makes no such claim. */
function headerClaimedModifications(stepText: string): number | null {
  const m = /Re-exported by ifc-lite, (\d+) modification/.exec(stepText);
  return m ? Number(m[1]) : null;
}

/** Every `#id=CLASS(...)` defining line in the DATA section. */
function dataEntityLines(stepText: string): string[] {
  const data = stepText.slice(stepText.indexOf('DATA;') + 'DATA;'.length, stepText.indexOf('ENDSEC;', stepText.indexOf('DATA;')));
  return data.split('\n').map((l) => l.trim()).filter((l) => /^#\d+\s*=/.test(l));
}

type MockEntityRef = { expressId: number; type: string; byteOffset: number; byteLength: number; lineNumber: number };

function buildMockDataStore(
  entries: Array<[number, string, string]>,
  deferredIds?: Set<number>,
): IfcDataStore {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const byId = new Map<number, MockEntityRef>();
  const deferred = new Map<number, MockEntityRef>();
  const byType = new Map<string, number[]>();
  let offset = 0;

  for (const [id, type, text] of entries) {
    const encoded = encoder.encode(text);
    const upper = type.toUpperCase();
    const ref: MockEntityRef = { expressId: id, type: upper, byteOffset: offset, byteLength: encoded.byteLength, lineNumber: 0 };
    // Deferred property atoms live in the source buffer but are split out of
    // byId/byType into deferredEntityIndex (mirrors deferPropertyAtomIndex).
    if (deferredIds?.has(id)) {
      deferred.set(id, ref);
    } else {
      byId.set(id, ref);
      if (!byType.has(upper)) byType.set(upper, []);
      byType.get(upper)!.push(id);
    }
    parts.push(encoded);
    offset += encoded.byteLength;
  }

  const source = new Uint8Array(offset);
  let position = 0;
  for (const part of parts) {
    source.set(part, position);
    position += part.byteLength;
  }

  return {
    fileSize: offset,
    schemaVersion: 'IFC4',
    entityCount: entries.length,
    parseTime: 0,
    source: asSourceBytes(source),
    entityIndex: { byId, byType },
    ...(deferred.size > 0 ? { deferredEntityIndex: deferred } : {}),
  } as unknown as IfcDataStore;
}

/** A minimal already-georeferenced model: `#40` CRS, `#41` MapConversion. */
function buildGeoreferencedMockDataStore(): IfcDataStore {
  return buildMockDataStore([
    [1, 'IFCPROJECT', "#1=IFCPROJECT('g',$,'Project',$,$,$,$,(#20),#30);"],
    [2, 'IFCSIUNIT', '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
    [20, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);"],
    [21, 'IFCAXIS2PLACEMENT3D', '#21=IFCAXIS2PLACEMENT3D(#22,#23,#24);'],
    [22, 'IFCCARTESIANPOINT', '#22=IFCCARTESIANPOINT((0.,0.,0.));'],
    [23, 'IFCDIRECTION', '#23=IFCDIRECTION((0.,0.,1.));'],
    [24, 'IFCDIRECTION', '#24=IFCDIRECTION((1.,0.,0.));'],
    [30, 'IFCUNITASSIGNMENT', '#30=IFCUNITASSIGNMENT((#2));'],
    [40, 'IFCPROJECTEDCRS', "#40=IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+',$,$,$,#2);"],
    [41, 'IFCMAPCONVERSION', '#41=IFCMAPCONVERSION(#20,#40,1.,2.,3.,1.,0.,1.);'],
  ]);
}

/** Count `#N` references in the output that have no `#N=` definition. */
function findDanglingRefs(content: string): number[] {
  const defined = new Set<number>();
  for (const m of content.matchAll(/(^|\n)#(\d+)=/g)) defined.add(+m[2]);
  const dangling = new Set<number>();
  for (const m of content.matchAll(/#(\d+)/g)) {
    const id = +m[1];
    if (!defined.has(id)) dangling.add(id);
  }
  return [...dangling].sort((a, b) => a - b);
}

const SIMPLE_TYPE_INHERITANCE_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition[DesignTransferView]'),'2;1');
FILE_NAME('bonsai-wall.ifc','2026-03-05T16:26:36+01:00',(''),(''),'IfcOpenShell 0.8.4','Bonsai 0.8.4','Nobody');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('3hDMyWaBD34QvUUlT4RWFp',$,'My Project',$,$,$,$,(#14,#26),#9);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#4=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#5=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);
#6=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#7=IFCMEASUREWITHUNIT(IFCREAL(0.0174532925199433),#6);
#8=IFCCONVERSIONBASEDUNIT(#5,.PLANEANGLEUNIT.,'degree',#7);
#9=IFCUNITASSIGNMENT((#4,#2,#8,#3));
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCDIRECTION((0.,0.,1.));
#12=IFCDIRECTION((1.,0.,0.));
#13=IFCAXIS2PLACEMENT3D(#10,#11,#12);
#14=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#13,$);
#15=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#14,$,.MODEL_VIEW.,$);
#16=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis','Model',*,*,*,*,#14,$,.GRAPH_VIEW.,$);
#17=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Box','Model',*,*,*,*,#14,$,.MODEL_VIEW.,$);
#18=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Annotation','Model',*,*,*,*,#14,$,.SECTION_VIEW.,$);
#19=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Annotation','Model',*,*,*,*,#14,$,.ELEVATION_VIEW.,$);
#20=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Annotation','Model',*,*,*,*,#14,$,.MODEL_VIEW.,$);
#21=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Annotation','Model',*,*,*,*,#14,$,.PLAN_VIEW.,$);
#22=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Profile','Model',*,*,*,*,#14,$,.ELEVATION_VIEW.,$);
#23=IFCCARTESIANPOINT((0.,0.));
#24=IFCDIRECTION((1.,0.));
#25=IFCAXIS2PLACEMENT2D(#23,#24);
#26=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-05,#25,$);
#27=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis','Plan',*,*,*,*,#26,$,.GRAPH_VIEW.,$);
#28=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Plan',*,*,*,*,#26,$,.PLAN_VIEW.,$);
#29=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Annotation','Plan',*,*,*,*,#26,$,.PLAN_VIEW.,$);
#30=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Annotation','Plan',*,*,*,*,#26,$,.REFLECTED_PLAN_VIEW.,$);
#31=IFCSITE('1ys5Xwuxz8gPJk6N$NGhAG',$,'My Site',$,$,#54,$,$,$,$,$,$,$,$);
#37=IFCBUILDING('1dD_4AEJ59G9oTwHbSmmRt',$,'My Building',$,$,#60,$,$,$,$,$,$);
#43=IFCBUILDINGSTOREY('3k5u60s7r12OPKv1nruD6M',$,'My Storey',$,$,#66,$,$,$,$);
#49=IFCRELAGGREGATES('1RfFWrOFL6ced6gx07DFcL',$,$,$,#1,(#31));
#50=IFCCARTESIANPOINT((0.,0.,0.));
#51=IFCDIRECTION((0.,0.,1.));
#52=IFCDIRECTION((1.,0.,0.));
#53=IFCAXIS2PLACEMENT3D(#50,#51,#52);
#54=IFCLOCALPLACEMENT($,#53);
#55=IFCRELAGGREGATES('13VdlfCyD7IvzBfhQF8M3Y',$,$,$,#31,(#37));
#56=IFCCARTESIANPOINT((0.,0.,0.));
#57=IFCDIRECTION((0.,0.,1.));
#58=IFCDIRECTION((1.,0.,0.));
#59=IFCAXIS2PLACEMENT3D(#56,#57,#58);
#60=IFCLOCALPLACEMENT(#54,#59);
#61=IFCRELAGGREGATES('2wzboEKcj62wkpq4H3Go4A',$,$,$,#37,(#43));
#62=IFCCARTESIANPOINT((0.,0.,0.));
#63=IFCDIRECTION((0.,0.,1.));
#64=IFCDIRECTION((1.,0.,0.));
#65=IFCAXIS2PLACEMENT3D(#62,#63,#64);
#66=IFCLOCALPLACEMENT(#60,#65);
#67=IFCWALLTYPE('02noD_fgv7DRHMvfv0SV0w',$,'Unnamed',$,$,(#72,#114),$,$,$,.SOLIDWALL.);
#68=IFCMATERIAL('Unknown',$,$);
#69=IFCMATERIALLAYERSET((#71),$,$);
#70=IFCRELASSOCIATESMATERIAL('0GZpueOLHCp8ItZI8K9juZ',$,$,$,(#67),#69);
#71=IFCMATERIALLAYER(#68,0.1,$,$,$,$,$);
#72=IFCPROPERTYSET('18KOgExr53LPlg5lwhO6kc',$,'EPset_Parametric',$,(#73));
#73=IFCPROPERTYSINGLEVALUE('LayerSetDirection',$,IFCLABEL('AXIS2'),$);
#74=IFCWALL('2Z2BGIG3j5fRzbeoRb82Lt',$,'Wall',$,$,#87,#82,$,$);
#75=IFCRELCONTAINEDINSPATIALSTRUCTURE('0ks7WqP9P1T9HzMS3XRmfq',$,$,$,(#74),#43);
#76=IFCRELDEFINESBYTYPE('1w3sQ1jr1BZ9doHPwxb_Ot',$,$,$,(#74),#67);
#77=IFCMATERIALLAYERSETUSAGE(#69,.AXIS2.,.POSITIVE.,0.,$);
#78=IFCRELASSOCIATESMATERIAL('166pYvOfvEhwbgTPrP$zhW',$,$,$,(#74),#77);
#82=IFCPRODUCTDEFINITIONSHAPE($,$,(#113,#110));
#83=IFCCARTESIANPOINT((0.,0.,0.));
#84=IFCDIRECTION((0.,0.,1.));
#85=IFCDIRECTION((7.54979012640431E-08,0.999999999999997,0.));
#86=IFCAXIS2PLACEMENT3D(#83,#84,#85);
#87=IFCLOCALPLACEMENT(#66,#86);
#98=IFCPROPERTYSET('2uHe2P__j6SQdzI5aAl7dy',$,'EPset_Parametric',$,(#100));
#99=IFCRELDEFINESBYPROPERTIES('3RvuyBKU97PewBz7cjM$Si',$,$,$,(#74),#98);
#100=IFCPROPERTYSINGLEVALUE('Engine',$,IFCLABEL('Bonsai.DumbLayer2'),$);
#101=IFCCARTESIANPOINTLIST2D(((0.,0.),(0.,0.1),(6.50000000000002,0.1),(6.50000000000002,0.)));
#102=IFCINDEXEDPOLYCURVE(#101,(IFCLINEINDEX((1,2,3,4,1))),$);
#103=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#102);
#104=IFCCARTESIANPOINT((0.,0.,0.));
#105=IFCDIRECTION((0.,0.,1.));
#106=IFCDIRECTION((1.,0.,0.));
#107=IFCAXIS2PLACEMENT3D(#104,#105,#106);
#108=IFCDIRECTION((0.,0.,1.));
#109=IFCEXTRUDEDAREASOLID(#103,#107,#108,3.);
#110=IFCSHAPEREPRESENTATION(#15,'Body','SweptSolid',(#109));
#111=IFCCARTESIANPOINTLIST2D(((0.,0.),(6.50000000000002,0.)));
#112=IFCINDEXEDPOLYCURVE(#111,$,$);
#113=IFCSHAPEREPRESENTATION(#27,'Axis','Curve2D',(#112));
#114=IFCPROPERTYSET('3wkd_mjInDCfOthy7w_A6V',$,'Pset_WallCommon',$,(#115));
#115=IFCPROPERTYSINGLEVALUE('AcousticRating',$,IFCLABEL('This is Pset of the WallType'),$);
#116=IFCPROPERTYSET('1yqM3I0Wn6ah7BCQg6Cf_U',$,'Pset_Warranty',$,(#118));
#117=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1Mf',$,$,$,(#74),#116);
#118=IFCPROPERTYSINGLEVALUE('Exclusions',$,IFCTEXT('This is Pset of the Wall occurence'),$);
ENDSEC;
END-ISO-10303-21;`;

describe('StepExporter', () => {
  it('creates IfcProjectedCRS and IfcMapConversion from scratch when georeferencing is added', async () => {
    const parser = new IfcParser();
    const store = await parser.parseColumnar(new TextEncoder().encode(SIMPLE_TYPE_INHERITANCE_IFC).buffer);
    const exporter = new StepExporter(store);

    const result = exporter.export({
      schema: 'IFC4',
      applyMutations: true,
      georefMutations: {
        projectedCRS: {
          name: 'EPSG:2056',
          description: 'CH1903+ / LV95',
          geodeticDatum: 'CH1903+',
          mapProjection: 'Swiss Oblique Mercator 1995',
          mapUnit: 'METRE',
        },
        mapConversion: {
          eastings: 2600000,
          northings: 1200000,
          orthogonalHeight: 500,
          xAxisAbscissa: 0,
          xAxisOrdinate: 1,
          scale: 1,
        },
      },
    });

    const content = decode(result.content);
    expect(content).toContain("IFCPROJECTEDCRS('EPSG:2056','CH1903+ / LV95','CH1903+',$,'Swiss Oblique Mercator 1995',$,#");
    expect(content).toMatch(/IFCMAPCONVERSION\(#14,#\d+,2600000\.,1200000\.,500\.,0\.,1\.,1\.\);/);
    expect(content).toContain('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)');
    // A surviving context means nothing was refused — no spurious warning.
    expect(result.stats.warnings).toEqual([]);
  });

  it('prefers the 3D model representation context when creating IfcMapConversion', () => {
    const dataStore = buildMockDataStore([
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g',$,'Project',$,$,$,$,(#10,#20),#30);"],
      [10, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-05,#11,$);"],
      [11, 'IFCAXIS2PLACEMENT2D', "#11=IFCAXIS2PLACEMENT2D(#12,#13);"],
      [12, 'IFCCARTESIANPOINT', '#12=IFCCARTESIANPOINT((0.,0.));'],
      [13, 'IFCDIRECTION', '#13=IFCDIRECTION((1.,0.));'],
      [20, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);"],
      [21, 'IFCAXIS2PLACEMENT3D', "#21=IFCAXIS2PLACEMENT3D(#22,#23,#24);"],
      [22, 'IFCCARTESIANPOINT', '#22=IFCCARTESIANPOINT((0.,0.,0.));'],
      [23, 'IFCDIRECTION', '#23=IFCDIRECTION((0.,0.,1.));'],
      [24, 'IFCDIRECTION', '#24=IFCDIRECTION((1.,0.,0.));'],
      [30, 'IFCUNITASSIGNMENT', '#30=IFCUNITASSIGNMENT(());'],
    ]);

    const exporter = new StepExporter(dataStore);
    const result = exporter.export({
      schema: 'IFC4',
      applyMutations: true,
      georefMutations: {
        projectedCRS: { name: 'EPSG:2056', mapUnit: 'METRE' },
        mapConversion: { eastings: 2600000, northings: 1200000, orthogonalHeight: 500, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
      },
    });

    expect(decode(result.content)).toMatch(/IFCMAPCONVERSION\(#20,#\d+,2600000\.,1200000\.,500\.,1\.,0\.,1\.\);/);
    // Happy path: the conversion was written, so nothing was refused.
    expect(result.stats.warnings).toEqual([]);
  });

  describe('map conversion that cannot be written (#2067)', () => {
    // No IfcGeometricRepresentationContext anywhere, so there is no id the new
    // IfcMapConversion could use as SourceCRS. Skipping it is correct — writing
    // it would dangle — but the file that comes back is identical to one where
    // no map conversion was ever requested, so the refusal has to be returned.
    const NO_CONTEXT_ENTRIES: Array<[number, string, string]> = [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g',$,'Project',$,$,$,$,$,#30);"],
      [2, 'IFCSIUNIT', '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      [30, 'IFCUNITASSIGNMENT', '#30=IFCUNITASSIGNMENT((#2));'],
    ];

    it('reports the refusal when creating both the CRS and the conversion', () => {
      const dataStore = buildMockDataStore(NO_CONTEXT_ENTRIES);

      const result = new StepExporter(dataStore).export({
        schema: 'IFC4',
        applyMutations: true,
        georefMutations: {
          projectedCRS: { name: 'EPSG:1234', mapUnit: 'METRE' },
          mapConversion: { eastings: 2600000, northings: 1200000, orthogonalHeight: 500, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
        },
      });

      const content = decode(result.content);
      // A map conversion really was requested and the CRS really was written —
      // the absent IFCMAPCONVERSION is the thing under test, not a no-op export.
      expect(content).toContain("IFCPROJECTEDCRS('EPSG:1234'");
      expect(content).not.toContain('IFCMAPCONVERSION');
      expect(findDanglingRefs(content)).toEqual([]);
      expect(result.stats.warnings).toHaveLength(1);
      // `SourceCRS` is the substring that discriminates this refusal from the
      // TargetCRS one: `toContain('IfcMapConversion')` alone is satisfied by
      // either message, so it cannot tell the two refusals apart (#2105
      // review). Full equality pins the explanation, not merely that
      // something was reported.
      expect(result.stats.warnings[0]).toContain('SourceCRS');
      expect(result.stats.warnings[0]).toBe(
        'Cannot create IfcMapConversion: no IfcGeometricRepresentationContext is available to reference as SourceCRS. The IfcProjectedCRS is unaffected.',
      );
    });

    it('reports the refusal when the CRS already exists and only the conversion is new', () => {
      const dataStore = buildMockDataStore([
        ...NO_CONTEXT_ENTRIES,
        [40, 'IFCPROJECTEDCRS', "#40=IFCPROJECTEDCRS('EPSG:1234',$,$,$,$,$,#2);"],
      ]);

      const result = new StepExporter(dataStore).export({
        schema: 'IFC4',
        applyMutations: true,
        georefMutations: {
          mapConversion: { eastings: 2600000, northings: 1200000, orthogonalHeight: 500 },
        },
      });

      const content = decode(result.content);
      expect(content).toContain("#40=IFCPROJECTEDCRS('EPSG:1234'");
      expect(content).not.toContain('IFCMAPCONVERSION');
      expect(result.stats.warnings).toHaveLength(1);
      // On this path the export writes no IfcProjectedCRS at all — it
      // references the pre-existing #40. The message must not claim a CRS
      // was written, only that the conversion could not be (#2105 review).
      // Full equality pins the explanation to the same strength as the other
      // two refusal tests in this describe block (#2105 review round two).
      expect(result.stats.warnings[0]).not.toContain('was written');
      expect(result.stats.warnings[0]).toBe(
        'Cannot create IfcMapConversion: no IfcGeometricRepresentationContext is available to reference as SourceCRS. The IfcProjectedCRS is unaffected.',
      );
    });

    it('reports the refusal even when the delta export has nothing else to write', () => {
      const dataStore = buildMockDataStore([
        ...NO_CONTEXT_ENTRIES,
        [40, 'IFCPROJECTEDCRS', "#40=IFCPROJECTEDCRS('EPSG:1234',$,$,$,$,$,#2);"],
      ]);

      const result = new StepExporter(dataStore).export({
        schema: 'IFC4',
        applyMutations: true,
        deltaOnly: true,
        georefMutations: {
          mapConversion: { eastings: 2600000, northings: 1200000, orthogonalHeight: 500 },
        },
      });

      expect(decode(result.content)).not.toContain('IFCMAPCONVERSION');
      expect(result.stats.warnings).toHaveLength(1);
    });

    it('reports nothing when no georeferencing was requested', () => {
      const dataStore = buildMockDataStore(NO_CONTEXT_ENTRIES);

      const result = new StepExporter(dataStore).export({ schema: 'IFC4', applyMutations: true });

      expect(result.stats.warnings).toEqual([]);
    });

    it('refuses an unplanned map conversion when no IfcProjectedCRS exists or is requested (#11259)', () => {
      const dataStore = buildMockDataStore([
        ...NO_CONTEXT_ENTRIES,
        [50, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#50=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,$,$);"],
      ]);

      expect(() => new StepExporter(dataStore).export({
        schema: 'IFC4',
        applyMutations: true,
        georefMutations: {
          mapConversion: { eastings: 2600000, northings: 1200000, orthogonalHeight: 500 },
        },
      })).toThrow(new Error(
        'Georeferencing was not exported: Cannot create IfcMapConversion: no IfcProjectedCRS was requested and none exists in the file to reference as TargetCRS. Nothing was written.',
      ));
    });
  });

  it('recreates georeferencing the session deleted instead of editing the tombstone', () => {
    const dataStore = buildGeoreferencedMockDataStore();
    const mutationView = new MutablePropertyView(null, 'model-georef');
    mutationView.deleteEntity(40);
    mutationView.deleteEntity(41);

    const exporter = new StepExporter(dataStore, mutationView);
    const result = exporter.export({
      schema: 'IFC4',
      applyMutations: true,
      georefMutations: {
        projectedCRS: { name: 'EPSG:1234', mapUnit: 'METRE' },
        mapConversion: { eastings: 10, northings: 20, orthogonalHeight: 30, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
      },
    });

    const content = decode(result.content);
    // The tombstoned #40/#41 are never written, so the edit has to land on a
    // NEW pair — otherwise the georeferencing disappears from the file.
    expect(content).not.toContain('#40=');
    expect(content).not.toContain('#41=');
    expect(content).toContain("IFCPROJECTEDCRS('EPSG:1234'");
    expect(content).toMatch(/IFCMAPCONVERSION\(#20,#\d+,10\.,20\.,30\.,1\.,0\.,1\.\);/);
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('recreates a deleted IfcMapConversion while keeping the surviving IfcProjectedCRS', () => {
    const dataStore = buildGeoreferencedMockDataStore();
    const mutationView = new MutablePropertyView(null, 'model-georef');
    mutationView.deleteEntity(41);

    const exporter = new StepExporter(dataStore, mutationView);
    const result = exporter.export({
      schema: 'IFC4',
      applyMutations: true,
      georefMutations: {
        mapConversion: { eastings: 10, northings: 20, orthogonalHeight: 30, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
      },
    });

    const content = decode(result.content);
    expect(content).not.toContain('#41=');
    expect(content).toMatch(/IFCMAPCONVERSION\(#20,#40,10\.,20\.,30\.,1\.,0\.,1\.\);/);
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('writes an unquoted STEP real when setting a MapConversion field that was previously $ (#2724)', () => {
    // OrthogonalHeight, XAxisAbscissa, XAxisOrdinate and Scale are all
    // OPTIONAL in IFC4, so a real file can legally carry `$` there. The
    // named-attribute rewrite path (`serializeNamedAttribute` ->
    // `serializeAttributeValue`) infers REAL-vs-string formatting from the
    // token being replaced; when that token is `$` there is no numeric
    // token to key off, and the fallback must still emit an unquoted STEP
    // real, not a quoted string.
    const dataStore = buildMockDataStore([
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g',$,'Project',$,$,$,$,(#20),#30);"],
      [2, 'IFCSIUNIT', '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      [20, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);"],
      [21, 'IFCAXIS2PLACEMENT3D', '#21=IFCAXIS2PLACEMENT3D(#22,#23,#24);'],
      [22, 'IFCCARTESIANPOINT', '#22=IFCCARTESIANPOINT((0.,0.,0.));'],
      [23, 'IFCDIRECTION', '#23=IFCDIRECTION((0.,0.,1.));'],
      [24, 'IFCDIRECTION', '#24=IFCDIRECTION((1.,0.,0.));'],
      [30, 'IFCUNITASSIGNMENT', '#30=IFCUNITASSIGNMENT((#2));'],
      [40, 'IFCPROJECTEDCRS', "#40=IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+',$,$,$,#2);"],
      // OrthogonalHeight is `$` in the source file — schema-legal, and the
      // exact shape a real project's file has before anyone sets it.
      [41, 'IFCMAPCONVERSION', '#41=IFCMAPCONVERSION(#20,#40,1.,2.,$,1.,0.,1.);'],
    ]);

    const exporter = new StepExporter(dataStore);
    const result = exporter.export({
      schema: 'IFC4',
      applyMutations: true,
      georefMutations: {
        mapConversion: { orthogonalHeight: 12345 },
      },
    });

    const content = decode(result.content);
    const mcLine = content.match(/#41=IFCMAPCONVERSION\([^;]*\);/)?.[0] ?? '';
    // An unquoted STEP real, not `'12345.'` / `'12345'` — IFC4
    // OrthogonalHeight is IfcLengthMeasure, a REAL, not a string.
    expect(mcLine).toBe('#41=IFCMAPCONVERSION(#20,#40,1.,2.,12345.,1.,0.,1.);');
  });

  it('writes an authored non-unit XAxisAbscissa/XAxisOrdinate ratio exactly as authored (#6700)', () => {
    // The pair is a DIRECTION and the viewer's projection arithmetic
    // normalises it when it USES it, but the exporter must keep the vector the
    // author wrote (here ratio 2, and 3:4) rather than a normalised (1, 0) or
    // (0.6, 0.8). An edit to an unrelated field must not touch the axis either.
    const dataStore = buildMockDataStore([
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g',$,'Project',$,$,$,$,(#20),#30);"],
      [2, 'IFCSIUNIT', '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      [20, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);"],
      [21, 'IFCAXIS2PLACEMENT3D', '#21=IFCAXIS2PLACEMENT3D(#22,#23,#24);'],
      [22, 'IFCCARTESIANPOINT', '#22=IFCCARTESIANPOINT((0.,0.,0.));'],
      [23, 'IFCDIRECTION', '#23=IFCDIRECTION((0.,0.,1.));'],
      [24, 'IFCDIRECTION', '#24=IFCDIRECTION((1.,0.,0.));'],
      [30, 'IFCUNITASSIGNMENT', '#30=IFCUNITASSIGNMENT((#2));'],
      [40, 'IFCPROJECTEDCRS', "#40=IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+',$,$,$,#2);"],
      [41, 'IFCMAPCONVERSION', '#41=IFCMAPCONVERSION(#20,#40,1.,2.,3.,2.,0.,1.);'],
    ]);

    const untouched = new StepExporter(dataStore).export({
      schema: 'IFC4',
      applyMutations: true,
      georefMutations: { mapConversion: { eastings: 10 } },
    });
    expect(decode(untouched.content).match(/#41=IFCMAPCONVERSION\([^;]*\);/)?.[0])
      .toBe('#41=IFCMAPCONVERSION(#20,#40,10.,2.,3.,2.,0.,1.);');

    const edited = new StepExporter(dataStore).export({
      schema: 'IFC4',
      applyMutations: true,
      georefMutations: { mapConversion: { xAxisAbscissa: 3, xAxisOrdinate: 4 } },
    });
    expect(decode(edited.content).match(/#41=IFCMAPCONVERSION\([^;]*\);/)?.[0])
      .toBe('#41=IFCMAPCONVERSION(#20,#40,1.,2.,3.,3.,4.,1.);');
  });

  it('never points new georeferencing at a deleted context or length unit', () => {
    const dataStore = buildMockDataStore([
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g',$,'Project',$,$,$,$,(#20,#25),#30);"],
      [2, 'IFCSIUNIT', '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      [20, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);"],
      [21, 'IFCAXIS2PLACEMENT3D', '#21=IFCAXIS2PLACEMENT3D(#22,#23,#24);'],
      [22, 'IFCCARTESIANPOINT', '#22=IFCCARTESIANPOINT((0.,0.,0.));'],
      [23, 'IFCDIRECTION', '#23=IFCDIRECTION((0.,0.,1.));'],
      [24, 'IFCDIRECTION', '#24=IFCDIRECTION((1.,0.,0.));'],
      [25, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#25=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);"],
      [30, 'IFCUNITASSIGNMENT', '#30=IFCUNITASSIGNMENT((#2));'],
    ]);
    const mutationView = new MutablePropertyView(null, 'model-georef');
    mutationView.deleteEntity(20);
    mutationView.deleteEntity(2);

    const exporter = new StepExporter(dataStore, mutationView);
    const result = exporter.export({
      schema: 'IFC4',
      applyMutations: true,
      georefMutations: {
        projectedCRS: { name: 'EPSG:1234', mapUnit: 'METRE' },
        mapConversion: { eastings: 10, northings: 20, orthogonalHeight: 30, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
      },
    });

    const content = decode(result.content);
    // SourceCRS falls through to the surviving context, and the map unit is
    // synthesised rather than reusing the tombstoned #2.
    expect(content).toMatch(/IFCMAPCONVERSION\(#25,#\d+,10\.,20\.,30\.,1\.,0\.,1\.\);/);
    const crsLine = content.match(/#\d+=IFCPROJECTEDCRS\([^;]*\);/)?.[0] ?? '';
    expect(crsLine).toContain("'EPSG:1234'");
    expect(crsLine).not.toContain('#2)');
    const newUnitId = Number(crsLine.match(/#(\d+)\);$/)?.[1]);
    expect(content).toContain(`#${newUnitId}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`);
  });
});

/**
 * The corpus and session helpers the two nomination-count blocks below came
 * with, from `delta-modification-count.test.ts` (#2462) and
 * `attribute-nomination-effect.test.ts` (#2483). The two files' base corpora
 * differ — the delta one carries an `IfcMapConversion`, the nomination one an
 * `IfcProjectedCRS` whose `Name` a no-op edit rewrites — so both are kept.
 */
const CRS_ID = 40;
const MAP_CONVERSION_ID = 41;
/** The `Name` the IfcProjectedCRS is already carrying in both corpora. */
const CRS_NAME = 'EPSG:1000';

const DELTA_BASE_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition[DesignTransferView]'),'2;1');
FILE_NAME('base.ifc','2026-08-08T10:00:00+01:00',(''),(''),'ifc-lite','ifc-lite','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'My Project',$,$,$,$,$,$);
#5=IFCWALLTYPE('0OSuGGYUFyIf0LtE29OSuT',$,'WT1',$,$,(#30),$,$,$,.STANDARD.);
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Existing Wall',$,$,$,$,$,$);
#30=IFCPROPERTYSET('0OSuGGYUFyIf0LtE29OSuP',$,'Pset_TypeOwned',$,(#31));
#31=IFCPROPERTYSINGLEVALUE('Foo',$,IFCTEXT('old'),$);
#50=IFCPROPERTYSET('0OSuGGYUFyIf0LtE29OSuQ',$,'Pset_WallCommon',$,(#51));
#51=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#52=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OSuR',$,$,$,(#8),#50);
#40=IFCPROJECTEDCRS('${CRS_NAME}',$,$,$,$,$,$);
#41=IFCMAPCONVERSION($,#40,1000.,2000.,0.,$,$,$);
ENDSEC;
END-ISO-10303-21;`;

const NOMINATION_BASE_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition[DesignTransferView]'),'2;1');
FILE_NAME('base.ifc','2026-08-08T10:00:00+01:00',(''),(''),'ifc-lite','ifc-lite','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'My Project',$,$,$,$,$,$);
#5=IFCWALLTYPE('0OSuGGYUFyIf0LtE29OSuT',$,'WT1',$,$,(#30),$,$,$,.STANDARD.);
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Existing Wall',$,$,$,$,$,$);
#30=IFCPROPERTYSET('0OSuGGYUFyIf0LtE29OSuP',$,'Pset_TypeOwned',$,(#31));
#31=IFCPROPERTYSINGLEVALUE('Foo',$,IFCTEXT('old'),$);
#40=IFCPROJECTEDCRS('${CRS_NAME}',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;`;

async function parseDeltaBase(): Promise<IfcDataStore> {
  return new IfcParser().parseColumnar(toArrayBuffer(new TextEncoder().encode(DELTA_BASE_IFC)));
}

async function parseNominationBase(): Promise<IfcDataStore> {
  return new IfcParser().parseColumnar(toArrayBuffer(new TextEncoder().encode(NOMINATION_BASE_IFC)));
}

function newSession(store: IfcDataStore) {
  const view = new MutablePropertyView(null, 'test-model');
  return { view, editor: new StoreEditor(store, view) };
}

describe('deltaOnly modification count vs what the delta contains', () => {
  it('a georeferencing edit to an EXISTING IfcProjectedCRS claims nothing either', async () => {
    const store = await parseDeltaBase();
    const { view } = newSession(store);

    // Queued as attribute edits against #40, which only the skipped
    // source-iteration pass would write.
    const result = new StepExporter(store, view).export({
      schema: 'IFC4',
      deltaOnly: true,
      georefMutations: { projectedCRS: { name: 'EPSG:2056' } },
    });
    const text = new TextDecoder().decode(result.content);

    expect(dataEntityLines(text)).toEqual([]);
    expect(headerClaimedModifications(text)).toBeNull();
    expect(result.stats.modifiedEntityCount).toBe(0);
    expect(result.stats.warnings.join('\n')).toContain(`#${CRS_ID}`);
    expect(result.stats.warnings.join('\n')).toContain('georeferencing edits');
  });

  it('a georeferencing edit to an EXISTING IfcMapConversion claims nothing either', async () => {
    const store = await parseDeltaBase();
    const { view } = newSession(store);

    // The map-conversion branch is a SECOND nomination site with the same
    // shape, and nothing pinned it: deleted, a delta claimed a modification for
    // #41 over an empty DATA section again, with the suite green.
    const result = new StepExporter(store, view).export({
      schema: 'IFC4',
      deltaOnly: true,
      georefMutations: { mapConversion: { eastings: 12345, northings: 67890 } },
    });
    const text = new TextDecoder().decode(result.content);

    expect(dataEntityLines(text)).toEqual([]);
    expect(headerClaimedModifications(text)).toBeNull();
    expect(result.stats.modifiedEntityCount).toBe(0);
    expect(result.stats.warnings.join('\n')).toContain(`#${MAP_CONVERSION_ID}`);
    expect(result.stats.warnings.join('\n')).toContain('georeferencing edits');
  });
});

describe('full (non-delta) export is unchanged by the delta fix', () => {
  it('a georeferencing edit to an existing CRS still counts and still lands', async () => {
    const store = await parseDeltaBase();
    const { view } = newSession(store);

    // Every field the modify-existing-CRS branch can set, each a distinct
    // non-interchangeable value so a positional swap would be observable.
    const result = new StepExporter(store, view).export({
      schema: 'IFC4',
      georefMutations: {
        projectedCRS: {
          name: 'EPSG:2056',
          description: 'LV95 Modified',
          geodeticDatum: 'CH1903+',
          verticalDatum: 'LN02',
          mapProjection: 'Swiss Oblique Mercator 1995',
          mapZone: '32N',
        },
      },
    });
    const text = new TextDecoder().decode(result.content);

    expect(text).toContain(
      `#${CRS_ID}=IFCPROJECTEDCRS('EPSG:2056','LV95 Modified','CH1903+','LN02','Swiss Oblique Mercator 1995','32N',$);`,
    );
    expect(result.stats.modifiedEntityCount).toBe(1);
  });

  it('a georeferencing edit to an existing IfcMapConversion still counts and still lands', async () => {
    const store = await parseDeltaBase();
    const { view } = newSession(store);

    // Same shape as the CRS case above, for the sibling modify branch: every
    // settable field, each a distinct value so a transposed pair would fail.
    const result = new StepExporter(store, view).export({
      schema: 'IFC4',
      georefMutations: {
        mapConversion: {
          eastings: 2650000,
          northings: 1250000,
          orthogonalHeight: 555,
          xAxisAbscissa: 0.1,
          xAxisOrdinate: 0.2,
          scale: 0.9999,
        },
      },
    });
    const text = new TextDecoder().decode(result.content);

    expect(text).toContain(
      `#${MAP_CONVERSION_ID}=IFCMAPCONVERSION($,#${CRS_ID},2650000.,1250000.,555.,0.1,0.2,0.9999);`,
    );
    expect(result.stats.modifiedEntityCount).toBe(1);
  });
});

describe('a georeferencing edit is the same site with the same signal', () => {
  it('writing the Name the IfcProjectedCRS already has claims nothing', async () => {
    // The georef branch queues its fields into the very same
    // `modifiedAttributes` map and its `changed` flag is INTENT — a field was
    // supplied, not a field that differs. Found in the same sweep as #2483's
    // two cases and fixed with them, since it is the same mechanism one site
    // over.
    const store = await parseNominationBase();
    const view = new MutablePropertyView(null, 'test-model');

    const result = new StepExporter(store, view).export({
      schema: 'IFC4',
      georefMutations: { projectedCRS: { name: CRS_NAME } },
    });
    const text = new TextDecoder().decode(result.content);

    const crsLine = text.split('\n').map((l) => l.trim()).find((l) => l.startsWith(`#${CRS_ID}=`));
    expect(crsLine).toBe(`#${CRS_ID}=IFCPROJECTEDCRS('${CRS_NAME}',$,$,$,$,$,$);`);
    expect(result.stats.modifiedEntityCount).toBe(0);
    expect(headerClaimedModifications(text)).toBeNull();
  });

  it('writing a DIFFERENT Name still counts and still lands', async () => {
    const store = await parseNominationBase();
    const view = new MutablePropertyView(null, 'test-model');

    const result = new StepExporter(store, view).export({
      schema: 'IFC4',
      georefMutations: { projectedCRS: { name: 'EPSG:2056' } },
    });
    const text = new TextDecoder().decode(result.content);

    expect(text).toContain(`#${CRS_ID}=IFCPROJECTEDCRS('EPSG:2056'`);
    expect(result.stats.modifiedEntityCount).toBe(1);
  });

  it('writing a DIFFERENT Eastings on IfcMapConversion still counts and still lands', async () => {
    // The MapConversion branch queues into the same `modifiedAttributes` map
    // as the CRS branch above and gates its nomination the same way
    // (`hasEmittableHostBytes`) — this is that branch's own sibling case,
    // parallel to the CRS one directly above it. Uses the delta corpus, which
    // is the one of the two that carries an `IfcMapConversion` (#41).
    const store = await parseDeltaBase();
    const view = new MutablePropertyView(null, 'test-model');

    const result = new StepExporter(store, view).export({
      schema: 'IFC4',
      georefMutations: { mapConversion: { eastings: 1500 } },
    });
    const text = new TextDecoder().decode(result.content);

    expect(text).toContain(`#${MAP_CONVERSION_ID}=IFCMAPCONVERSION($,#${CRS_ID},1500.`);
    expect(result.stats.modifiedEntityCount).toBe(1);
  });
});

/**
 * Every `#N=` in an export must be defined exactly once.
 *
 * `findDanglingRefs` above answers the other half of referential integrity —
 * "is every reference satisfied" — and cannot answer this one, by
 * construction: it collects defined ids into a `Set`, so a second definition
 * of the same id is absorbed silently rather than flagged. Fed an export that
 * defines `#76` twice, it returns `[]`.
 *
 * The failure this guards against is a refactor of the express-id counter.
 * `StepExporter` mints new ids from ONE instance field, through two closures —
 * `allocateExpressId: () => this.nextExpressId++` in `georefContext()` and
 * again in `propertySetContext()`. Capturing that counter's VALUE instead of
 * closing over the field gives each builder its own sequence starting from the
 * same base, and the two paths then mint the same ids. The output stays
 * well-formed STEP and every reference still resolves — it just means two
 * different entities now, which is why nothing else in the suite notices.
 *
 * That is why #2475 left both of those builders on the class while moving the
 * forwarding ones out; see `step-export-contexts.ts`.
 */
function duplicateDefinedIds(content: string): number[] {
  // Anchored to start-of-line: every entity is written on its own line, so a
  // `#N` appearing mid-line is a REFERENCE inside another entity's argument
  // list and must not be counted as a definition.
  const seen = new Set<number>();
  const dupes = new Set<number>();
  for (const m of content.matchAll(/^#(\d+)\s*=/gm)) {
    const id = Number(m[1]);
    if (seen.has(id)) dupes.add(id);
    seen.add(id);
  }
  return [...dupes].sort((a, b) => a - b);
}

describe('express ids are unique across an export that allocates on both paths', () => {
  it('mints distinct ids for generated psets and for created georeferencing', async () => {
    // Both allocating paths must run in ONE export or this pins nothing: the
    // georef path mints IfcProjectedCRS/IfcMapConversion, the property path
    // mints the pset trio. A fixture exercising only one cannot collide.
    const store = await new IfcParser().parseColumnar(
      new TextEncoder().encode(SIMPLE_TYPE_INHERITANCE_IFC).buffer,
    );
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor((id: number) => extractPropertiesOnDemand(store, id));
    view.setProperty(74, 'Pset_WallCommon', 'IsExternal', true, PropertyValueType.Boolean);

    const result = new StepExporter(store, view).export({
      schema: 'IFC4',
      applyMutations: true,
      georefMutations: {
        projectedCRS: {
          name: 'EPSG:2056',
          description: 'CH1903+ / LV95',
          geodeticDatum: 'CH1903+',
          mapProjection: 'Swiss Oblique Mercator 1995',
          mapUnit: 'METRE',
        },
        mapConversion: {
          eastings: 2600000,
          northings: 1200000,
          orthogonalHeight: 500,
          xAxisAbscissa: 0,
          xAxisOrdinate: 1,
          scale: 1,
        },
      },
    });

    const content = decode(result.content);

    // The fixture is only meaningful if both paths actually emitted.
    expect(content).toContain('IFCPROJECTEDCRS(');
    expect(content).toContain('IFCMAPCONVERSION(');
    // Not `IFCPROPERTYSET(`: this fixture already defines four of those and a
    // full export ships them verbatim, so that assertion would hold even if
    // the generated-pset path emitted nothing -- leaving the duplicate check
    // covering the georef path alone. `IsExternal` appears nowhere in the
    // source, so it can only have come from the path this test needs to run.
    expect(content).toContain("IFCPROPERTYSINGLEVALUE('IsExternal'");

    expect(duplicateDefinedIds(content)).toEqual([]);
    // The other half of integrity still holds, so a "fix" that removed a
    // duplicate by dropping a definition would not pass either.
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('counts a repeated definition as a duplicate, so the check can fail', () => {
    // The check itself has to be falsifiable, and has to tell a definition
    // from a reference — otherwise the assertion above is decoration.
    expect(duplicateDefinedIds('#7=IFCWALL($);\n#8=IFCSLAB($);\n#7=IFCBEAM($);\n')).toEqual([7]);
    expect(duplicateDefinedIds('#7=IFCWALL($);\n#9=IFCREL(#7,#7);\n')).toEqual([]);
  });
});

/**
 * `EffectiveEntityIndex.byType` is keyed by the RAW STEP type name, so asking
 * for `IFCMAPCONVERSION` alone does not find IFC4X3's concrete subtype
 * `IfcMapConversionScaled`. A file carrying one then looked to the exporter
 * like a file with no map conversion at all, and a create branch emitted a
 * SECOND coordinate operation against the same source CRS while the file's own
 * one stayed put. Same defect shape as #3229 / #3232.
 */
describe('StepExporter georeferencing — IfcMapConversionScaled', () => {
  /** The georeferenced fixture, but with the IFC4X3 scaled spelling at `#41`. */
  function buildScaledGeoreferencedMockDataStore(): IfcDataStore {
    return buildMockDataStore([
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g',$,'Project',$,$,$,$,(#20),#30);"],
      [2, 'IFCSIUNIT', '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      [20, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);"],
      [21, 'IFCAXIS2PLACEMENT3D', '#21=IFCAXIS2PLACEMENT3D(#22,#23,#24);'],
      [22, 'IFCCARTESIANPOINT', '#22=IFCCARTESIANPOINT((0.,0.,0.));'],
      [23, 'IFCDIRECTION', '#23=IFCDIRECTION((0.,0.,1.));'],
      [24, 'IFCDIRECTION', '#24=IFCDIRECTION((1.,0.,0.));'],
      [30, 'IFCUNITASSIGNMENT', '#30=IFCUNITASSIGNMENT((#2));'],
      [40, 'IFCPROJECTEDCRS', "#40=IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+',$,$,$,#2);"],
      [41, 'IFCMAPCONVERSIONSCALED', '#41=IFCMAPCONVERSIONSCALED(#20,#40,1.,2.,3.,1.,0.,1.,1.,1.,1.);'],
    ]);
  }

  it('a factor triple that is not all finite numbers is refused as a whole: no factor of an existing scaled record is edited', () => {
    for (const factors of [{ factorX: Number.NaN, factorY: 2, factorZ: 3 }, { factorX: 'abc', factorY: 2, factorZ: 3 }, { factorX: Infinity, factorY: 2, factorZ: 3 }]) {
      const result = new StepExporter(buildScaledGeoreferencedMockDataStore()).export({
        schema: 'IFC4', applyMutations: true,
        georefMutations: { mapConversion: { eastings: 9999, ...factors } as never },
      });
      // The position edit still applies; the factors stay exactly as the file has them (none of the three is written).
      expect(decode(result.content)).toContain('#41=IFCMAPCONVERSIONSCALED(#20,#40,9999.,2.,3.,1.,0.,1.,1.,1.,1.);');
      expect(result.stats.georeferencingWarnings?.join('\n')).toMatch(/must be finite numbers/);
    }
  });

  it('edits the scaled record in place instead of emitting a second conversion', () => {
    const exporter = new StepExporter(buildScaledGeoreferencedMockDataStore());
    const result = exporter.export({
      schema: 'IFC4',
      applyMutations: true,
      georefMutations: { mapConversion: { eastings: 9999, northings: 8888 } },
    });
    const content = decode(result.content);

    // The file's own record carries the edit — applied by attribute NAME,
    // which the subtype inherits unchanged — and its FactorX/Y/Z tail is
    // untouched.
    expect(content).toContain('#41=IFCMAPCONVERSIONSCALED(#20,#40,9999.,8888.,3.,1.,0.,1.,1.,1.,1.);');

    // And no rival conversion was invented beside it. The open paren keeps
    // this from matching the scaled spelling.
    expect(content).not.toMatch(/=IFCMAPCONVERSION\(/);
    expect(findDanglingRefs(content)).toEqual([]);
    expect(duplicateDefinedIds(content)).toEqual([]);
  });

  it('writes FactorX/Y/Z onto an existing IfcMapConversionScaled by name', () => {
    const exporter = new StepExporter(buildScaledGeoreferencedMockDataStore());
    const result = exporter.export({
      schema: 'IFC4X3',
      applyMutations: true,
      georefMutations: { mapConversion: { factorX: 0.5, factorY: 0.25, factorZ: 2 } },
    });
    expect(decode(result.content)).toContain('#41=IFCMAPCONVERSIONSCALED(#20,#40,1.,2.,3.,1.,0.,1.,0.5,0.25,2.);');
    expect(result.stats.warnings ?? []).toEqual([]);
  });

  it('creates IfcMapConversionScaled when all three factors are requested', () => {
    const dataStore = buildMockDataStore([
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g',$,'Project',$,$,$,$,(#20),#30);"],
      [2, 'IFCSIUNIT', '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      [20, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);"],
      [21, 'IFCAXIS2PLACEMENT3D', '#21=IFCAXIS2PLACEMENT3D(#22,$,$);'],
      [22, 'IFCCARTESIANPOINT', '#22=IFCCARTESIANPOINT((0.,0.,0.));'],
      [30, 'IFCUNITASSIGNMENT', '#30=IFCUNITASSIGNMENT((#2));'],
    ]);
    const result = new StepExporter(dataStore).export({
      schema: 'IFC4X3',
      applyMutations: true,
      georefMutations: {
        projectedCRS: { name: 'EPSG:2056', mapUnit: 'METRE' },
        mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3, factorX: 0.9, factorY: 0.8, factorZ: 1 },
      },
    });
    const content = decode(result.content);
    expect(content).toMatch(/=IFCMAPCONVERSIONSCALED\(#20,#\d+,1\.,2\.,3\.,\$,\$,\$,0\.9,0\.8,1\.\);/);
    expect(content).not.toMatch(/=IFCMAPCONVERSION\(/);
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('writes one factor onto an existing IfcMapConversionScaled and keeps the others (#14852)', () => {
    const run = (mapConversion: object) => new StepExporter(buildScaledGeoreferencedMockDataStore()).export({
      schema: 'IFC4X3', applyMutations: true, georefMutations: { mapConversion } as never,
    });
    const one = run({ factorX: 3, factorZ: null });
    expect(decode(one.content)).toContain('#41=IFCMAPCONVERSIONSCALED(#20,#40,1.,2.,3.,1.,0.,1.,3.,1.,1.);');
    expect(one.stats.warnings ?? []).toEqual([]);
    const both = run({ eastings: 9, factorY: 0.5, factorZ: 2 });
    expect(decode(both.content)).toContain('#41=IFCMAPCONVERSIONSCALED(#20,#40,9.,2.,3.,1.,0.,1.,1.,0.5,2.);');
    expect(both.stats.warnings ?? []).toEqual([]);
    const unusable = run({ factorX: 3, factorY: 'abc' });
    expect(decode(unusable.content)).toContain('#41=IFCMAPCONVERSIONSCALED(#20,#40,1.,2.,3.,1.,0.,1.,1.,1.,1.);');
    expect(unusable.stats.warnings?.join('\n')).toMatch(/must be finite numbers/);
  });

  it('refuses a partial factor triple for a new record, and factors on a plain IfcMapConversion, with a warning', () => {

    const plain = buildMockDataStore([
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g',$,'Project',$,$,$,$,(#20),#30);"],
      [2, 'IFCSIUNIT', '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      [20, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);"],
      [21, 'IFCAXIS2PLACEMENT3D', '#21=IFCAXIS2PLACEMENT3D(#22,$,$);'],
      [22, 'IFCCARTESIANPOINT', '#22=IFCCARTESIANPOINT((0.,0.,0.));'],
      [30, 'IFCUNITASSIGNMENT', '#30=IFCUNITASSIGNMENT((#2));'],
      [40, 'IFCPROJECTEDCRS', "#40=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#2);"],
      [41, 'IFCMAPCONVERSION', '#41=IFCMAPCONVERSION(#20,#40,1.,2.,3.,$,$,$);'],
    ]);
    const onPlain = new StepExporter(plain).export({
      schema: 'IFC4X3', applyMutations: true, georefMutations: { mapConversion: { factorX: 1, factorY: 1, factorZ: 1 } },
    });
    expect(decode(onPlain.content)).toContain('#41=IFCMAPCONVERSION(#20,#40,1.,2.,3.,$,$,$);');
    expect(onPlain.stats.warnings?.join('\n')).toMatch(/exist only on IfcMapConversionScaled/);
    const partialOnPlain = new StepExporter(plain).export({
      schema: 'IFC4X3', applyMutations: true, georefMutations: { mapConversion: { factorX: 3 } },
    });
    expect(decode(partialOnPlain.content)).toContain('#41=IFCMAPCONVERSION(#20,#40,1.,2.,3.,$,$,$);');
    expect(partialOnPlain.stats.warnings?.join('\n')).toMatch(/FactorX, FactorY and FactorZ are all mandatory/);
  });

  it('still creates a conversion when the file genuinely has none', () => {
    // The control. Widening the lookup must not disable the create path for a
    // file that really is missing a map conversion — otherwise the assertion
    // above could be satisfied by an exporter that stopped creating anything.
    const dataStore = buildMockDataStore([
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g',$,'Project',$,$,$,$,(#20),#30);"],
      [2, 'IFCSIUNIT', '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      [20, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);"],
      [21, 'IFCAXIS2PLACEMENT3D', '#21=IFCAXIS2PLACEMENT3D(#22,#23,#24);'],
      [22, 'IFCCARTESIANPOINT', '#22=IFCCARTESIANPOINT((0.,0.,0.));'],
      [23, 'IFCDIRECTION', '#23=IFCDIRECTION((0.,0.,1.));'],
      [24, 'IFCDIRECTION', '#24=IFCDIRECTION((1.,0.,0.));'],
      [30, 'IFCUNITASSIGNMENT', '#30=IFCUNITASSIGNMENT((#2));'],
      [40, 'IFCPROJECTEDCRS', "#40=IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+',$,$,$,#2);"],
    ]);
    const result = new StepExporter(dataStore).export({
      schema: 'IFC4',
      applyMutations: true,
      georefMutations: { mapConversion: { eastings: 9999, northings: 8888, orthogonalHeight: 7 } },
    });
    const content = decode(result.content);

    expect(content).toMatch(/=IFCMAPCONVERSION\(#20,#40,9999\.,8888\.,7\.,/);
    expect(findDanglingRefs(content)).toEqual([]);
    expect(duplicateDefinedIds(content)).toEqual([]);
  });

  describe('the exporter takes no georeferencing decision the planner already made (audit)', () => {
    const store = () => buildMockDataStore([
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g',$,'Project',$,$,$,$,(#20,#25),#30);"],
      [2, 'IFCSIUNIT', '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      [20, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);"],
      [21, 'IFCAXIS2PLACEMENT3D', '#21=IFCAXIS2PLACEMENT3D(#22,#23,#24);'],
      [22, 'IFCCARTESIANPOINT', '#22=IFCCARTESIANPOINT((0.,0.,0.));'],
      [23, 'IFCDIRECTION', '#23=IFCDIRECTION((0.,0.,1.));'],
      [24, 'IFCDIRECTION', '#24=IFCDIRECTION((1.,0.,0.));'],
      [25, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#25=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',3,1.E-05,#21,$);"],
      [30, 'IFCUNITASSIGNMENT', '#30=IFCUNITASSIGNMENT((#2));'],
    ]);
    const mc = { eastings: 1, northings: 2, orthogonalHeight: 3 };
    const run = (georefMutations: object) => new StepExporter(store()).export({ schema: 'IFC4', applyMutations: true, georefMutations: georefMutations as never });

    it('writes a fresh unit for the map unit, never the project unit entity', () => {
      const text = decode(run({ projectedCRS: { name: 'X', mapUnit: 'METRE' }, mapConversion: mc }).content);
      const crs = /IFCPROJECTEDCRS\('X',\$,\$,\$,\$,\$,#(\d+)\)/.exec(text);
      expect(crs).not.toBeNull();
      expect(Number(crs![1])).not.toBe(2);
      expect(text).toMatch(new RegExp(`#${crs![1]}=IFCSIUNIT\\(\\*,\\.LENGTHUNIT\\.,\\$,\\.METRE\\.\\);`));
    });

    it('converts from the SourceCRS the planner named, not the one the file would pick', () => {
      const text = decode(run({ projectedCRS: { name: 'X', mapUnit: 'METRE' }, mapConversion: mc, sourceCrs: [25] }).content);
      expect(text).toMatch(/IFCMAPCONVERSION\(#25,#/);
    });

    it('takes the first named SourceCRS that is still a representation context', () => {
      const text = decode(run({ projectedCRS: { name: 'X', mapUnit: 'METRE' }, mapConversion: mc, sourceCrs: [2, 99, 25, 20] }).content);
      expect(text).toMatch(/IFCMAPCONVERSION\(#25,#/);
    });

    it('an empty SourceCRS list is no list: the file\'s own pick is used, as in the Rust writer', () => {
      const text = decode(run({ projectedCRS: { name: 'X', mapUnit: 'METRE' }, mapConversion: mc, sourceCrs: [] }).content);
      expect(text).toMatch(/IFCMAPCONVERSION\(#20,#/);
    });

    it('a null factor is a factor nobody gave: partial triple, no Factor written as 0', () => {
      const result = run({ projectedCRS: { name: 'X', mapUnit: 'METRE' }, mapConversion: { ...mc, factorX: null, factorY: 1, factorZ: 1 } });
      expect(decode(result.content)).not.toMatch(/IFCMAPCONVERSIONSCALED/);
      expect(result.stats.georeferencingWarnings?.join('\n')).toMatch(/mandatory/);
    });

    it('refuses a named SourceCRS that is not a representation context, writing no conversion', () => {
      const result = run({ projectedCRS: { name: 'X', mapUnit: 'METRE' }, mapConversion: mc, sourceCrs: [2] });
      expect(decode(result.content)).not.toMatch(/=IFCMAPCONVERSION/);
      expect(result.stats.georeferencingWarnings?.length).toBeGreaterThan(0);
    });
  });

  it('writes CRS text as text on an in-place edit: `$`, `*` and `#12` stay strings, only empty clears the slot', () => {
    const dataStore = buildMockDataStore([
      [2, 'IFCSIUNIT', '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      [40, 'IFCPROJECTEDCRS', "#40=IFCPROJECTEDCRS('EPSG:2056','keep',$,$,$,$,#2);"],
    ]);
    const result = new StepExporter(dataStore).export({
      schema: 'IFC4', applyMutations: true,
      georefMutations: { projectedCRS: { geodeticDatum: '$', mapProjection: '*', verticalDatum: '#12', mapZone: '.X.', description: '' } },
    });
    expect(decode(result.content)).toContain("#40=IFCPROJECTEDCRS('EPSG:2056',$,'$',");
    expect(decode(result.content)).toMatch(/IFCPROJECTEDCRS\('EPSG:2056',\$,'\$','#12','\*','\.X\.',#2\)/);
  });

  it('refuses to create a conversion from a partial edit instead of writing the missing fields as 0', () => {
    // What is left of an `update` of one value once the record it edited has been deleted:
    // there is nothing to edit, and Eastings/Northings/OrthogonalHeight were never supplied.
    const dataStore = buildMockDataStore([
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g',$,'Project',$,$,$,$,(#20),#30);"],
      [2, 'IFCSIUNIT', '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      [20, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);"],
      [21, 'IFCAXIS2PLACEMENT3D', '#21=IFCAXIS2PLACEMENT3D(#22,#23,#24);'],
      [22, 'IFCCARTESIANPOINT', '#22=IFCCARTESIANPOINT((0.,0.,0.));'],
      [23, 'IFCDIRECTION', '#23=IFCDIRECTION((0.,0.,1.));'],
      [24, 'IFCDIRECTION', '#24=IFCDIRECTION((1.,0.,0.));'],
      [30, 'IFCUNITASSIGNMENT', '#30=IFCUNITASSIGNMENT((#2));'],
      [40, 'IFCPROJECTEDCRS', "#40=IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+',$,$,$,#2);"],
    ]);
    for (const mapConversion of [{ orthogonalHeight: 11 }, { eastings: 1, northings: 2 }, { eastings: 1, northings: null, orthogonalHeight: 3 }]) {
      // Planned (the SDK names the SourceCRS): a warning, nothing written.
      const result = new StepExporter(dataStore).export({ schema: 'IFC4', applyMutations: true, georefMutations: { mapConversion, sourceCrs: [20] } as never });
      expect(decode(result.content)).not.toMatch(/=IFCMAPCONVERSION/);
      expect(result.stats.georeferencingWarnings?.join('\n')).toMatch(/Cannot create IfcMapConversion from a partial edit/);
      // Unplanned (the viewer reads no warnings): refused with an error it shows, never zero-filled and never dropped.
      expect(() => new StepExporter(dataStore).export({ schema: 'IFC4', applyMutations: true, georefMutations: { mapConversion } as never })).toThrow(/Georeferencing was not exported: Cannot create IfcMapConversion from a partial edit/);
    }
  });

  it('refuses an unplanned new CRS with no position (the viewer path) instead of dropping it or writing 0/0/0', () => {
    const dataStore = buildMockDataStore([
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g',$,'Project',$,$,$,$,(#20),#30);"],
      [20, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);"],
      [21, 'IFCAXIS2PLACEMENT3D', '#21=IFCAXIS2PLACEMENT3D(#22,#23,#24);'],
      [22, 'IFCCARTESIANPOINT', '#22=IFCCARTESIANPOINT((0.,0.,0.));'],
      [23, 'IFCDIRECTION', '#23=IFCDIRECTION((0.,0.,1.));'],
      [24, 'IFCDIRECTION', '#24=IFCDIRECTION((1.,0.,0.));'],
      [30, 'IFCUNITASSIGNMENT', '#30=IFCUNITASSIGNMENT(());'],
    ]);
    const projectedCRS = { name: 'EPSG:2056' };
    expect(() => new StepExporter(dataStore).export({ schema: 'IFC4', applyMutations: true, georefMutations: { projectedCRS } as never })).toThrow(/no position was given for the new IfcProjectedCRS/);
    const complete = new StepExporter(dataStore).export({ schema: 'IFC4', applyMutations: true, georefMutations: { projectedCRS, mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3 } } as never });
    expect(decode(complete.content)).toMatch(/IFCMAPCONVERSION\(#20,#\d+,1\.,2\.,3\./);
  });
});



describe('IfcProjectedCRS.MapUnit carries the unit that was asked for (#3274)', () => {
  /**
   * A project whose OWN length unit is the millimetre, so the reuse path has
   * something to find and the "synthesise a metre" path has something visibly
   * wrong to synthesise instead.
   */
  function millimetreProjectStore(): IfcDataStore {
    return buildMockDataStore([
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g',$,'Project',$,$,$,$,(#20),#30);"],
      [20, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);"],
      [21, 'IFCAXIS2PLACEMENT3D', '#21=IFCAXIS2PLACEMENT3D(#22,#23,#24);'],
      [22, 'IFCCARTESIANPOINT', '#22=IFCCARTESIANPOINT((0.,0.,0.));'],
      [23, 'IFCDIRECTION', '#23=IFCDIRECTION((0.,0.,1.));'],
      [24, 'IFCDIRECTION', '#24=IFCDIRECTION((1.,0.,0.));'],
      [30, 'IFCUNITASSIGNMENT', '#30=IFCUNITASSIGNMENT((#31));'],
      [31, 'IFCSIUNIT', '#31=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'],
    ]);
  }

  function exportWithMapUnit(mapUnit: string, store: IfcDataStore = millimetreProjectStore()) {
    return new StepExporter(store).export({
      schema: 'IFC4',
      applyMutations: true,
      georefMutations: {
        projectedCRS: { name: 'EPSG:2056', mapUnit },
        mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
      },
    });
  }

  /** The `IFCSIUNIT` / `IFCCONVERSIONBASEDUNIT` line the written CRS points at,
   *  or the literal `'$'` when it declares no MapUnit at all. */
  function crsMapUnitLine(content: string): string | null {
    const crs = /^#\d+=IFCPROJECTEDCRS\(.*$/m.exec(content);
    if (!crs) return null;
    const ref = /,(#\d+|\$)\);$/.exec(crs[0].trim());
    const target = ref?.[1];
    if (!target || target === '$') return target ?? null;
    const line = new RegExp(`^${target}=.*$`, 'm').exec(content);
    return line ? line[0].trim() : null;
  }

  it('keeps the SI prefix instead of declaring a prefixed metre to be a metre', () => {
    // Before #3274 all four of these produced the identical
    // `IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)` — `normalizeMapUnitName` tested for
    // the SUBSTRING `METRE`, which MILLIMETRE, CENTIMETRE and KILOMETRE all
    // contain. A metre-scaled MapUnit on a millimetre map is a 1000x error in
    // the attribute the whole georeference hangs on.
    expect(crsMapUnitLine(decode(exportWithMapUnit('MILLIMETRE').content)))
      .toMatch(/^#\d+=IFCSIUNIT\(\*,\.LENGTHUNIT\.,\.MILLI\.,\.METRE\.\);$/);
    expect(crsMapUnitLine(decode(exportWithMapUnit('CENTIMETRE').content)))
      .toMatch(/^#\d+=IFCSIUNIT\(\*,\.LENGTHUNIT\.,\.CENTI\.,\.METRE\.\);$/);
    expect(crsMapUnitLine(decode(exportWithMapUnit('KILOMETRE').content)))
      .toMatch(/^#\d+=IFCSIUNIT\(\*,\.LENGTHUNIT\.,\.KILO\.,\.METRE\.\);$/);
    // The unprefixed direction of the same rule: a plain metre must NOT pick
    // up the file's `.MILLI.` unit now that the reuse test compares prefixes.
    expect(crsMapUnitLine(decode(exportWithMapUnit('METRE').content)))
      .toMatch(/^#\d+=IFCSIUNIT\(\*,\.LENGTHUNIT\.,\$,\.METRE\.\);$/);
  });

  it('never reuses the file’s own unit entity: every map unit is written fresh', () => {
    // `#31` is the store's own millimetre unit. A unit entity the generic API can edit (or re-point) after the
    // planner decided must not become the CRS unit, so a matching one is not reused either (audit finding 1).
    const millis = decode(exportWithMapUnit('MILLIMETRE').content);
    expect(crsMapUnitLine(millis)).not.toContain('#31=');
    expect(millis.match(/=IFCSIUNIT\(\*,\.LENGTHUNIT\.,\.MILLI\.,\.METRE\.\)/g)).toHaveLength(2);
  });

  it('refuses a unit it cannot express rather than calling it metres', () => {
    // `IfcProjectedCRS.MapUnit` is `OPTIONAL IfcNamedUnit`, so `$` is valid;
    // `.METRE.` for a unit of another length is not merely lossy, it is false.
    for (const unit of ['DEGREE', 'US SURVEY MILE', 'VENDOR UNIT']) {
      const result = exportWithMapUnit(unit);
      const content = decode(result.content);
      expect(crsMapUnitLine(content), `${unit} MapUnit`).toBe('$');
      // The file alone cannot say a unit was dropped, so the caller is told.
      expect(result.stats.warnings.join('\n'), `${unit} warning`).toContain(
        'Cannot express map unit',
      );
      // Anti-vacuity: the CRS itself was still written, so `$` above is a
      // refused MapUnit and not a missing IfcProjectedCRS.
      expect(content).toContain("IFCPROJECTEDCRS('EPSG:2056'");
    }
  });

  it('warns on an empty MapUnit on the create path, as the existing-CRS path does', () => {
    // Both paths take the SAME supplied value. The existing-CRS branch tested
    // `!== undefined`, the create branch tested truthiness, so `mapUnit: ''`
    // was refused-with-a-warning on one and silently `$` on the other. The
    // file cannot say a unit was dropped, so the silent half lost the only
    // signal the caller had.
    const result = exportWithMapUnit('');
    const content = decode(result.content);
    expect(crsMapUnitLine(content)).toBe('$');
    expect(result.stats.warnings.join('\n')).toContain('Cannot express map unit');
    // Anti-vacuity: the CRS was written, so `$` is a refused MapUnit and not a
    // missing IfcProjectedCRS.
    expect(content).toContain("IFCPROJECTEDCRS('EPSG:2056'");
  });

  it('still writes FOOT and US SURVEY FOOT, with distinct conversion factors', () => {
    // Negative control for the refusal above: the two non-metric units the
    // exporter DOES know are unaffected, so a refusal is about the unit and
    // not about anything non-metric.
    const foot = decode(exportWithMapUnit('FOOT').content);
    expect(crsMapUnitLine(foot)).toMatch(/IFCCONVERSIONBASEDUNIT\(#\d+,\.LENGTHUNIT\.,'FOOT',#\d+\);$/);
    expect(foot).toContain('IFCLENGTHMEASURE(0.3048)');

    const survey = decode(exportWithMapUnit('US SURVEY FOOT').content);
    expect(crsMapUnitLine(survey)).toMatch(/IFCCONVERSIONBASEDUNIT\(#\d+,\.LENGTHUNIT\.,'US SURVEY FOOT',#\d+\);$/);
    expect(survey).not.toContain('IFCLENGTHMEASURE(0.3048)');
  });

  it('writes the inch and the EPSG survey units with their own name and exact ratio (#14603)', () => {
    for (const [unit, name, factor] of [
      ['INCH', 'INCH', '0.0254'], ['YARD', 'YARD', '0.9144'], ['link', 'LINK', '0.201168'],
      ["Clarke's link", "CLARKE''S LINK", '0.201166195164'], ['Gold Coast foot', 'GOLD COAST FOOT', '0.304799710181509'],
      ['German legal metre', 'GERMAN LEGAL METRE', '1.0000135965'],
    ]) {
      const result = exportWithMapUnit(unit);
      const content = decode(result.content);
      expect(crsMapUnitLine(content), unit).toContain(`,.LENGTHUNIT.,'${name}',`);
      expect(content, unit).toContain(`IFCLENGTHMEASURE(${factor})`);
      expect(result.stats.warnings, unit).toEqual([]);
    }
  });

  it('normalizeMapUnitName reads the whole name, not a substring of it', () => {
    // The predicate on its own, both directions. A metre at each spelling and
    // prefix keeps its identity; the three that used to collapse do not.
    expect(normalizeMapUnitName('metre')).toBe('METRE');
    expect(normalizeMapUnitName('METERS')).toBe('METRE');
    expect(normalizeMapUnitName('MILLIMETRE')).toBe('MILLIMETRE');
    expect(normalizeMapUnitName('millimeters')).toBe('MILLIMETRE');
    expect(normalizeMapUnitName('KILOMETRE')).toBe('KILOMETRE');
    expect(normalizeMapUnitName('CENTIMETRE')).toBe('CENTIMETRE');
    // Distinctness is the point: three names, three answers.
    expect(new Set(['METRE', 'MILLIMETRE', 'KILOMETRE'].map(normalizeMapUnitName)).size).toBe(3);
    // Feet still normalize, and US survey feet still win over plain feet.
    expect(normalizeMapUnitName('US SURVEY FOOT')).toBe('US SURVEY FOOT');
    expect(normalizeMapUnitName('feet')).toBe('FOOT');
    // An unknown name is returned as-is for the caller to refuse — never
    // rewritten into something the exporter happens to be able to write.
    expect(normalizeMapUnitName('inch')).toBe('INCH');
  });

  it('reads the whole FOOT name too, not a substring of it', () => {
    // The `METRE` half of the rule was fixed in #3274 while the foot half was
    // left as `includes('FOOT') || includes('FEET')`. Every label below merely
    // CONTAINS a foot token, and every one of them was written into the file
    // as a `FOOT` conversion unit at 0.3048 m — an area, an illuminance, an
    // energy and four different national feet all handed the international
    // foot's ratio, in the one attribute that scales the whole CRS.
    for (const label of [
      'SQUARE FOOT', 'CUBIC FEET', 'FOOTCANDLE', 'FOOT-POUND',
      'FOOTPRINT', 'FOOTBALL FIELD', 'FEETLESS', 'VENDOR FOOT', 'BANANAFOOT',
    ]) {
      expect(normalizeMapUnitName(label), label).not.toBe('FOOT');
      expect(normalizeMapUnitName(label), label).not.toBe('US SURVEY FOOT');
    }

    // A survey foot with no nationality is REFUSED, not guessed: Clarke's foot
    // is 0.3047972654 m and the Indian foot 0.304799514 m, so the qualifier
    // alone does not identify a ratio. `includes('FOOT')` gave all of them
    // 0.3048.
    for (const label of [
      'SURVEY FOOT', 'SURVEY FEET', 'CLARKE FOOT', "CLARKE'S FOOT", 'INDIAN FOOT',
      'SEARS FOOT', 'BRITISH FOOT (1936)', 'GOLD COAST FOOT',
    ]) {
      expect(normalizeMapUnitName(label), label).not.toBe('FOOT');
      expect(normalizeMapUnitName(label), label).not.toBe('US SURVEY FOOT');
    }

    // The other direction of the same substring test: `US SURVEY FOOT` was
    // reached by `includes`, so a label that says it is NOT the US survey foot
    // was resolved as one, and so was an area built on it.
    expect(normalizeMapUnitName('NON-US SURVEY FOOT')).not.toBe('US SURVEY FOOT');
    expect(normalizeMapUnitName('SQUARE US SURVEY FOOT')).not.toBe('US SURVEY FOOT');

    // An area or a volume is the worse half of this: not a wrong magnitude but
    // a wrong DIMENSION, which no length scale can be right for. `MapUnit` is
    // constrained to `UnitType = LENGTHUNIT`, so these are refused outright,
    // the same way the georef reader refuses `SQUARE METRE`.
    for (const label of ['SQUARE FOOT', 'SQUARE FEET', 'CUBIC FOOT', 'CUBIC FEET', 'SQUARE METRE', 'SQUARE METRES', 'CUBIC METRE']) {
      const answer = normalizeMapUnitName(label);
      expect(answer, label).not.toBe('FOOT');
      expect(answer, label).not.toBe('US SURVEY FOOT');
      expect(answer, label).not.toBe('METRE');
    }

    // Over-refusal is the opposite failure and is just as wrong: case,
    // separators, word order and one plural suffix are NORMALISATION, not
    // approximation, so every recognisable spelling still resolves.
    expect(normalizeMapUnitName('FOOT')).toBe('FOOT');
    expect(normalizeMapUnitName('Feet')).toBe('FOOT');
    expect(normalizeMapUnitName('foot (US survey)')).toBe('US SURVEY FOOT');
    expect(normalizeMapUnitName('SURVEY FEET (US)')).toBe('US SURVEY FOOT');
    expect(normalizeMapUnitName('us survey foot')).toBe('US SURVEY FOOT');
    expect(normalizeMapUnitName('USSURVEYFT')).toBe('US SURVEY FOOT');
    expect(normalizeMapUnitName('FTUS')).toBe('US SURVEY FOOT');
    expect(normalizeMapUnitName('METRES')).toBe('METRE');
    expect(normalizeMapUnitName('MILLIMETERS')).toBe('MILLIMETRE');
    expect(normalizeMapUnitName('MILLI-METRE')).toBe('MILLIMETRE');

    // EPSG 9003 is the only US foot, so `US FOOT`/`USFOOT` is the US survey
    // foot and NOT the international one — the substring test answered
    // `FOOT`, i.e. 0.3048 for a 0.3048006096 unit.
    expect(normalizeMapUnitName('US FOOT')).toBe('US SURVEY FOOT');
    expect(normalizeMapUnitName('USFOOT')).toBe('US SURVEY FOOT');
  });

  it('leaves MapUnit unset for a label that merely contains a foot token', () => {
    // End to end, past the predicate: the refusal reaches the written file and
    // the caller, rather than a `FOOT` conversion unit at 0.3048 m.
    for (const unit of ['SQUARE FOOT', 'FOOTCANDLE', 'SURVEY FOOT']) {
      const result = exportWithMapUnit(unit);
      const content = decode(result.content);
      expect(crsMapUnitLine(content), `${unit} MapUnit`).toBe('$');
      expect(content, `${unit} conversion unit`).not.toContain('IFCLENGTHMEASURE(0.3048)');
      expect(result.stats.warnings.join('\n'), `${unit} warning`).toContain('Cannot express map unit');
      // Anti-vacuity: the CRS itself was still written.
      expect(content).toContain("IFCPROJECTEDCRS('EPSG:2056'");
    }

    // Negative control: the accepted spelling still writes its unit, so `$`
    // above is a decision about the label and not a dead MapUnit path.
    const survey = decode(exportWithMapUnit('foot (US survey)').content);
    expect(crsMapUnitLine(survey)).toMatch(/IFCCONVERSIONBASEDUNIT\(#\d+,\.LENGTHUNIT\.,'US SURVEY FOOT',#\d+\);$/);
  });
});
