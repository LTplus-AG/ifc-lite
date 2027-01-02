/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { GeometryProcessor, type GeometryDiagnostics, type StreamingGeometryEvent } from './index.js';
import type { GeometryWorkerRequest } from './geometry-worker-protocol.js';

const WASM = fileURLToPath(new URL('../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url));
const built = existsSync(WASM);

const LOSS_MODEL_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');
FILE_NAME('loss-inline.ifc','2027-01-02T00:00:00',(''),(''),'ifc-lite test','ifc-lite','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Loss Test',$,$,$,$,(#10),#15);
#2=IFCCARTESIANPOINT((0.,0.,0.));
#3=IFCDIRECTION((0.,0.,1.));
#4=IFCDIRECTION((1.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#2,#3,#4);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);
#11=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);
#12=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#13=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#14=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#15=IFCUNITASSIGNMENT((#12,#13,#14));
#20=IFCLOCALPLACEMENT($,#5);
#21=IFCSITE('0000000000000000000002',$,'Site',$,$,#20,$,$,.ELEMENT.,$,$,$,$,$);
#22=IFCLOCALPLACEMENT(#20,#5);
#23=IFCBUILDING('0000000000000000000003',$,'Building',$,$,#22,$,$,.ELEMENT.,$,$,$);
#24=IFCLOCALPLACEMENT(#22,#5);
#25=IFCBUILDINGSTOREY('0000000000000000000004',$,'Ground',$,$,#24,$,$,.ELEMENT.,0.);
#26=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#1,(#21));
#27=IFCRELAGGREGATES('0000000000000000000006',$,$,$,#21,(#23));
#28=IFCRELAGGREGATES('0000000000000000000007',$,$,$,#23,(#25));
#30=IFCCARTESIANPOINT((0.,0.));
#31=IFCAXIS2PLACEMENT2D(#30,$);
#32=IFCRECTANGLEPROFILEDEF(.AREA.,$,#31,4.,0.2);
#33=IFCEXTRUDEDAREASOLID(#32,#5,#3,3.);
#34=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#33));
#35=IFCPRODUCTDEFINITIONSHAPE($,$,(#34));
#36=IFCLOCALPLACEMENT(#24,#5);
#100=IFCWALL('0000000000000000000100',$,'Healthy Wall',$,$,#36,#35,$,.SOLIDWALL.);
#201=IFCCARTESIANPOINT((6.,0.,0.));
#202=IFCAXIS2PLACEMENT3D(#201,#3,#4);
#203=IFCLOCALPLACEMENT(#24,#202);
#209=IFCAXIS2PLACEMENT3D(#2,#3,#4);
#210=IFCRIGHTCIRCULARCYLINDER(#209,3.,0.5);
#211=IFCCSGSOLID(#210);
#212=IFCSHAPEREPRESENTATION(#11,'Body','CSG',(#211));
#213=IFCPRODUCTDEFINITIONSHAPE($,$,(#212));
#200=IFCCOLUMN('0000000000000000000200',$,'Unsupported Cylinder Column',$,$,#203,#213,$,.COLUMN.);
#300=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000300',$,$,$,(#100,#200),#25);
ENDSEC;
END-ISO-10303-21;`;

const REFUSED_UNIT_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');
FILE_NAME('refused-unit-inline.ifc','2027-01-02T00:00:00',(''),(''),'ifc-lite test','ifc-lite','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Refused Unit Test',$,$,$,$,(#10),#15);
#2=IFCCARTESIANPOINT((0.,0.,0.));
#3=IFCDIRECTION((0.,0.,1.));
#4=IFCDIRECTION((1.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#2,#3,#4);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);
#11=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);
#12=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#13=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#14=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#16=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#17=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.),#12);
#18=IFCCONVERSIONBASEDUNIT(#16,.LENGTHUNIT.,'BOGUS_UNIT',#17);
#15=IFCUNITASSIGNMENT((#18,#13,#14));
#20=IFCLOCALPLACEMENT($,#5);
#21=IFCSITE('0000000000000000000002',$,'Site',$,$,#20,$,$,.ELEMENT.,$,$,$,$,$);
#22=IFCLOCALPLACEMENT(#20,#5);
#23=IFCBUILDING('0000000000000000000003',$,'Building',$,$,#22,$,$,.ELEMENT.,$,$,$);
#24=IFCLOCALPLACEMENT(#22,#5);
#25=IFCBUILDINGSTOREY('0000000000000000000004',$,'Ground',$,$,#24,$,$,.ELEMENT.,0.);
#26=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#1,(#21));
#27=IFCRELAGGREGATES('0000000000000000000006',$,$,$,#21,(#23));
#28=IFCRELAGGREGATES('0000000000000000000007',$,$,$,#23,(#25));
#30=IFCCARTESIANPOINT((0.,0.));
#31=IFCAXIS2PLACEMENT2D(#30,$);
#32=IFCRECTANGLEPROFILEDEF(.AREA.,$,#31,4.,0.2);
#33=IFCEXTRUDEDAREASOLID(#32,#5,#3,3.);
#34=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#33));
#35=IFCPRODUCTDEFINITIONSHAPE($,$,(#34));
#36=IFCLOCALPLACEMENT(#24,#5);
#100=IFCWALL('0000000000000000000100',$,'Wall',$,$,#36,#35,$,.SOLIDWALL.);
#300=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000300',$,$,$,(#100),#25);
ENDSEC;
END-ISO-10303-21;`;

async function collectEvents(
  stream: AsyncIterable<StreamingGeometryEvent>,
): Promise<StreamingGeometryEvent[]> {
  const events: StreamingGeometryEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

describe.skipIf(!built)('complete.diagnostics and unitRefused over real WASM (#16102, #16111)', () => {
  it.each(['processStreaming', 'processAdaptive'] as const)(
    'surfaces unsupported-item diagnostics on %s when wall #100 meshes and column #200 drops',
    async (route) => {
      const processor = new GeometryProcessor({ preferNative: false });
      const bytes = new TextEncoder().encode(LOSS_MODEL_IFC);
      try {
        const events = await collectEvents(
          route === 'processStreaming'
            ? processor.processStreaming(bytes)
            : processor.processAdaptive(bytes),
        );

        const meshedIds = events
          .filter((e): e is Extract<StreamingGeometryEvent, { type: 'batch' }> => e.type === 'batch')
          .flatMap((e) => e.meshes.map((m) => m.expressId));
        expect(meshedIds).toContain(100);
        expect(meshedIds).not.toContain(200);

        const complete = events.find(
          (e): e is Extract<StreamingGeometryEvent, { type: 'complete' }> => e.type === 'complete',
        );
        expect(complete).toBeDefined();
        expect(complete?.diagnostics).toBeDefined();
        expect(complete?.diagnostics?.totalUnsupportedItems).toBeGreaterThanOrEqual(1);
        // Rust's router records the dropped representation item type (`IfcCsgSolid`
        // wrapping the unsupported `IfcRightCircularCylinder` primitive).
        expect(complete?.diagnostics?.unsupportedItemsByType).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              reason: 'IfcCsgSolid',
              count: expect.any(Number),
            }),
          ]),
        );
        const droppedEntry = complete?.diagnostics?.unsupportedItemsByType?.find(
          (entry) => entry.reason === 'IfcCsgSolid',
        );
        expect(droppedEntry?.count).toBeGreaterThanOrEqual(1);
      } finally {
        processor.dispose();
      }
    },
  );

  it('emits unitRefused on small-file processAdaptive for a refused-unit model (#16111)', async () => {
    const processor = new GeometryProcessor({ preferNative: false });
    const bytes = new TextEncoder().encode(REFUSED_UNIT_IFC);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const events = await collectEvents(processor.processAdaptive(bytes));
      expect(events.map((e) => e.type)).toEqual([
        'start',
        'model-open',
        'rtcOffset',
        'unitRefused',
        'complete',
      ]);
      const refused = events.find(
        (e): e is Extract<StreamingGeometryEvent, { type: 'unitRefused' }> => e.type === 'unitRefused',
      );
      expect(refused?.partial).toBeUndefined();
      const complete = events.find(
        (e): e is Extract<StreamingGeometryEvent, { type: 'complete' }> => e.type === 'complete',
      );
      expect(complete?.totalMeshes).toBe(0);
    } finally {
      processor.dispose();
      warn.mockRestore();
    }
  });
});

