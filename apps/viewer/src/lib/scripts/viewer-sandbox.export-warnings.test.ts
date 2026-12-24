/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A script that exports from the viewer finds the export's warnings in its own
 * log, and the user still sees the notice (#14882, #14672). Host code that passes
 * `onWarnings` gets the whole list in one call instead.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { createBimContext, type BimContext } from '@ifc-lite/sdk';
import { dismiss, getToasts } from '../../components/ui/toast-store.js';
import { LocalBackend } from '../../sdk/local-backend.js';
import { prepareSandboxStepExport } from '../../sdk/sdk-step-writer.js';
import { useViewerStore } from '../../store/index.js';
import { fixtureModel, fixtureModels } from '../../test/store-fixture.js';
import { createViewerSandbox } from './viewer-sandbox.js';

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
/** What each warning of the export starts with: the number IFC4 cannot hold, then its set and the relation, which held nothing else. */
const LOST = ["Quantity 'Ratio' in 'Qto_A' of #3", '(IFCELEMENTQUANTITY) was omitted', '(IFCRELDEFINESBYPROPERTIES) was omitted'];

/** The viewer's own SDK on a model with one wall; `lossy` adds an edit that IFC4 cannot hold. */
async function openViewer(lossy: boolean): Promise<BimContext> {
  const dataStore = await new IfcParser().parseColumnar(Uint8Array.from(new TextEncoder().encode(SOURCE)).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(dataStore.properties || null, MODEL_ID);
  if (lossy) view.createQuantitySet(3, 'Qto_A', [{ name: 'Ratio', value: 0.5, quantityType: QuantityType.Number }]);
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel(MODEL_ID), ifcDataStore: dataStore }), mutationViews: new Map([[MODEL_ID, view]]) });
  await prepareSandboxStepExport();
  return createBimContext({ backend: new LocalBackend(useViewerStore as never) });
}

/** Runs `code` as the script panel does. Returns its value, its log and the notices it raised, as text. */
async function runScript(bim: BimContext, code: string) {
  for (const { id } of getToasts()) dismiss(id);
  const sandbox = await createViewerSandbox(bim);
  try {
    const { value, logs } = await sandbox.eval(code, { typescript: false });
    return {
      value,
      log: logs.map(({ level, args }) => `${level}: ${args.join(' ')}`).join('\n'),
      // An identical notice raises the count of the first one.
      notices: getToasts().flatMap(({ message, count }) => Array<string>(count).fill(message)).join('\n'),
    };
  } finally {
    sandbox.dispose();
  }
}

const times = (text: string, part: string) => text.split(part).length - 1;

beforeEach(() => { mock.method(console, 'warn', () => {}); });
afterEach(() => {
  mock.restoreAll();
  useViewerStore.getState().resetViewerState();
});

describe('warnings of an export that a script runs in the viewer', () => {
  it('are each once in the log of the script and once in the notice', async () => {
    const { value, log, notices } = await runScript(await openViewer(true), "bim.export.ifc(undefined, { schema: 'IFC4' }).length > 100;");

    assert.equal(value, true, 'the script got the file');
    for (const lost of LOST) {
      assert.equal(times(log, lost), 1, `in the log: ${lost}\n${log}`);
      assert.equal(times(notices, lost), 1, `in the notice: ${lost}\n${notices}`);
    }
  });

  it('are neither logged nor shown when there are none', async () => {
    const { value, log, notices } = await runScript(await openViewer(false), 'bim.export.ifc().length > 100;');

    assert.equal(value, true, 'the script got the file');
    assert.equal(log, '');
    assert.equal(notices, '');
  });
});

describe('onWarnings of host code in the viewer', () => {
  it('is called once, with every warning', async () => {
    const onWarnings = mock.fn((_: readonly string[]) => {});
    (await openViewer(true)).export.ifc(undefined, { onWarnings });

    assert.equal(onWarnings.mock.callCount(), 1);
    const [warnings] = onWarnings.mock.calls[0].arguments;
    assert.equal(warnings.length, LOST.length);
    LOST.forEach((lost, index) => assert.ok(warnings[index].includes(lost), warnings[index]));
  });

  it('is not called when there are none', async () => {
    const onWarnings = mock.fn((_: readonly string[]) => {});
    (await openViewer(false)).export.ifc(undefined, { onWarnings });

    assert.equal(onWarnings.mock.callCount(), 0);
  });
});
