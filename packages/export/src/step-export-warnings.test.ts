/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Step 3 (step3/export-warnings, #14777, #14882):
 * - `StepExporter.export` / `exportAsync` `onWarnings(warnings, details)`
 * - `ExportWarningDetail.routine` on proven harmless clean-up only
 * - optional `schema` overload on `StepExporter.export` / `exportAsync`
 * - 1-to-1 `stats.warningDetails` coverage for every line of `stats.warnings`
 * - `routine` propagation through `MergedExporter` and `exportAnonymizedSubset`
 */

import { PropertyValueType, QuantityType, type StepTargetIdentifier } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  MergedExporter,
  StepExporter,
  exportAnonymizedSubset,
  type ExportWarningDetail,
  type StepExportOptions,
} from './index.js';

const guid = (key: string) => key.padEnd(22, '0');
const TIME = '2026-01-01T00:00:00';

const stepSource = (records: readonly string[], schema = 'IFC4') => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','${TIME}',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid('project')}',$,'P',$,$,$,$,(#14),#9);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#9=IFCUNITASSIGNMENT((#2));
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCCARTESIANPOINT((1.,0.,0.));
#13=IFCAXIS2PLACEMENT3D(#10,$,$);
#14=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#13,$);
${records.join('\n')}
ENDSEC;
END-ISO-10303-21;
`;

async function parseStore(records: readonly string[], schema = 'IFC4'): Promise<{ store: IfcDataStore; view: MutablePropertyView }> {
  const bytes = new TextEncoder().encode(stepSource(records, schema));
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  return { store, view };
}

describe('step3/export-warnings: StepExporter onWarnings, routine details, and optional schema (#14777, #14882)', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('calls onWarnings once with (warnings, details) on export and exportAsync, keeps bytes identical, and skips when clean', async () => {
    const { store } = await parseStore([
      `#20=IFCWALL('${guid('wall')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
      "#30=IFCQUANTITYNUMBER('Ratio',$,$,0.5,$);",
      `#31=IFCELEMENTQUANTITY('${guid('qto')}',$,'Qto_A',$,$,(#30));`,
      `#32=IFCRELDEFINESBYPROPERTIES('${guid('rel')}',$,$,$,(#20),#31);`,
    ], 'IFC4X3_ADD2');

    // Clean re-export: onWarnings is not called.
    const cleanCb = vi.fn();
    const cleanSync = new StepExporter(store).export({ timeStamp: TIME, onWarnings: cleanCb });
    const cleanAsync = await new StepExporter(store).exportAsync({ timeStamp: TIME, onWarnings: cleanCb });
    expect(cleanSync.stats.warnings).toEqual([]);
    expect(cleanAsync.stats.warnings).toEqual([]);
    expect(cleanCb).not.toHaveBeenCalled();

    // Lossy downgrade: called once with both arguments matching stats 1-to-1; bytes identical with or without callback.
    const baseline = new StepExporter(store).export({ schema: 'IFC4', timeStamp: TIME });
    const syncCalls: Array<[readonly string[], readonly ExportWarningDetail[]]> = [];
    const syncRes = new StepExporter(store).export({
      schema: 'IFC4',
      timeStamp: TIME,
      onWarnings: (warnings, details) => { syncCalls.push([warnings, details]); },
    });
    expect(syncRes.content).toEqual(baseline.content);
    expect(syncCalls).toHaveLength(1);
    expect(syncCalls[0][0]).toEqual(syncRes.stats.warnings);
    expect(syncCalls[0][1]).toEqual(syncRes.stats.warningDetails);
    expect(syncCalls[0][1]).toHaveLength(syncCalls[0][0].length);
    for (let i = 0; i < syncCalls[0][0].length; i++) {
      expect(syncCalls[0][1][i].message).toBe(syncCalls[0][0][i]);
      expect('routine' in syncCalls[0][1][i]).toBe(false);
    }

    // One-argument callback still works on exportAsync.
    const asyncLines: string[] = [];
    const asyncRes = await new StepExporter(store).exportAsync({
      schema: 'IFC4',
      timeStamp: TIME,
      onWarnings: (warnings) => { asyncLines.push(...warnings); },
    });
    expect(asyncRes.content).toEqual(baseline.content);
    expect(asyncLines).toEqual(asyncRes.stats.warnings);
  });

  it('propagates errors thrown by onWarnings in export and rejects exportAsync', async () => {
    const { store, view } = await parseStore([
      `#20=IFCWALL('${guid('wall')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
    ]);
    view.setAttribute(20, 'NoSuchAttribute', 'x');
    const boom = new Error('caller abort');

    expect(() => new StepExporter(store, view).export({
      onWarnings: () => { throw boom; },
    })).toThrow(boom);

    await expect(new StepExporter(store, view).exportAsync({
      onWarnings: () => { throw boom; },
    })).rejects.toThrow(boom);
  });

  it('marks routine: true when a file produces only harmless clean-up warnings (deleted wall / empty layer)', async () => {
    const { store, view } = await parseStore([
      `#20=IFCBUILDINGSTOREY('${guid('storey')}',$,'L1',$,$,$,$,$,.ELEMENT.,0.);`,
      `#21=IFCRELAGGREGATES('${guid('agg')}',$,$,$,#1,(#20));`,
      '#22=IFCPOLYLINE((#10,#11));',
      `#25=IFCWALL('${guid('wall')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
      `#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('con')}',$,$,$,(#25),#20);`,
      "#27=IFCPRESENTATIONLAYERASSIGNMENT('Walls',$,(#22),$);",
    ]);
    view.deleteEntity(25);
    view.deleteEntity(22);

    const seen: ExportWarningDetail[] = [];
    const { stats } = new StepExporter(store, view).export({
      onWarnings: (_warnings, details) => { seen.push(...details); },
    });
    expect(stats.warnings).toHaveLength(2);
    expect(seen).toHaveLength(2);
    expect(seen.every((detail) => detail.routine === true)).toBe(true);
    expect(seen.map((detail) => detail.code)).toEqual(['relationshipWithheld', 'styleWithheld']);
  });

  it('does NOT mark unreadable relationships or single-valued bare-ref withholds as routine', async () => {
    const { store, view } = await parseStore([
      `#20=IFCSITE('${guid('site')}',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
      `#21=IFCRELAGGREGATES('${guid('agg')}',$,$,$,#1,(#20));`,
      `#25=IFCWALL('${guid('wall')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
      `#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('con')}',$,$,$,(#25),#20);`,
      `#28=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('bad')}',$,/* gap */,'b',(#20),#1);`,
    ]);
    // Deleting #1 triggers bare-ref on #21 (real loss), deleting #25 triggers empty-list on #26 (routine),
    // and #28 has an unreadable argument list (real loss, never routine).
    view.deleteEntity(1);
    view.deleteEntity(25);

    const { stats } = new StepExporter(store, view).export();
    const details = stats.warningDetails ?? [];
    expect(details).toHaveLength(stats.warnings.length);

    const byId = new Map(
      details
        .filter((d) => d.code === 'relationshipWithheld')
        .map((d) => [d.params?.id, d]),
    );
    expect(byId.get(21)?.routine).toBeUndefined();
    expect('routine' in (byId.get(21) ?? {})).toBe(false);
    expect(byId.get(26)?.routine).toBe(true);
    expect(byId.get(28)?.routine).toBeUndefined();
    expect('routine' in (byId.get(28) ?? {})).toBe(false);
  });

  it('gives a non-routine ExportWarningDetail to every previously uncoded warning class', async () => {
    const { store, view } = await parseStore([
      `#20=IFCWALL('${guid('wall')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
      `#21=IFCWALL('${guid('badw')}',$,'W2',$,$,$,$,/* gap */,'b');`,
    ]);
    view.setAttribute(20, 'UnknownAttr', 'x');
    view.setAttribute(21, 'Name', 'Fixed');
    view.setProperty(20, 'Pset_A', 'Mixed', [1, 'two'], PropertyValueType.List);
    view.setProperty(20, 'Pset_B', 'BadList', 'not-a-list', PropertyValueType.List);
    view.createQuantitySet(20, 'Qto_A', [{ name: 'Length', value: -5, quantityType: QuantityType.Length }]);

    const { stats } = new StepExporter(store, view).export();
    const details = stats.warningDetails ?? [];
    expect(details).toHaveLength(stats.warnings.length);
    for (let i = 0; i < stats.warnings.length; i++) {
      expect(details[i].message).toBe(stats.warnings[i]);
      expect('routine' in details[i]).toBe(false);
    }
    const codes = new Set(details.map((d) => d.code));
    expect(codes).toEqual(new Set([
      'attributeEditRefused',
      'recordEditsDropped',
      'propertyListAsStrings',
      'propertyListEditLeftOut',
      'quantityNegativeRefused',
    ]));
  });

  it('allows omitting schema on export/exportAsync without weakening StepExportOptions.schema, and refuses unknown or unwritable store versions', async () => {
    expectTypeOf<StepExportOptions['schema']>().toEqualTypeOf<StepTargetIdentifier>();

    const { store: s2x3 } = await parseStore([`#20=IFCWALL('${guid('w2x3')}',$,'W',$,$,$,$,$);`], 'IFC2X3_TC1');
    const outSync = new TextDecoder().decode(new StepExporter(s2x3).export().content);
    const outAsync = new TextDecoder().decode((await new StepExporter(s2x3).exportAsync()).content);
    expect(outSync).toContain("FILE_SCHEMA(('IFC2X3_TC1'));");
    expect(outAsync).toContain("FILE_SCHEMA(('IFC2X3_TC1'));");

    // Non-object second/first arg (like an index from Array.prototype.map) is safely ignored.
    const fromIndex = new TextDecoder().decode(new StepExporter(s2x3).export(0 as unknown as undefined).content);
    expect(fromIndex).toContain("FILE_SCHEMA(('IFC2X3_TC1'));");

    for (const badVersion of [undefined, '', '   ', 'IFC2X2', 'UNKNOWN']) {
      const brokenStore = { ...s2x3, schemaVersion: badVersion } as unknown as IfcDataStore;
      const progress = vi.fn();
      expect(() => new StepExporter(brokenStore).export()).toThrow(/schema/i);
      expect(() => new StepExporter(brokenStore).export({})).toThrow(/schema/i);
      await expect(new StepExporter(brokenStore).exportAsync({ onProgress: progress })).rejects.toThrow(/schema/i);
      expect(progress).not.toHaveBeenCalled();
    }
  });

  it('carries routine: true through MergedExporter (baked and visibility-filtered) and exportAnonymizedSubset', async () => {
    // 1. MergedExporter with a baked deleted wall (routine) and another model with no edits.
    const { store: storeA, view: viewA } = await parseStore([
      `#20=IFCBUILDINGSTOREY('${guid('storeyA')}',$,'L1',$,$,$,$,$,.ELEMENT.,0.);`,
      `#21=IFCRELAGGREGATES('${guid('aggA')}',$,$,$,#1,(#20));`,
      `#25=IFCWALL('${guid('wallA')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
      `#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('conA')}',$,$,$,(#25),#20);`,
    ]);
    viewA.deleteEntity(25);
    const { store: storeB } = await parseStore([]);
    const bakedMerge = await new MergedExporter([
      { id: 'a', name: 'ModelA', dataStore: storeA, mutationView: viewA },
      { id: 'b', name: 'ModelB', dataStore: storeB },
    ]).exportAsync({ schema: 'IFC4' });
    const bakedDetails = bakedMerge.stats.warningDetails ?? [];
    expect(bakedDetails).toHaveLength(bakedMerge.stats.warnings.length);
    expect(bakedDetails).toContainEqual(expect.objectContaining({
      code: 'relationshipWithheld',
      model: 'ModelA',
      routine: true,
      params: { id: 26, type: 'IfcRelContainedInSpatialStructure' },
    }));

    // 2. Direct visibility-filtered MergedExporter + exportAnonymizedSubset with IfcStyledRepresentation
    //    whose Items list empties because the hidden/excluded wall's polyline is omitted on purpose.
    const { store: styledStore } = await parseStore([
      '#22=IFCPOLYLINE((#10,#11));',
      "#23=IFCSHAPEREPRESENTATION(#14,'Axis','Curve2D',(#22));",
      '#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));',
      `#25=IFCWALL('${guid('wallH')}',$,'Hidden',$,$,$,#24,$,.STANDARD.);`,
      `#26=IFCWALL('${guid('wallV')}',$,'Visible',$,$,$,$,$,.STANDARD.);`,
      "#28=IFCSTYLEDREPRESENTATION(#14,'Style','Style',(#22));",
    ]);
    const visMerger = new MergedExporter([{ id: 'm', name: 'Styled', dataStore: styledStore }]);
    const visOpts = { schema: 'IFC4' as const, visibleOnly: true, hiddenEntityIdsByModel: new Map([['m', new Set([25])]]) };
    for (const { stats } of [visMerger.export(visOpts), await visMerger.exportAsync(visOpts)]) {
      expect(stats.warningDetails).toHaveLength(stats.warnings.length);
      expect(stats.warningDetails).toContainEqual(expect.objectContaining({
        code: 'styleWithheld',
        model: 'Styled',
        routine: true,
        params: { id: 28, type: 'IfcStyledRepresentation' },
      }));
    }

    const anon = exportAnonymizedSubset(styledStore, new Set([1, 26]));
    expect(anon.stats.warningDetails).toHaveLength(anon.stats.warnings.length);
    expect(anon.stats.warningDetails).toContainEqual(expect.objectContaining({
      code: 'styleWithheld',
      routine: true,
      params: { id: 28, type: 'IfcStyledRepresentation' },
    }));
  });
});
