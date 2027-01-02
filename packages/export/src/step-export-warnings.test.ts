/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Step 3 (step3/export-warnings, #14777, #14882):
 * - `StepExporter.export` / `exportAsync` / `exportSnapshotAsync` `onWarnings(warnings, details)`
 * - Positive-list `ExportWarningDetail.routine` + proven intentional causes + mixed-cause loss precedence
 * - Optional `schema` overload validating real `FILE_SCHEMA` declarations (including cached stores & preserveSource)
 * - Unspread inherited options/getters and exact async capture timing matching `main`
 * - Complete 1-to-1 `stats.warningDetails` coverage across all 9 new codes, delta, snapshot, merged, and anonymized paths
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
import { assembleExportResult } from './step-header.js';
import { buildExportPass } from './step-pass-builder.js';
import { finishStepWork } from './step-work.js';

const guid = (key: string) => key.padEnd(22, '0');
const TIME = '2026-01-01T00:00:00';
const dec = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

const stepSource = (records: readonly string[], schema: string | null = 'IFC4', fileNameExtras = "'','',''") => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','${TIME}',(''),(''),${fileNameExtras});
${schema !== null ? `FILE_SCHEMA(('${schema}'));\n` : ''}ENDSEC;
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

async function parseStore(
  records: readonly string[],
  schema: string | null = 'IFC4',
  fileNameExtras = "'','',''",
): Promise<{ store: IfcDataStore; view: MutablePropertyView }> {
  const bytes = new TextEncoder().encode(stepSource(records, schema, fileNameExtras));
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  return { store, view };
}

function assertDetailsAlign(warnings: readonly string[], details: readonly ExportWarningDetail[] | undefined): readonly ExportWarningDetail[] {
  expect(details).toBeDefined();
  expect(details!).toHaveLength(warnings.length);
  for (let i = 0; i < warnings.length; i++) {
    expect(details![i].message).toBe(warnings[i]);
  }
  return details!;
}

const EXPECTED_DOWNGRADED_IFC4 = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('export.ifc','${TIME}',(''),(''),'ifc-lite','ifc-lite','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid('project')}',$,'P',$,$,$,$,(#14),#9);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#9=IFCUNITASSIGNMENT((#2));
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCCARTESIANPOINT((1.,0.,0.));
#13=IFCAXIS2PLACEMENT3D(#10,$,$);
#14=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#13,$);
#20=IFCWALL('${guid('wall')}',$,'W1',$,$,$,$,$,.STANDARD.);
ENDSEC;
END-ISO-10303-21;
`;

const EXPECTED_NO_GEOMETRY_IFC4 = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('export.ifc','${TIME}',(''),(''),'ifc-lite','ifc-lite','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid('project')}',$,'P',$,$,$,$,(#14),#9);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#9=IFCUNITASSIGNMENT((#2));
#20=IFCWALL('${guid('wall')}',$,'W1',$,$,$,$,$,.STANDARD.);
ENDSEC;
END-ISO-10303-21;
`;

describe('step3/export-warnings: onWarnings, positive-list routine, optional schema, and option fidelity (#14777, #14882)', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('calls onWarnings once with (warnings, details), matches fixed main bytes, and skips when clean', async () => {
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

    // Lossy downgrade: output matches fixed main STEP bytes verbatim; callback fires once with aligned non-routine details.
    const syncCalls: Array<[readonly string[], readonly ExportWarningDetail[]]> = [];
    const syncRes = new StepExporter(store).export({
      schema: 'IFC4',
      timeStamp: TIME,
      onWarnings: (warnings, details) => { syncCalls.push([warnings, details]); },
    });
    expect(dec(syncRes.content)).toBe(EXPECTED_DOWNGRADED_IFC4);
    expect(syncCalls).toHaveLength(1);
    const details = assertDetailsAlign(syncRes.stats.warnings, syncRes.stats.warningDetails);
    expect(syncCalls[0][0]).toEqual(syncRes.stats.warnings);
    expect(syncCalls[0][1]).toEqual(details);
    for (const detail of details) expect('routine' in detail).toBe(false);

    // One-argument callback still works on exportAsync and matches fixed main bytes.
    const asyncLines: string[] = [];
    const asyncRes = await new StepExporter(store).exportAsync({
      schema: 'IFC4',
      timeStamp: TIME,
      onWarnings: (warnings) => { asyncLines.push(...warnings); },
    });
    expect(dec(asyncRes.content)).toBe(EXPECTED_DOWNGRADED_IFC4);
    expect(asyncLines).toEqual(asyncRes.stats.warnings);
  });

  it('preserves inherited option getters/methods and exact async option capture timing as on main', async () => {
    const { store } = await parseStore([
      `#20=IFCWALL('${guid('wall')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
    ]);

    class InheritedExportOptions implements StepExportOptions {
      readonly schema = 'IFC4' as const;
      readonly timeStamp = TIME;
      readonly phases: string[] = [];
      get includeGeometry(): boolean { return false; }
      onProgress = (progress: { phase: string }): void => { this.phases.push(progress.phase); };
    }

    const syncOpts = new InheritedExportOptions();
    const syncOut = new StepExporter(store).export(syncOpts);
    expect(dec(syncOut.content)).toBe(EXPECTED_NO_GEOMETRY_IFC4);

    // Prototype method for onProgress (not an own property) + mutating includeGeometry during the first progress turn:
    // main captures options in writeSnapshot AFTER the first two progress turns.
    const protoPhases: string[] = [];
    class ProtoProgressOptions implements StepExportOptions {
      readonly schema = 'IFC4' as const;
      readonly timeStamp = TIME;
      includeGeometry = true;
      onProgress(progress: { phase: string }): void {
        protoPhases.push(progress.phase);
      }
    }
    const asyncOpts = new ProtoProgressOptions();
    const mutPhases: string[] = [];
    asyncOpts.onProgress = (progress) => {
      mutPhases.push(progress.phase);
      if (progress.phase === 'preparing') asyncOpts.includeGeometry = false;
    };
    const asyncOut = await new StepExporter(store).exportAsync(asyncOpts);
    expect(mutPhases).toEqual(['preparing', 'entities', 'assembling']);
    expect(dec(asyncOut.content)).toBe(EXPECTED_NO_GEOMETRY_IFC4);

    // Pure prototype method (not reassigned as own property) is also read without spreading.
    const protoOnly = new ProtoProgressOptions();
    await new StepExporter(store).exportAsync(protoOnly);
    expect(protoPhases).toEqual(['preparing', 'entities', 'assembling']);
  });

  it('captures onWarnings once at invocation before yielding when reusing one options object across exportAsync and exportSnapshotAsync', async () => {
    const { store, view } = await parseStore([
      `#20=IFCWALL('${guid('wall')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
    ]);
    view.setAttribute(20, 'UnknownAttr', 'x');

    const firstSeen: string[][] = [];
    const secondSeen: string[][] = [];
    const shared: StepExportOptions = {
      schema: 'IFC4',
      timeStamp: TIME,
      onWarnings: (warnings) => { firstSeen.push([...warnings]); },
    };

    const p1 = new StepExporter(store, view).exportAsync(shared);
    // Reassign handler before p1 resolves, then reuse shared for a second save.
    shared.onWarnings = (warnings) => { secondSeen.push([...warnings]); };
    const p2 = new StepExporter(store, view).exportAsync(shared);
    // Deleting after both invocations must suppress neither promised notification.
    delete shared.onWarnings;

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.stats.warnings.length).toBeGreaterThan(0);
    expect(r2.stats.warnings.length).toBeGreaterThan(0);
    expect(firstSeen).toEqual([r1.stats.warnings]);
    expect(secondSeen).toEqual([r2.stats.warnings]);

    // Same guarantee for exportSnapshotAsync.
    const snapA: ExportWarningDetail[][] = [];
    const snapB: ExportWarningDetail[][] = [];
    const snapOpts: Omit<StepExportOptions, 'onProgress'> = {
      schema: 'IFC4',
      timeStamp: TIME,
      onWarnings: (_warnings, details) => { snapA.push([...details]); },
    };
    const sp1 = new StepExporter(store, view).exportSnapshotAsync(snapOpts);
    snapOpts.onWarnings = (_warnings, details) => { snapB.push([...details]); };
    const sp2 = new StepExporter(store, view).exportSnapshotAsync(snapOpts);
    delete snapOpts.onWarnings;

    const [sr1, sr2] = await Promise.all([sp1, sp2]);
    expect(snapA).toEqual([assertDetailsAlign(sr1.stats.warnings, sr1.stats.warningDetails)]);
    expect(snapB).toEqual([assertDetailsAlign(sr2.stats.warnings, sr2.stats.warningDetails)]);
  });

  it('propagates errors thrown by onWarnings in export, exportAsync, and exportSnapshotAsync', async () => {
    const { store, view } = await parseStore([
      `#20=IFCWALL('${guid('wall')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
    ]);
    view.setAttribute(20, 'NoSuchAttribute', 'x');
    const boom = new Error('caller abort');

    expect(() => new StepExporter(store, view).export({ onWarnings: () => { throw boom; } })).toThrow(boom);
    await expect(new StepExporter(store, view).exportAsync({ onWarnings: () => { throw boom; } })).rejects.toThrow(boom);
    await expect(new StepExporter(store, view).exportSnapshotAsync({ schema: 'IFC4', onWarnings: () => { throw boom; } })).rejects.toThrow(boom);
  });

  it('reports deltaOnly and empty-delta short-circuit warnings through onWarnings with 1-to-1 details', async () => {
    const { store, view } = await parseStore([
      `#20=IFCWALL('${guid('wall')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
    ]);
    // Undelivered attribute edit in deltaOnly produces deltaAttributes warning.
    view.setAttribute(20, 'Name', 'Renamed');
    const deltaCalls: Array<[readonly string[], readonly ExportWarningDetail[]]> = [];
    const deltaRes = new StepExporter(store, view).export({
      deltaOnly: true,
      onWarnings: (warnings, details) => { deltaCalls.push([warnings, details]); },
    });
    const deltaDetails = assertDetailsAlign(deltaRes.stats.warnings, deltaRes.stats.warningDetails);
    expect(deltaDetails.some((d) => d.code === 'deltaAttributes' && !('routine' in d))).toBe(true);
    expect(deltaCalls).toHaveLength(1);
    expect(deltaCalls[0][1]).toEqual(deltaDetails);

    // Empty-delta short-circuit with a refused negative quantity warning also calls onWarnings with aligned details.
    const { store: s2, view: v2 } = await parseStore([
      `#20=IFCWALL('${guid('wall')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
    ]);
    v2.createQuantitySet(20, 'Qto_Neg', [{ name: 'Length', value: -3, quantityType: QuantityType.Length }]);
    const shortCalls: ExportWarningDetail[][] = [];
    const shortRes = new StepExporter(s2, v2).export({
      deltaOnly: true,
      onWarnings: (_warnings, details) => { shortCalls.push([...details]); },
    });
    expect(shortRes.stats.entityCount).toBe(0);
    const shortDetails = assertDetailsAlign(shortRes.stats.warnings, shortRes.stats.warningDetails);
    expect(shortDetails.some((d) => d.code === 'quantityNegativeRefused' && !('routine' in d))).toBe(true);
    expect(shortCalls).toEqual([shortDetails]);
  });

  it('marks routine: true only on positive-list empty lists, never on retained-endpoint connectors, unreadable records, or mixed causes', async () => {
    // 1. Clean routine-only file: deleted wall + deleted polyline emptying positive-listed slots.
    const { store: cleanStore, view: cleanView } = await parseStore([
      `#20=IFCBUILDINGSTOREY('${guid('storey')}',$,'L1',$,$,$,$,$,.ELEMENT.,0.);`,
      `#21=IFCRELAGGREGATES('${guid('agg')}',$,$,$,#1,(#20));`,
      '#22=IFCPOLYLINE((#10,#11));',
      `#25=IFCWALL('${guid('wall')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
      `#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('con')}',$,$,$,(#25),#20);`,
      "#27=IFCPRESENTATIONLAYERASSIGNMENT('Walls',$,(#22),$);",
    ]);
    cleanView.deleteEntity(25);
    cleanView.deleteEntity(22);

    const seen: ExportWarningDetail[] = [];
    const cleanOut = new StepExporter(cleanStore, cleanView).export({
      onWarnings: (_warnings, details) => { seen.push(...details); },
    });
    const cleanDetails = assertDetailsAlign(cleanOut.stats.warnings, cleanOut.stats.warningDetails);
    expect(cleanDetails).toHaveLength(2);
    expect(seen).toEqual(cleanDetails);
    expect(seen.every((d) => d.routine === true)).toBe(true);
    expect(seen.map((d) => d.code)).toEqual(['relationshipWithheld', 'styleWithheld']);

    // 2. Retained endpoints with deleted realizing fastener (IFC4) and deleted overriding property (IFC2X3): NEVER routine.
    const { store: connStore, view: connView } = await parseStore([
      `#20=IFCWALL('${guid('wA')}',$,'WA',$,$,$,$,$,.STANDARD.);`,
      `#21=IFCWALL('${guid('wB')}',$,'WB',$,$,$,$,$,.STANDARD.);`,
      `#22=IFCMECHANICALFASTENER('${guid('bolt')}',$,'Bolt',$,$,$,$,$,$,$,.BOLT.);`,
      `#23=IFCRELCONNECTSWITHREALIZINGELEMENTS('${guid('conn')}',$,$,$,$,#20,#21,(#22),'Bolted');`,
    ]);
    connView.deleteEntity(22);
    const connOut = new StepExporter(connStore, connView).export();
    const connDetails = assertDetailsAlign(connOut.stats.warnings, connOut.stats.warningDetails);
    const connWarning = connDetails.find((d) => d.code === 'relationshipWithheld' && d.params?.id === 23);
    expect(connWarning).toBeDefined();
    expect('routine' in connWarning!).toBe(false);

    const { store: ovrStore, view: ovrView } = await parseStore([
      "#3=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);",
      `#20=IFCWALL('${guid('w2x3')}',#3,'W1',$,$,$,$,$);`,
      "#21=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('EI60'),$);",
      `#22=IFCPROPERTYSET('${guid('pset')}',#3,'Pset_A',$,(#21));`,
      "#23=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('EI90'),$);",
      `#24=IFCRELOVERRIDESPROPERTIES('${guid('ovr')}',#3,$,$,(#20),#22,(#23));`,
    ], 'IFC2X3');
    ovrView.deleteEntity(23);
    const ovrOut = new StepExporter(ovrStore, ovrView).export();
    const ovrDetails = assertDetailsAlign(ovrOut.stats.warnings, ovrOut.stats.warningDetails);
    const ovrWarning = ovrDetails.find((d) => d.code === 'relationshipWithheld' && d.params?.id === 24);
    expect(ovrWarning).toBeDefined();
    expect('routine' in ovrWarning!).toBe(false);

    // 3. Bare-ref (#21), routine empty-list (#26), and unreadable relationship (#28): assert ALL THREE exist.
    const { store: badStore, view: badView } = await parseStore([
      `#20=IFCSITE('${guid('site')}',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
      `#21=IFCRELAGGREGATES('${guid('agg')}',$,$,$,#1,(#20));`,
      `#25=IFCWALL('${guid('wall')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
      `#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('con')}',$,$,$,(#25),#20);`,
      `#28=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('bad')}',$,/* gap */,'b',(#20),#1);`,
    ]);
    badView.deleteEntity(1);
    badView.deleteEntity(25);
    const badOut = new StepExporter(badStore, badView).export();
    const badDetails = assertDetailsAlign(badOut.stats.warnings, badOut.stats.warningDetails);
    const byId = new Map(
      badDetails
        .filter((d) => d.code === 'relationshipWithheld')
        .map((d) => [d.params?.id, d]),
    );
    expect(byId.get(21)).toBeDefined();
    expect('routine' in byId.get(21)!).toBe(false);
    expect(byId.get(26)).toBeDefined();
    expect(byId.get(26)!.routine).toBe(true);
    expect(byId.get(28)).toBeDefined();
    expect('routine' in byId.get(28)!).toBe(false);

    // 4. Mixed causes in ONE relationship:
    //    (a) deleted wall #25 + unreadable source ref #29 in the same slot (#30) -> NOT routine.
    //    (b) deleted wall #25 emptying slot 4 + unreadable relating storey #31 in slot 5 (#32) -> NOT routine.
    const { store: mixedStore, view: mixedView } = await parseStore([
      `#20=IFCBUILDINGSTOREY('${guid('storeyM')}',$,'L1',$,$,$,$,$,.ELEMENT.,0.);`,
      `#25=IFCWALL('${guid('wallDel')}',$,'Del',$,$,$,$,$,.STANDARD.);`,
      `#29=IFCWALL('${guid('wallUnr')}',$,'Unr',$,$,$,$,$,.STANDARD.);`,
      `#30=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('conMix')}',$,$,$,(#25,#29),#20);`,
      `#31=IFCBUILDINGSTOREY('${guid('storeyU')}',$,'LU',$,$,$,$,$,.ELEMENT.,0.);`,
      `#32=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('conMix2')}',$,$,$,(#25),#31);`,
    ]);
    mixedView.deleteEntity(25);
    // Corrupt #29 and #31 byte ranges so they are unreadable in source while #25 is intentionally deleted.
    const corrupt29 = mixedStore.entityIndex.byId.get(29);
    const corrupt31 = mixedStore.entityIndex.byId.get(31);
    expect(corrupt29).toBeDefined();
    expect(corrupt31).toBeDefined();
    const badById = new Map(mixedStore.entityIndex.byId);
    badById.set(29, { ...corrupt29!, byteOffset: mixedStore.source.byteLength + 100, byteLength: 10 });
    badById.set(31, { ...corrupt31!, byteOffset: mixedStore.source.byteLength + 120, byteLength: 10 });
    const mixedBrokenStore = { ...mixedStore, entityIndex: { ...mixedStore.entityIndex, byId: badById } } as IfcDataStore;
    const mixedOut = new StepExporter(mixedBrokenStore, mixedView).export();
    const mixedDetails = assertDetailsAlign(mixedOut.stats.warnings, mixedOut.stats.warningDetails);
    const mixedWarning = mixedDetails.find((d) => d.code === 'relationshipWithheld' && d.params?.id === 30);
    const mixedSlotWarning = mixedDetails.find((d) => d.code === 'relationshipWithheld' && d.params?.id === 32);
    expect(mixedWarning).toBeDefined();
    expect('routine' in mixedWarning!).toBe(false);
    expect(mixedSlotWarning).toBeDefined();
    expect('routine' in mixedSlotWarning!).toBe(false);
  });

  it('emits non-routine ExportWarningDetails for all nine new ExportWarningCode values and keeps identical texts separate', async () => {
    // Codes 1–6 via StepExporter: attributeEditRefused, recordEditsDropped, propertyListAsStrings,
    // propertyListFallback (duplicate set name), propertyListEditLeftOut, quantityNegativeRefused.
    const { store, view } = await parseStore([
      `#20=IFCWALL('${guid('wall')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
      `#21=IFCWALL('${guid('badw')}',$,'W2',$,$,$,$,/* gap */,'b');`,
      "#30=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('1'),$);",
      `#31=IFCPROPERTYSET('${guid('dup1')}',$,'Pset_Dup',$,(#30));`,
      `#32=IFCPROPERTYSET('${guid('dup2')}',$,'Pset_Dup',$,(#30));`,
      `#33=IFCRELDEFINESBYPROPERTIES('${guid('rdup1')}',$,$,$,(#20),#31);`,
      `#34=IFCRELDEFINESBYPROPERTIES('${guid('rdup2')}',$,$,$,(#20),#32);`,
    ]);
    view.setAttribute(20, 'UnknownAttr', 'x');
    view.setAttribute(21, 'Name', 'Fixed');
    view.setProperty(20, 'Pset_A', 'Mixed', [1, 'two'], PropertyValueType.List);
    view.setProperty(20, 'Pset_Dup', 'FallbackList', 'not-a-list', PropertyValueType.List);
    view.setProperty(20, 'Pset_B', 'BadList', 'not-a-list', PropertyValueType.List);
    view.createQuantitySet(20, 'Qto_A', [{ name: 'Length', value: -5, quantityType: QuantityType.Length }]);

    const stepOut = new StepExporter(store, view).export();
    const stepDetails = assertDetailsAlign(stepOut.stats.warnings, stepOut.stats.warningDetails);
    for (const detail of stepDetails) expect('routine' in detail).toBe(false);
    expect(stepDetails.find((d) => d.code === 'recordEditsDropped' && d.params?.id === 21)).toBeDefined();
    for (const code of [
      'attributeEditRefused',
      'recordEditsDropped',
      'propertyListAsStrings',
      'propertyListFallback',
      'propertyListEditLeftOut',
      'quantityNegativeRefused',
    ] as const) {
      expect(stepDetails.some((d) => d.code === code)).toBe(true);
    }

    // Code 7: materialReferentUnreadable (overlay-created IfcMaterial throwing during IFC4 -> IFC2X3 material resolution).
    const { store: matStore, view: matView } = await parseStore([
      "#6=IFCPROPERTYSINGLEVALUE('Density',$,IFCREAL(2400.),$);",
      "#5=IFCMATERIALPROPERTIES('P',$,(#6),#100);",
    ]);
    matView.createEntity('IfcMaterial', ['Concrete', null, null], { expressId: 100 });
    vi.spyOn(matView, 'getAttributeMutationsForEntity').mockImplementationOnce(() => {
      throw new Error('unreadable material referent');
    });
    const matOut = new StepExporter(matStore, matView).export({ schema: 'IFC2X3' });
    const matDetails = assertDetailsAlign(matOut.stats.warnings, matOut.stats.warningDetails);
    const matRefWarning = matDetails.find((d) => d.code === 'materialReferentUnreadable' && d.params?.id === 100);
    expect(matRefWarning).toBeDefined();
    expect('routine' in matRefWarning!).toBe(false);

    // Code 8: mapGeometryRefused (via normalizeMapGeometry planner warning).
    const { GeometryProcessor } = await import('@ifc-lite/geometry');
    vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'ensureExtras').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'dispose').mockImplementation(() => {});
    vi.spyOn(GeometryProcessor.prototype, 'planMapConversionNormalization').mockReturnValue(
      JSON.stringify({ replacements: [], newEntities: [], warnings: ['cannot normalize map geometry in test'] }),
    );
    const { store: mapStore } = await parseStore([`#20=IFCWALL('${guid('wmap')}',$,'W',$,$,$,$,$,.STANDARD.);`]);
    const mapOut = await new StepExporter(mapStore).exportAsync({ schema: 'IFC4', normalizeMapGeometry: true });
    const mapDetails = assertDetailsAlign(mapOut.stats.warnings, mapOut.stats.warningDetails);
    const mapWarning = mapDetails.find((d) => d.code === 'mapGeometryRefused');
    expect(mapWarning).toBeDefined();
    expect('routine' in mapWarning!).toBe(false);

    // Code 9: mergeRelationOverrideBlocked (override-first multi-set IFC4 -> IFC2X3 merge).
    const keptSetGuid = guid('keptset');
    const sharedSetGuid = guid('sharedset');
    const { store: ovrA } = await parseStore([
      "#3=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);",
      `#20=IFCDOOR('${guid('doorA')}',#3,'Door',$,$,$,$,$,$,$);`,
      "#21=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('o'),$);",
      `#22=IFCPROPERTYSET('${sharedSetGuid}',#3,'Pset_B',$,(#21));`,
      "#23=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('override'),$);",
      `#24=IFCRELOVERRIDESPROPERTIES('${guid('ovrA')}',#3,'override',$,(#20),#22,(#23));`,
    ], 'IFC2X3');
    const { store: relB } = await parseStore([
      "#3=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);",
      `#20=IFCWALL('${guid('wallB1')}',#3,'Wall 1',$,$,$,$,$,.STANDARD.);`,
      `#25=IFCWALL('${guid('wallB2')}',#3,'Wall 2',$,$,$,$,$,.STANDARD.);`,
      "#10=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('EI60'),$);",
      `#12=IFCPROPERTYSET('${keptSetGuid}',#3,'Pset_A',$,(#10));`,
      "#21=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('o'),$);",
      `#22=IFCPROPERTYSET('${sharedSetGuid}',#3,'Pset_B',$,(#21));`,
      `#24=IFCRELDEFINESBYPROPERTIES('${guid('relB')}',#3,'defs',$,(#20,#25),IFCPROPERTYSETDEFINITIONSET((#12,#22)));`,
    ], 'IFC4');
    const mergeOvr = new MergedExporter([
      { id: 'a', name: 'A', dataStore: ovrA },
      { id: 'b', name: 'B', dataStore: relB },
    ]).export({ schema: 'IFC2X3' });
    const mergeOvrDetails = assertDetailsAlign(mergeOvr.stats.warnings, mergeOvr.stats.warningDetails);
    const blockedIdx = mergeOvrDetails.findIndex((d) => d.code === 'mergeRelationOverrideBlocked');
    expect(blockedIdx).toBeGreaterThanOrEqual(0);
    expect(mergeOvr.stats.warnings[blockedIdx]).toBe(mergeOvrDetails[blockedIdx].message);
    expect(mergeOvrDetails[blockedIdx].params?.count).toBe(2);
    expect('routine' in mergeOvrDetails[blockedIdx]).toBe(false);
    const mergeOvrText = dec(mergeOvr.content);
    expect(mergeOvrText).toContain('=IFCRELOVERRIDESPROPERTIES(');
    expect(mergeOvrText).toContain(`'${keptSetGuid}'`);
    expect(mergeOvrText).toContain('=IFCRELDEFINESBYPROPERTIES(');

    // Identical warning texts from two separate occurrences stay separate 1-to-1 in warnings and warningDetails.
    const { store: dupWarnStore, view: dupWarnView } = await parseStore([
      `#20=IFCWALL('${guid('wdup1')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
      "#22=IFCPROPERTYLISTVALUE('Steps',$,(IFCINTEGER(1),IFCINTEGER(2)),$);",
      `#24=IFCPROPERTYSET('${guid('psdup1')}',$,'Pset_Same',$,(#22));`,
      `#25=IFCRELDEFINESBYPROPERTIES('${guid('rdupA')}',$,$,$,(#20),#24);`,
    ]);
    const half = { typed: { type: 'IfcInteger', value: 2.5 } };
    dupWarnView.setPositionalAttribute(22, 2, [half, half]);
    const dupWarnOut = new StepExporter(dupWarnStore, dupWarnView).export();
    const dupWarnDetails = assertDetailsAlign(dupWarnOut.stats.warnings, dupWarnOut.stats.warningDetails);
    const sameLine = 'Attribute ListValues of #22 (IfcPropertyListValue): 2.5 was written as 3, because this attribute holds whole numbers only.';
    expect(dupWarnOut.stats.warnings.filter((w) => w === sameLine)).toEqual([sameLine, sameLine]);
    expect(dupWarnDetails.filter((d) => d.code === 'attributeRounded' && d.message === sameLine)).toHaveLength(2);
  });

  it('validates real FILE_SCHEMA declarations (including cached stores & preserveSource) when schema is omitted, and preserves source-free store versions', async () => {
    expectTypeOf<StepExportOptions['schema']>().toEqualTypeOf<StepTargetIdentifier>();

    // Valid FILE_SCHEMA works both freshly parsed and cache-restored (without sourceHeader).
    const { store: s2x3 } = await parseStore([`#20=IFCWALL('${guid('w2x3')}',$,'W',$,$,$,$,$);`], 'IFC2X3_TC1');
    const cached2x3 = { ...s2x3, sourceHeader: undefined } as IfcDataStore;
    expect(dec(new StepExporter(s2x3).export().content)).toContain("FILE_SCHEMA(('IFC2X3_TC1'));");
    expect(dec((await new StepExporter(s2x3).exportAsync()).content)).toContain("FILE_SCHEMA(('IFC2X3_TC1'));");
    expect(dec(new StepExporter(cached2x3).export().content)).toContain("FILE_SCHEMA(('IFC2X3_TC1'));");
    expect(dec(new StepExporter(cached2x3).export({ preserveSource: true }).content)).toContain("FILE_SCHEMA(('IFC2X3_TC1'));");

    // Non-object argument (such as an index from Array.prototype.map) is safely ignored.
    expect(dec(new StepExporter(s2x3).export(0 as unknown as undefined).content)).toContain("FILE_SCHEMA(('IFC2X3_TC1'));");

    // Real parsed STEP files with UNKNOWN or missing FILE_SCHEMA (even with 'IFC4' text in FILE_NAME so the parser guessed IFC4):
    // must throw naming `schema`, both normally, cached (sourceHeader stripped), and with preserveSource: true.
    const { store: unknownFile } = await parseStore([`#20=IFCWALL('${guid('wunk')}',$,'W',$,$,$,$,$,.STANDARD.);`], 'UNKNOWN');
    const { store: missingDecl } = await parseStore(
      [`#20=IFCWALL('${guid('wnod')}',$,'W',$,$,$,$,$,.STANDARD.);`],
      null,
      "'IFC4 Exporter','IFC4 System',''",
    );
    expect(unknownFile.schemaVersion).toBe('IFC4');
    expect(missingDecl.schemaVersion).toBe('IFC4');
    for (const store of [
      unknownFile,
      { ...unknownFile, sourceHeader: undefined } as IfcDataStore,
      missingDecl,
      { ...missingDecl, sourceHeader: undefined } as IfcDataStore,
    ]) {
      const progress = vi.fn();
      expect(() => new StepExporter(store).export()).toThrow(/schema/i);
      expect(() => new StepExporter(store).export({ preserveSource: true })).toThrow(/schema/i);
      await expect(new StepExporter(store).exportAsync({ onProgress: progress })).rejects.toThrow(/schema/i);
      await expect(new StepExporter(store).exportAsync({ preserveSource: true, onProgress: progress })).rejects.toThrow(/schema/i);
      expect(progress).not.toHaveBeenCalled();
      // Passing an explicit schema succeeds on the exact same unknown/missing header fixtures.
      const explicitOut = dec(new StepExporter(store).export({ schema: 'IFC4' }).content);
      expect(explicitOut).toContain('IFCWALL(');
    }

    // Stripped file-backed store (sourceKind: 'step' with empty source and no sourceHeader): refuses rather than guessing.
    const strippedFileStore = { ...s2x3, source: new Uint8Array(0), sourceHeader: undefined, sourceKind: 'step' } as unknown as IfcDataStore;
    expect(() => new StepExporter(strippedFileStore).export()).toThrow(/schema/i);
    await expect(new StepExporter(strippedFileStore).exportAsync()).rejects.toThrow(/schema/i);

    // Source-free model (made without a file): keeps its own valid schemaVersion, rejects missing/unwritable ones.
    const sourceFreeBase = {
      ...s2x3,
      source: new Uint8Array(0),
      sourceHeader: undefined,
      sourceKind: undefined,
      entityCount: 0,
      entityIndex: { byId: new Map(), byType: new Map() },
    } as unknown as IfcDataStore;
    const sfView = new MutablePropertyView(null, 'sf');
    sfView.createEntity('IfcWall', [guid('sfwall'), null, 'SF', null, null, null, null, null, '.STANDARD.'], { expressId: 1 });
    const sfOk = dec(new StepExporter({ ...sourceFreeBase, schemaVersion: 'IFC4' } as IfcDataStore, sfView).export().content);
    expect(sfOk).toContain("FILE_SCHEMA(('IFC4'));");
    for (const badVersion of [undefined, '', '   ', 'IFC2X2', 'UNKNOWN']) {
      const badSf = { ...sourceFreeBase, schemaVersion: badVersion } as unknown as IfcDataStore;
      expect(() => new StepExporter(badSf).export()).toThrow(/schema/i);
      await expect(new StepExporter(badSf).exportAsync()).rejects.toThrow(/schema/i);
    }
  });

  it('keeps mandatory-inverse surviving objects non-routine, removes hidden-geometry walking, and carries routine through MergedExporter and exportAnonymizedSubset', async () => {
    // 1. Mandatory surviving-side inverses / WHERE rules: NEVER routine, surviving object retained in output.
    // (a) IFC2X3 IfcGroup requires IsGroupedBy : SET [1:?] (IFC2X3_TC1.exp:4969).
    const { store: grpStore, view: grpView } = await parseStore([
      "#3=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);",
      `#20=IFCGROUP('${guid('grp2x3')}',#3,'G',$,$);`,
      `#21=IFCWALL('${guid('wgrp')}',#3,'W1',$,$,$,$,$);`,
      `#22=IFCRELASSIGNSTOGROUP('${guid('agrp')}',#3,$,$,(#21),$,#20);`,
    ], 'IFC2X3');
    grpView.deleteEntity(21);
    const grpOut = new StepExporter(grpStore, grpView).export();
    expect(dec(grpOut.content)).toContain('#20=IFCGROUP(');
    const grpDetails = assertDetailsAlign(grpOut.stats.warnings, grpOut.stats.warningDetails);
    const grpWarn = grpDetails.find((d) => d.code === 'relationshipWithheld' && d.params?.id === 22);
    expect(grpWarn).toBeDefined();
    expect('routine' in grpWarn!).toBe(false);

    // (b) IFC4 IfcMaterialLayerSetUsage requires AssociatedTo : SET [1:?] (IFC4_ADD2_TC1.exp:6752).
    const { store: matUseStore, view: matUseView } = await parseStore([
      "#20=IFCMATERIAL('Concrete',$,$);",
      '#21=IFCMATERIALLAYER(#20,200.,$,$,$,$,$);',
      "#22=IFCMATERIALLAYERSET((#21),'WallSet',$);",
      '#23=IFCMATERIALLAYERSETUSAGE(#22,.AXIS2.,.POSITIVE.,0.,$);',
      `#25=IFCWALL('${guid('wmat')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
      `#26=IFCRELASSOCIATESMATERIAL('${guid('rmat')}',$,$,$,(#25),#23);`,
    ]);
    matUseView.deleteEntity(25);
    const matUseOut = new StepExporter(matUseStore, matUseView).export();
    expect(dec(matUseOut.content)).toContain('#23=IFCMATERIALLAYERSETUSAGE(');
    const matUseDetails = assertDetailsAlign(matUseOut.stats.warnings, matUseOut.stats.warningDetails);
    const matUseWarn = matUseDetails.find((d) => d.code === 'relationshipWithheld' && d.params?.id === 26);
    expect(matUseWarn).toBeDefined();
    expect('routine' in matUseWarn!).toBe(false);

    // (c) IFC4 IfcWallElementedCase requires HasDecomposition : HIINDEX(IsDecomposedBy) > 0 (IFC4_ADD2_TC1.exp:10603).
    const { store: wecStore, view: wecView } = await parseStore([
      `#20=IFCWALLELEMENTEDCASE('${guid('wec')}',$,'WEC',$,$,$,$,$,.STANDARD.);`,
      `#21=IFCBUILDINGELEMENTPART('${guid('part')}',$,'Part',$,$,$,$,$,.NOTDEFINED.);`,
      `#22=IFCRELAGGREGATES('${guid('agwec')}',$,$,$,#20,(#21));`,
    ]);
    wecView.deleteEntity(21);
    const wecOut = new StepExporter(wecStore, wecView).export();
    expect(dec(wecOut.content)).toContain('#20=IFCWALLELEMENTEDCASE(');
    const wecDetails = assertDetailsAlign(wecOut.stats.warnings, wecOut.stats.warningDetails);
    const wecWarn = wecDetails.find((d) => d.code === 'relationshipWithheld' && d.params?.id === 22);
    expect(wecWarn).toBeDefined();
    expect('routine' in wecWarn!).toBe(false);

    // 2. MergedExporter carries routine: true from baked deleted wall and deleted styled item.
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
    const bakedDetails = assertDetailsAlign(bakedMerge.stats.warnings, bakedMerge.stats.warningDetails);
    expect(bakedDetails).toContainEqual(expect.objectContaining({
      code: 'relationshipWithheld',
      model: 'ModelA',
      routine: true,
      params: { id: 26, type: 'IfcRelContainedInSpatialStructure' },
    }));

    // 3. Valid IFC4 IfcStyledItem inside IfcStyledRepresentation:
    //    - Deleting #27 directly -> routine: true.
    //    - Hiding wall #25 (with or without clearing its Representation) -> #27 is NOT in hiddenProductIds,
    //      and without a hidden-geometry walk #28 stays a real loss (no routine) in StepExporter, MergedExporter,
    //      and exportAnonymizedSubset.
    //    - exportAnonymizedSubset excluding wall #25 still marks #26 (IfcRelContainedInSpatialStructure naming #25 directly) routine: true.
    const { store: styledStore, view: styledView } = await parseStore([
      `#20=IFCBUILDINGSTOREY('${guid('stSt')}',$,'L1',$,$,$,$,$,.ELEMENT.,0.);`,
      `#21=IFCRELAGGREGATES('${guid('agSt')}',$,$,$,#1,(#20));`,
      '#22=IFCPOLYLINE((#10,#11));',
      "#23=IFCSHAPEREPRESENTATION(#14,'Axis','Curve2D',(#22));",
      '#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));',
      `#25=IFCWALL('${guid('wallH')}',$,'Hidden',$,$,$,#24,$,.STANDARD.);`,
      `#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('conH')}',$,$,$,(#25),#20);`,
      `#32=IFCWALL('${guid('wallV')}',$,'Visible',$,$,$,$,$,.STANDARD.);`,
      "#31=IFCCOLOURRGB($,1.,0.,0.);",
      "#30=IFCSURFACESTYLERENDERING(#31,$,$,$,$,$,$,$,.FLAT.);",
      "#29=IFCSURFACESTYLE('Red',.BOTH.,(#30));",
      '#27=IFCSTYLEDITEM(#22,(#29),$);',
      "#28=IFCSTYLEDREPRESENTATION(#14,'Style','Style',(#27));",
    ]);
    // Clearing #25's Representation and hiding #25: #26 (direct hidden product in IfcRelContainedInSpatialStructure)
    // IS routine: true, while #28 (IfcStyledRepresentation naming #27) is NOT routine (no stale source-byte walk).
    styledView.setPositionalAttribute(25, 6, null);
    const visStep = new StepExporter(styledStore, styledView).export({ visibleOnly: true, hiddenEntityIds: new Set([25]) });
    const visStepDetails = assertDetailsAlign(visStep.stats.warnings, visStep.stats.warningDetails);
    expect(visStepDetails).toContainEqual(expect.objectContaining({
      code: 'relationshipWithheld',
      routine: true,
      params: { id: 26, type: 'IfcRelContainedInSpatialStructure' },
    }));
    const visStyledWarn = visStepDetails.find((d) => d.code === 'styleWithheld' && d.params?.id === 28);
    expect(visStyledWarn).toBeDefined();
    expect('routine' in visStyledWarn!).toBe(false);

    // Visibility-filtered MergedExporter: #28 is NOT routine without walking hidden geometry.
    const visMerger = new MergedExporter([{ id: 'm', name: 'Styled', dataStore: styledStore }]);
    const visOpts = { schema: 'IFC4' as const, visibleOnly: true, hiddenEntityIdsByModel: new Map([['m', new Set([25])]]) };
    for (const { stats } of [visMerger.export(visOpts), await visMerger.exportAsync(visOpts)]) {
      const details = assertDetailsAlign(stats.warnings, stats.warningDetails);
      const styledWarn = details.find((d) => d.code === 'styleWithheld' && d.params?.id === 28);
      expect(styledWarn).toBeDefined();
      expect('routine' in styledWarn!).toBe(false);
    }

    // Direct deletion of #27 IS routine: true.
    const delStyledView = new MutablePropertyView(null, 'delstyled');
    delStyledView.deleteEntity(27);
    const delStyledOut = new StepExporter(styledStore, delStyledView).export();
    const delStyledDetails = assertDetailsAlign(delStyledOut.stats.warnings, delStyledOut.stats.warningDetails);
    expect(delStyledDetails).toContainEqual(expect.objectContaining({
      code: 'styleWithheld',
      routine: true,
      params: { id: 28, type: 'IfcStyledRepresentation' },
    }));

    // exportAnonymizedSubset propagates aligned warningDetails and keeps #28 non-routine (no hidden-geometry walk).
    const anon = exportAnonymizedSubset(styledStore, new Set([1, 20, 32]));
    const anonDetails = assertDetailsAlign(anon.stats.warnings, anon.stats.warningDetails);
    const anonStyledWarn = anonDetails.find((d) => d.code === 'styleWithheld' && d.params?.id === 28);
    expect(anonStyledWarn).toBeDefined();
    expect('routine' in anonStyledWarn!).toBe(false);
  });

  it('never fails a save when an invented warning line has no detail, never repeats another detail, and lets a real loss win on coalescing in both orders', async () => {
    const { store } = await parseStore([`#20=IFCWALL('${guid('wallD')}',$,'W1',$,$,$,$,$,.STANDARD.);`]);
    const makePass = () => buildExportPass({
      dataStore: store,
      mutationView: null,
      isGeometryEntity: () => false,
      options: { schema: 'IFC4', timeStamp: TIME },
      schema: 'IFC4',
      sourceSchema: 'IFC4',
      converting: false,
      applyMutations: false,
      excludeGeometry: false,
      sourceHeader: store.sourceHeader,
      schemaToken: 'IFC4',
    });
    const dupMsg = 'entity #20: attribute Fake not written - refused';
    const coalescedMsg = 'Entity #28 (IfcStyledRepresentation) was withheld from the export: it names at least one entity that has no line in this export, in a slot with no spelling for an omitted reference (a single-valued attribute, or a set whose every member is omitted).';
    const dupDetail: ExportWarningDetail = {
      message: dupMsg,
      code: 'attributeEditRefused',
      params: { id: 20, attribute: 'Fake', reason: 'refused' },
    };
    const routineDetail: ExportWarningDetail = {
      message: coalescedMsg,
      code: 'styleWithheld',
      params: { id: 28, type: 'IfcStyledRepresentation' },
      routine: true,
    };
    const realLossDetail: ExportWarningDetail = {
      message: coalescedMsg,
      code: 'styleWithheld',
      params: { id: 28, type: 'IfcStyledRepresentation' },
    };

    for (const pair of [[routineDetail, realLossDetail], [realLossDetail, routineDetail]] as const) {
      const pass = makePass();
      pass.warnings.push('invented line without detail', dupMsg, dupMsg, coalescedMsg);
      pass.warningDetails.push(dupDetail, ...pair);

      const result = finishStepWork(assembleExportResult(pass));
      expect(dec(result.content)).toContain('ISO-10303-21;');
      expect(result.stats.warnings).toEqual(['invented line without detail', dupMsg, dupMsg, coalescedMsg]);
      expect(result.stats.warningDetails).toEqual([dupDetail, realLossDetail]);
      expect('routine' in result.stats.warningDetails![1]).toBe(false);
    }
  });
});