function makePoolDiagnostics(overrides: Partial<GeometryDiagnostics> = {}): GeometryDiagnostics {
  return {
    schemaVersion: 7,
    totalCsgFailures: 0,
    productsWithFailures: 0,
    hostsWithOpenings: 0,
    classification: { rectangular: 0, diagonal: 0, nonRectangular: 0, total: 0 },
    failuresByReason: [],
    silentNoOps: 0,
    rectFast: {
      fired: 0,
      openingsCut: 0,
      deferHostNotBox: 0,
      deferNotThrough: 0,
      deferOffFace: 0,
      deferNearEdge: 0,
      deferNoOpenings: 0,
    },
    worstHosts: [],
    ...overrides,
  };
}

class DiagnosticsPoolWorker extends EventTarget implements Worker {
  onmessage: Worker['onmessage'] = null;
  onmessageerror: Worker['onmessageerror'] = null;
  onerror: Worker['onerror'] = null;
  terminate = vi.fn();

  constructor(private readonly diagnostics: GeometryDiagnostics) {
    super();
  }

  postMessage(message: GeometryWorkerRequest): void {
    const reply = (value: unknown) => this.onmessage?.(new MessageEvent('message', { data: value }));
    if (message.type === 'prepass-streaming') {
      queueMicrotask(() => {
        const emit = (event: object) => reply({ type: 'prepass-stream', event });
        emit({ type: 'meta', rtcOffset: Float64Array.from([0, 0, 0]), needsShift: false, unitScale: 1 });
        emit({ type: 'entity-index', ids: Uint32Array.of(1), starts: Uint32Array.of(0), lengths: Uint32Array.of(13) });
        emit({
          type: 'styles',
          styleIds: new Uint32Array(),
          styleColors: new Uint8Array(),
          voidKeys: new Uint32Array(),
          voidCounts: new Uint32Array(),
          voidValues: new Uint32Array(),
        });
        emit({ type: 'jobs', jobs: Uint32Array.of(1, 0, 13) });
        emit({ type: 'complete', totalJobs: 1 });
      });
    }
    if (message.type === 'stream-end') {
      queueMicrotask(() => {
        reply({ type: 'complete', totalMeshes: 0, diagnostics: this.diagnostics });
      });
    }
  }
}

