/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { IfcParser } from '@ifc-lite/parser';
import { createBimContext } from '@ifc-lite/sdk';
import { LocalBackend } from '@/sdk/local-backend';
import { useViewerStore } from '@/store';
import { EMPTY_HISTORY } from '@/lib/lca/override-history';
import { LCA_OVERLAY_LAYER_ID } from '@/lib/lca/impact-colours';
import { fixtureModel } from '@/test/store-fixture';
import { createMainViewerToolHost } from '../main-viewer-host';
import { operationArtifacts } from './artifacts';
import type { ViewerOperationContext } from './contract';
import { analyticsLcaOperations } from './analytics-lca';

// A concrete wall (2 m³) and a glulam slab (0.5 m³).
const IFC = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('p',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#10=IFCWALL('w',$,'Wall',$,$,$,$,$,$);
#11=IFCSLAB('s',$,'Slab',$,$,$,$,$,$);
#20=IFCMATERIAL('Beton',$,$);
#21=IFCMATERIAL('Brettschichtholz',$,$);
#22=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#20);
#23=IFCRELASSOCIATESMATERIAL('b',$,$,$,(#11),#21);
#30=IFCQUANTITYVOLUME('NetVolume',$,$,2.,$);
#31=IFCELEMENTQUANTITY('q',$,'Qto_WallBaseQuantities',$,$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('r',$,$,$,(#10),#31);
#33=IFCQUANTITYVOLUME('NetVolume',$,$,0.5,$);
#34=IFCELEMENTQUANTITY('q2',$,'Qto_SlabBaseQuantities',$,$,(#33));
#35=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#11),#34);
ENDSEC;
END-ISO-10303-21;`;

interface Summary {
  indicator: string; coloursShown: boolean; canUndo: boolean; canRedo: boolean;
  dataset: { source: string; version: string };
  totals: Record<'gwp' | 'ubp21' | 'pe', number>;
  overrides: { materialName: string; code: string; quantityFactor: number }[];
  materials: { materialName: string | null; code: string | null; impact: number }[];
}

let context: ViewerOperationContext;
const commit = <T,>(write: () => T): T => write();

function seed(withModel = true) {
  useViewerStore.getState().removeOverlayLayer(LCA_OVERLAY_LAYER_ID);
  useViewerStore.setState({ models: new Map(), ifcDataStore: null, mutationViews: new Map(), mutationVersion: 0, lcaOverrides: EMPTY_HISTORY, lcaIndicator: 'gwp', lcaColoursShown: false });
  return withModel ? new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer, { disableWorkerScan: true }).then((store) => {
    useViewerStore.setState({ models: new Map([['a', { ...fixtureModel('a'), ifcDataStore: store }]]) });
  }) : Promise.resolve();
}

async function run<T = Summary>(id: string, input: unknown = {}): Promise<T> {
  const entry = analyticsLcaOperations.find((row) => row.id === id);
  assert.ok(entry, id);
  const result = await entry.execute(input, context);
  entry.validateResult(JSON.parse(JSON.stringify(result)));
  return result as T;
}

const layer = () => useViewerStore.getState().overlayLayers.get(LCA_OVERLAY_LAYER_ID);

describe('LCA operations (#13356)', () => {
  beforeEach(async () => {
    await seed();
    const host = createMainViewerToolHost(useViewerStore, createBimContext({ backend: new LocalBackend(useViewerStore) }));
    context = { host, commit, commitAsync: (write) => write(), ownGeometry: (work) => work(), retain: () => {}, artifacts: operationArtifacts(host, commit) };
  });

  it('assesses the loaded models against the bundled KBOB edition', async () => {
    const out = await run('lca.assess');
    assert.equal(out.dataset.source, 'kbob');
    assert.equal(out.indicator, 'gwp');
    assert.ok(out.totals.gwp > 0);
    assert.deepEqual(out.materials.map((m) => m.materialName).sort(), ['Beton', 'Brettschichtholz']);
  });

  it('sets an override with undo, redo and clear, and refuses an empty history', async () => {
    const base = await run('lca.assess');
    const beton = base.materials.find((m) => m.materialName === 'Beton');
    assert.ok(beton?.code);
    const doubled = await run('lca.setOverride', { materialName: 'Beton', code: beton.code, quantityFactor: 2 });
    assert.deepEqual(doubled.overrides, [{ materialName: 'Beton', code: beton.code, quantityFactor: 2 }]);
    assert.ok(doubled.totals.gwp > base.totals.gwp);
    assert.equal((await run('lca.history', { action: 'undo' })).totals.gwp, base.totals.gwp);
    assert.equal((await run('lca.history', { action: 'redo' })).totals.gwp, doubled.totals.gwp);
    const cleared = await run('lca.history', { action: 'clear' });
    assert.deepEqual([cleared.overrides, cleared.canUndo, cleared.canRedo], [[], true, false]);
    await assert.rejects(run('lca.history', { action: 'redo' }), /nothing to redo/);
    await assert.rejects(run('lca.history', { action: 'clear' }), /no what-if overrides/);
  });

  it('refuses an unknown KBOB code, an unassessed or blank material and an invalid factor without writing', async () => {
    await assert.rejects(run('lca.setOverride', { materialName: 'Beton', code: '99.999', quantityFactor: 1 }), /No KBOB entry/);
    const { materials } = await run('lca.assess');
    const code = materials[0].code;
    await assert.rejects(run('lca.setOverride', { materialName: 'Stahl', code, quantityFactor: 1 }), /No assessed material/);
    const entry = analyticsLcaOperations.find((row) => row.id === 'lca.setOverride');
    assert.ok(entry);
    for (const quantityFactor of [-1, 2e6, '2']) assert.throws(() => entry.validate({ materialName: 'Beton', code, quantityFactor }));
    assert.throws(() => entry.validate({ materialName: '  ', code, quantityFactor: 1 }));
    assert.equal(useViewerStore.getState().lcaOverrides, EMPTY_HISTORY);
  });

  it('colours by impact with the panel closed, follows the indicator and an override, and removes the colours', async () => {
    await run('lca.setColours', { shown: true });
    const gwp = layer()?.colorOverrides;
    assert.equal(gwp?.size, 2);
    await run('lca.setIndicator', { indicator: 'ubp21' });
    assert.equal(useViewerStore.getState().lcaIndicator, 'ubp21');
    assert.notEqual(layer()?.colorOverrides, gwp);
    const before = layer();
    const { materials } = await run('lca.assess');
    await run('lca.setOverride', { materialName: 'Brettschichtholz', code: materials.find((m) => m.materialName === 'Beton')?.code, quantityFactor: 1 });
    assert.notEqual(layer(), before);
    await run('lca.setColours', { shown: false });
    assert.equal(layer(), undefined);
  });

  it('refuses every operation with no model loaded, and writes nothing', async () => {
    await seed(false);
    await assert.rejects(run('lca.assess'), /No model is loaded/);
    await assert.rejects(run('lca.setColours', { shown: true }), /No model is loaded/);
    assert.equal(useViewerStore.getState().lcaColoursShown, false);
    assert.equal(layer(), undefined);
  });
});
