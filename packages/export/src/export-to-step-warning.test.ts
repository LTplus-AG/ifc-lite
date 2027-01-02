/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #16104: `exportToStep(store, { applyMutations: true })` constructs a
 * `StepExporter` with no `mutationView`, so entity and property mutations are
 * never applied. Warn once when no georef edits are supplied either, while
 * keeping `StepExporter` itself quiet without a `mutationView`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { exportToStep, StepExporter } from './step-exporter.js';

const MINIMAL_IFC4 = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('sample.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,(#10),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#20=IFCWALL('0000000000000000000020',$,'Wall',$,$,$,$,$,.NOTDEFINED.);
ENDSEC;
END-ISO-10303-21;`;

async function parseStore(): Promise<IfcDataStore> {
  return new IfcParser().parseColumnar(new TextEncoder().encode(MINIMAL_IFC4).buffer);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('exportToStep applyMutations warning (#16104)', () => {
  it('warns once when applyMutations is true without georef edits and points to alternatives', async () => {
    const store = await parseStore();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const step = exportToStep(store, { schema: 'IFC4', applyMutations: true });

    expect(step).toContain('#20=IFCWALL(');
    const messages = warn.mock.calls.map(([msg]) => String(msg)).filter((msg) => msg.includes('exportToStep'));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/does not include entity or property mutations/i);
    expect(messages[0]).toContain('new StepExporter(store, mutationView)');
    expect(messages[0]).toContain('bim.export.ifc');
  });

  it('also warns when georefMutations is empty (no effective georef edits)', async () => {
    const store = await parseStore();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    exportToStep(store, { schema: 'IFC4', applyMutations: true, georefMutations: {} });

    const messages = warn.mock.calls.map(([msg]) => String(msg)).filter((msg) => msg.includes('exportToStep'));
    expect(messages).toHaveLength(1);
  });

  it('stays quiet when applyMutations is true with georef edits that exportToStep can apply', async () => {
    const store = await parseStore();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const step = exportToStep(store, {
      schema: 'IFC4',
      applyMutations: true,
      georefMutations: {
        projectedCRS: { name: 'EPSG:2056' },
        mapConversion: { eastings: 100, northings: 200, orthogonalHeight: 0 },
      },
    });

    expect(step).toContain('IFCMAPCONVERSION');
    const messages = warn.mock.calls.map(([msg]) => String(msg)).filter((msg) => msg.includes('exportToStep'));
    expect(messages).toEqual([]);
  });

  it('stays quiet when applyMutations is omitted or false', async () => {
    const store = await parseStore();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    exportToStep(store, { schema: 'IFC4' });
    exportToStep(store, { schema: 'IFC4', applyMutations: false });

    const messages = warn.mock.calls.map(([msg]) => String(msg)).filter((msg) => msg.includes('exportToStep'));
    expect(messages).toEqual([]);
  });

  it('keeps StepExporter itself quiet when constructed without a mutationView', async () => {
    const store = await parseStore();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = new StepExporter(store).export({ schema: 'IFC4', applyMutations: true });

    expect(new TextDecoder().decode(result.content)).toContain('#20=IFCWALL(');
    const messages = warn.mock.calls.map(([msg]) => String(msg)).filter((msg) => msg.includes('exportToStep') || msg.includes('mutationView'));
    expect(messages).toEqual([]);
  });
});