async function runPoolWithDiagnostics(diagnostics: GeometryDiagnostics): Promise<{
  complete: Extract<StreamingGeometryEvent, { type: 'complete' }> | undefined;
  warnings: string[];
}> {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const processor = new GeometryProcessor({
    workerFactory: () => new DiagnosticsPoolWorker(diagnostics),
    workerWasm: Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0),
    deferMainThreadInit: true,
  });
  try {
    const source = new TextEncoder().encode('#1=IFCWALL();'.padEnd(64 * 1024));
    const events = await collectEvents(
      processor.processAdaptive(source, { sizeThreshold: 0, workerCountOverride: 1 }),
    );
    const complete = events.find(
      (e): e is Extract<StreamingGeometryEvent, { type: 'complete' }> => e.type === 'complete',
    );
    return { complete, warnings: warn.mock.calls.map((args) => args.map(String).join(' ')) };
  } finally {
    processor.dispose();
    warn.mockRestore();
  }
}

describe('worker pool complete diagnostics warnings (#16102)', () => {
  it('warns when workers drop unsupported representation items even with zero CSG failures', async () => {
    const { complete, warnings } = await runPoolWithDiagnostics(
      makePoolDiagnostics({
        totalUnsupportedItems: 12,
        unsupportedItemsByType: [{ reason: 'IfcSectionedSolidHorizontal', count: 12 }],
      }),
    );
    expect(complete?.diagnostics?.totalUnsupportedItems).toBe(12);
    expect(warnings.some((line) => line.includes('12') && line.includes('IfcSectionedSolidHorizontal'))).toBe(true);
  });

  it('warns when workers hit geometry safety budget refusals even with zero CSG failures', async () => {
    const { complete, warnings } = await runPoolWithDiagnostics(
      makePoolDiagnostics({ totalBudgetRefusals: 2 }),
    );
    expect(complete?.diagnostics?.totalBudgetRefusals).toBe(2);
    expect(warnings.some((line) => line.includes('2') && /budget/i.test(line))).toBe(true);
  });

  it('does not emit loss warnings when all diagnostic failure counters are zero', async () => {
    const { warnings } = await runPoolWithDiagnostics(
      makePoolDiagnostics({ totalUnsupportedItems: 0, unsupportedItemsByType: [], totalBudgetRefusals: 0 }),
    );
    expect(warnings.filter((line) => line.includes('[ifc-lite]'))).toEqual([]);
  });
});