describe('step3/print-export-warnings: default console.warn summary when onWarnings is omitted', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('prints once via console.warn on export, exportAsync, and exportSnapshotAsync when onWarnings is omitted, stays silent with onWarnings or no warnings, and keeps bytes identical', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store } = await parseStore([
      `#20=IFCWALL('${guid('wall')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
      "#30=IFCQUANTITYNUMBER('Ratio',$,$,0.5,$);",
      `#31=IFCELEMENTQUANTITY('${guid('qto')}',$,'Qto_A',$,$,(#30));`,
      `#32=IFCRELDEFINESBYPROPERTIES('${guid('rel')}',$,$,$,(#20),#31);`,
    ], 'IFC4X3_ADD2');

    // Clean saves print nothing.
    new StepExporter(store).export({ timeStamp: TIME });
    await new StepExporter(store).exportAsync({ timeStamp: TIME });
    await new StepExporter(store).exportSnapshotAsync({ schema: 'IFC4X3', timeStamp: TIME });
    expect(warn).not.toHaveBeenCalled();

    // Lossy saves without onWarnings print exactly ONE console.warn per save, with every warning text and `onWarnings` hint.
    for (const run of [
      () => new StepExporter(store).export({ schema: 'IFC4', timeStamp: TIME }),
      () => new StepExporter(store).exportAsync({ schema: 'IFC4', timeStamp: TIME }),
      () => new StepExporter(store).exportSnapshotAsync({ schema: 'IFC4', timeStamp: TIME }),
    ]) {
      warn.mockClear();
      const res = await run();
      expect(dec(res.content)).toBe(EXPECTED_DOWNGRADED_IFC4);
      expect(warn).toHaveBeenCalledTimes(1);
      const printed = String(warn.mock.calls[0][0]);
      expect(printed).toContain('onWarnings');
      for (const line of res.stats.warnings) expect(printed).toContain(line);
    }

    // With onWarnings: nothing printed (including for unit warnings that previously logged mid-export).
    warn.mockClear();
    const { store: unitStore, view: unitView } = await parseStore([
      `#20=IFCWALL('${guid('wallu')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
    ]);
    unitView.setProperty(20, 'Pset_New', 'A', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
    const seen: string[] = [];
    const withCb = new StepExporter(unitStore, unitView).export({
      schema: 'IFC4',
      timeStamp: TIME,
      onWarnings: (warnings) => { seen.push(...warnings); },
    });
    expect(seen).toEqual(withCb.stats.warnings);
    expect(seen.length).toBeGreaterThan(0);
    expect(warn).not.toHaveBeenCalled();

    // Same file without onWarnings prints once and writes identical bytes.
    const withoutCb = new StepExporter(unitStore, unitView).export({ schema: 'IFC4', timeStamp: TIME });
    expect(withoutCb.content).toEqual(withCb.content);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('"furlong"');
  });

  it('prints routine-only warnings too, marking harmless ones, and caps printed output at 20 lines with a pointer to the full list', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store: routineStore, view: routineView } = await parseStore([
      `#20=IFCBUILDINGSTOREY('${guid('stR')}',$,'L1',$,$,$,$,$,.ELEMENT.,0.);`,
      `#21=IFCRELAGGREGATES('${guid('agR')}',$,$,$,#1,(#20));`,
      '#22=IFCPOLYLINE((#10,#11));',
      `#25=IFCWALL('${guid('waR')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
      `#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('coR')}',$,$,$,(#25),#20);`,
      "#27=IFCPRESENTATIONLAYERASSIGNMENT('Walls',$,(#22),$);",
    ]);
    routineView.deleteEntity(25);
    routineView.deleteEntity(22);

    const routineOut = new StepExporter(routineStore, routineView).export();
    expect(routineOut.stats.warnings).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
    const routineText = String(warn.mock.calls[0][0]);
    expect(routineText).toContain('routine');
    expect(routineText).toContain('harmless');
    expect(routineText).toContain('onWarnings');
    for (const line of routineOut.stats.warnings) expect(routineText).toContain(line);

    // More than 20 warnings: prints first 20 in full, then count of the rest and where the full list lives.
    warn.mockClear();
    const { store: manyStore, view: manyView } = await parseStore([
      `#20=IFCWALL('${guid('waMany')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
    ]);
    for (let i = 1; i <= 25; i++) manyView.setAttribute(20, `MissingAttr${String(i).padStart(2, '0')}`, 'x');
    const manyOut = new StepExporter(manyStore, manyView).export();
    expect(manyOut.stats.warnings).toHaveLength(25);
    expect(warn).toHaveBeenCalledTimes(1);
    const manyText = String(warn.mock.calls[0][0]);
    expect(manyText).toContain('MissingAttr01');
    expect(manyText).toContain('MissingAttr20');
    expect(manyText).not.toContain('MissingAttr21');
    expect(manyText).toContain('5 more');
    expect(manyText).toContain('stats.warnings');
  });

  it('keeps MergedExporter (baked) and exportAnonymizedSubset silent on console.warn because they return stats.warnings', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store: storeA, view: viewA } = await parseStore([
      `#20=IFCBUILDINGSTOREY('${guid('stM')}',$,'L1',$,$,$,$,$,.ELEMENT.,0.);`,
      `#25=IFCWALL('${guid('waM')}',$,'W1',$,$,$,$,$,.STANDARD.);`,
      `#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('coM')}',$,$,$,(#25),#20);`,
    ]);
    viewA.deleteEntity(25);
    const { store: storeB } = await parseStore([]);

    const merged = await new MergedExporter([
      { id: 'a', name: 'ModelA', dataStore: storeA, mutationView: viewA },
      { id: 'b', name: 'ModelB', dataStore: storeB },
    ]).exportAsync({ schema: 'IFC4' });
    expect(merged.stats.warnings.length).toBeGreaterThan(0);

    const { store: anonStore } = await parseStore([
      '#22=IFCPOLYLINE((#10,#11));',
      "#23=IFCSHAPEREPRESENTATION(#14,'Axis','Curve2D',(#22));",
      '#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));',
      `#25=IFCWALL('${guid('waAn')}',$,'Hidden',$,$,$,#24,$,.STANDARD.);`,
      `#26=IFCWALL('${guid('waAk')}',$,'Visible',$,$,$,$,$,.STANDARD.);`,
      "#31=IFCCOLOURRGB($,1.,0.,0.);",
      "#30=IFCSURFACESTYLERENDERING(#31,$,$,$,$,$,$,$,.FLAT.);",
      "#29=IFCSURFACESTYLE('Red',.BOTH.,(#30));",
      '#27=IFCSTYLEDITEM(#22,(#29),$);',
      "#28=IFCSTYLEDREPRESENTATION(#14,'Style','Style',(#27));",
    ]);
    const anon = exportAnonymizedSubset(anonStore, new Set([1, 26]));
    expect(anon.stats.warnings.length).toBeGreaterThan(0);
    expect(warn).not.toHaveBeenCalled();
  });
});
