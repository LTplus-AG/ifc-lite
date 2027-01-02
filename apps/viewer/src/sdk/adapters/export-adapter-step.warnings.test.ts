/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A script that exports from the viewer gets the export's warnings, or the user sees them (#14882). */

import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { QuantityType } from '@ifc-lite/data';
import { StepExporter, type ExportWarningDetail } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { dismiss, getToasts } from '../../components/ui/toast-store.js';
import { useViewerStore } from '../../store/index.js';
import { fixtureModel, fixtureModels } from '../../test/store-fixture.js';
import { createStepExportMethod } from './export-adapter-step.js';

const MODEL_ID = 'wall-model';
const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('plain4.ifc','2026-01-01T00:00:00',('A'),('O'),'App','System','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#2=IFCPROJECT('0proj40000000000000000',$,'PlainProj',$,$,$,$,$,$);
#3=IFCWALL('3wkd_mjInDCfOthy7w_A6V',$,'PlainWall',$,$,$,$,$,.STANDARD.);
ENDSEC;
END-ISO-10303-21;
`;
const MESSAGE = "Quantity 'Ratio' in 'Qto_A' of #3 (3wkd_mjInDCfOthy7w_A6V): 0.5 was left out, because IFC4 has no IfcQuantityNumber.";

async function ifcExport() {
  const dataStore = await new IfcParser().parseColumnar(Uint8Array.from(new TextEncoder().encode(SOURCE)).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(dataStore.properties || null, MODEL_ID);
  view.createQuantitySet(3, 'Qto_A', [{ name: 'Ratio', value: 0.5, quantityType: QuantityType.Number }]);
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel(MODEL_ID), ifcDataStore: dataStore }), mutationViews: new Map([[MODEL_ID, view]]) });
  return createStepExportMethod({ getState: useViewerStore.getState, subscribe: useViewerStore.subscribe }, () => StepExporter);
}

afterEach(() => {
  mock.restoreAll();
  useViewerStore.getState().resetViewerState();
});

describe('warnings of bim.export.ifc in the viewer (#14882)', () => {
  it('go to the caller that asks for them, and only there', async () => {
    const warn = mock.method(console, 'warn', () => {});
    const received: string[] = [];
    const details: ExportWarningDetail[] = [];
    const before = getToasts().length;

    (await ifcExport())(undefined, {
      onWarnings: (warnings: readonly string[], structured: readonly ExportWarningDetail[]) => {
        received.push(...warnings);
        details.push(...structured);
      },
    });

    // The set held nothing else, so it and its relationship are left out and named as well.
    assert.equal(received[0], MESSAGE);
    assert.deepEqual(received.slice(1).map((line) => /\((\w+)\) was omitted/.exec(line)?.[1]), ['IFCELEMENTQUANTITY', 'IFCRELDEFINESBYPROPERTIES']);
    assert.equal(details.length, received.length);
    assert.deepEqual(details.map((d) => d.message), received);
    assert.ok(details.every((d) => !('routine' in d)));
    assert.equal(getToasts().length, before);
    assert.ok(!warn.mock.calls.some(({ arguments: [text] }) => String(text).includes('Ratio')));
  });

  it('propagates errors thrown by onWarnings (step3/export-warnings)', async () => {
    const run = await ifcExport();
    assert.throws(
      () => run(undefined, { onWarnings: () => { throw new Error('stop export'); } }),
      /stop export/,
    );
  });

  it('are shown and logged otherwise, without duplicating StepExporter console output', async () => {
    const warn = mock.method(console, 'warn', () => {});

    (await ifcExport())(undefined, {});

    assert.ok(getToasts().some(({ message }) => message.includes(MESSAGE)));
    assert.ok(warn.mock.calls.some(({ arguments: [text] }) => String(text).includes(MESSAGE)));
    assert.ok(!warn.mock.calls.some(({ arguments: [text] }) => String(text).includes('[StepExporter]')));
  });

  it('stay on screen until dismissed, as one notice for the same export run again (#15091)', async () => {
    mock.method(console, 'warn', () => {});
    for (const { id } of getToasts()) dismiss(id);
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const run = await ifcExport();
      run(undefined, {});
      run(undefined, {});
      mock.timers.tick(60_000);
      assert.deepEqual(getToasts().filter(({ message }) => message.includes(MESSAGE)).map(({ count }) => count), [2]);
    } finally {
      mock.timers.reset();
      for (const { id } of getToasts()) dismiss(id);
    }
  });
});
