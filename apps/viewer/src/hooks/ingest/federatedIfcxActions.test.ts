/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '../../store/index.js';
import { addIfcxOverlayFiles, loadFederatedIfcxFiles } from './federatedIfcxActions.js';

it('#15115 keeps the composed inputs when a caller replaces layers during load', async () => {
  const { composeIfcxViewerModel } = await import('./federatedIfcxComposition.js');
  const layer = (name: string) => ({ name, buffer: new TextEncoder().encode(JSON.stringify({
    header: { ifcxVersion: 'ifcx_alpha' }, imports: [], schemas: {}, data: [{ path: name }],
  })).buffer });
  const layers = [layer('a.ifcx')];
  const loading = composeIfcxViewerModel(layers, () => { layers[0] = layer('c.ifcx'); });
  layers[0] = layer('b.ifcx');
  const result = await loading;
  assert.deepEqual(result.layerStack.map(entry => entry.name), ['a.ifcx']);
  assert.match(new TextDecoder().decode(result.dataStore.source.materialize()), /a\.ifcx/);
  assert.deepEqual(Reflect.get(result.dataStore, '_federatedBuffers'), [layer('a.ifcx')]);
});

afterEach(() => {
  useViewerStore.getState().resetViewerState();
});

describe('federatedIfcxActions', () => {
  it('rejects empty and non-IFCX file lists before calling loadFile', async () => {
    let calls = 0;
    const errs: string[] = [];
    const emptyOutcome = await loadFederatedIfcxFiles(async () => { calls += 1; }, [], undefined, (m) => errs.push(m));
    assert.equal(emptyOutcome, 'failed');

    const badFile = new File(['ISO-10303-21;'], 'model.ifc', { type: 'text/plain' });
    const badOutcome = await loadFederatedIfcxFiles(async () => { calls += 1; }, [badFile], undefined, (m) => errs.push(m));
    assert.equal(badOutcome, 'failed');
    assert.equal(calls, 0);
    assert.equal(errs.length, 2);
  });

  it('forwards tail overlays after base file through canonical loadFile and reports loaded', async () => {
    const base = new File(['{}'], 'base.ifcx', { type: 'application/json' });
    const overlay = new File(['{"data":[]}'], 'overlay.ifcx', { type: 'application/json' });
    let capturedOverlays: Array<{ buffer: ArrayBuffer; name: string }> | undefined;

    const outcome = await loadFederatedIfcxFiles(
      async (file, target, options) => {
        assert.equal(file, base);
        assert.equal(target?.kind, 'primary');
        capturedOverlays = options?.ifcxOverlays;
        useViewerStore.setState({ layerStackModelId: target?.modelId ?? null });
      },
      [base, overlay],
    );

    assert.equal(outcome, 'loaded');
    assert.equal(capturedOverlays?.length, 1);
    const captured = capturedOverlays?.[0];
    assert.ok(captured);
    assert.equal(captured.name, 'overlay.ifcx');
    assert.equal(new TextDecoder().decode(captured.buffer), '{"data":[]}');
  });

  it('fails addIfcxOverlayFiles when no IFCX model is loaded', async () => {
    const overlay = new File(['{}'], 'overlay.ifcx', { type: 'application/json' });
    let loadCalls = 0;
    const outcome = await addIfcxOverlayFiles(
      async () => {
        loadCalls += 1;
        assert.fail('loadFile must not be called when no IFCX base model is loaded');
      },
      [overlay],
      { offerRetry: false },
    );
    assert.equal(outcome, 'failed');
    assert.equal(loadCalls, 0);
  });
});
