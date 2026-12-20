/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stubLcaEdition } from '@/test/lca-edition';
import { federationRegistry } from '@ifc-lite/renderer';
import { render, cleanup, click, waitFor } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { EMPTY_HISTORY } from '@/lib/lca/override-history';
import { LCA_OVERLAY_LAYER_ID, lcaOverlayLayer, UNQUANTIFIED_COLOUR } from '@/lib/lca/impact-colours';
import { LcaPanel } from './LcaPanel.js';

const entities = [{ expressId: 10, type: 'IfcWall' }, { expressId: 11, type: 'IfcSlab' }];
// The same local ids in both models: only the federated ids tell them apart.
let offsetB = 0;
const ids = () => [10, 11, offsetB + 10, offsetB + 11];

async function renderWithColours(): Promise<HTMLElement> {
  const container = render(<LcaPanel />);
  await waitFor(() => container.querySelector('tbody button') !== null, 'a material row');
  click(container.querySelector<HTMLButtonElement>('[data-panel-action="lca-colour"]')!);
  await waitFor(() => useViewerStore.getState().overlayLayers.has(LCA_OVERLAY_LAYER_ID), 'the impact layer');
  return container;
}

describe('LcaPanel (#13356)', () => {
  stubLcaEdition();
  beforeEach(() => {
    federationRegistry.clear();
    federationRegistry.registerModel('a', 100);
    federationRegistry.registerModel('b', 100);
    offsetB = federationRegistry.getOffset('b')!;
    assert.ok(offsetB > 11);
    useViewerStore.setState({
      ...fixtureModels(fixtureModel('a', { idOffset: 0, entities }), fixtureModel('b', { idOffset: offsetB, entities })),
      mutationViews: new Map(),
      mutationVersion: 0,
      lcaOverrides: EMPTY_HISTORY,
      lcaColoursShown: false,
      lcaIndicator: 'gwp',
    });
  });
  afterEach(() => {
    cleanup();
    federationRegistry.clear();
    useViewerStore.getState().removeOverlayLayer(LCA_OVERLAY_LAYER_ID);
  });

  it('shows the dataset edition and lists unquantified shares instead of pricing them at zero', async () => {
    const container = render(<LcaPanel />);
    await waitFor(() => container.textContent?.includes('Dataset: KBOB 2009-1-2022-v9.0') ?? false, 'the dataset edition');
    const edition = container.querySelector('[title^="Synthetic test data"]');
    assert.ok(edition, 'the displayed edition came from the synthetic response');
    const gaps = container.querySelector('[data-testid="lca-gaps"]');
    assert.match(gaps?.textContent ?? '', /No material volumes\s*4/);
    assert.match(container.textContent ?? '', /4 shares were not calculated, so the total is partial\./);
    // Nothing calculated: the material shows no impact rather than 0.
    const row = [...container.querySelectorAll('tbody tr')].find((tr) => tr.textContent?.includes('(no material)'));
    assert.ok(row, 'the unnamed shares form one row');
    assert.match(row.textContent ?? '', /4 elements/);
    assert.match(row.textContent ?? '', /–/);
  });

  it('selects a row across models by federated id', async () => {
    const container = render(<LcaPanel />);
    await waitFor(() => container.querySelector('tbody button') !== null, 'a material row');
    click(container.querySelector('tbody button')!);
    assert.deepEqual([...useViewerStore.getState().selectedEntityIds].sort((x, y) => x - y), ids());
  });

  it('colours unquantified elements grey while colour by impact is on, and removes the layer when off', async () => {
    const container = await renderWithColours();
    const colours = useViewerStore.getState().overlayLayers.get(LCA_OVERLAY_LAYER_ID)?.colorOverrides;
    assert.deepEqual([...(colours?.keys() ?? [])].sort((x, y) => x - y), ids());
    assert.deepEqual(colours?.get(offsetB + 10), UNQUANTIFIED_COLOUR);
    click(container.querySelector<HTMLButtonElement>('[data-panel-action="lca-colour"]')!);
    await waitFor(() => !useViewerStore.getState().overlayLayers.has(LCA_OVERLAY_LAYER_ID), 'the impact layer removed');
  });

  it('keeps the colours when the panel closes while they are on, as lca.setColours does without it', async () => {
    await renderWithColours();
    cleanup();
    assert.ok(useViewerStore.getState().overlayLayers.has(LCA_OVERLAY_LAYER_ID));
  });

  it('removes the colours when they go off as the panel unmounts (/code-review on 3dca517256)', async () => {
    await renderWithColours();
    // A teardown reset: the flag drops and the panel unmounts with no render in between.
    useViewerStore.setState({ lcaColoursShown: false });
    cleanup();
    assert.equal(useViewerStore.getState().overlayLayers.has(LCA_OVERLAY_LAYER_ID), false);
  });

  it('clears a leftover layer when it opens with colours off (/code-review on 510cffe15e)', () => {
    useViewerStore.getState().registerOverlayLayer(lcaOverlayLayer(new Map([[1, UNQUANTIFIED_COLOUR]])));
    render(<LcaPanel />);
    assert.equal(useViewerStore.getState().overlayLayers.has(LCA_OVERLAY_LAYER_ID), false);
  });

  it('turns kept colours off before the assessment arrives (/code-review on faf8ed8f42)', () => {
    useViewerStore.setState({ lcaColoursShown: true });
    useViewerStore.getState().registerOverlayLayer(lcaOverlayLayer(new Map([[1, UNQUANTIFIED_COLOUR]])));
    const container = render(<LcaPanel />);
    assert.equal(container.querySelector('tbody'), null);
    const toggle = container.querySelector<HTMLButtonElement>('[data-panel-action="lca-colour"]');
    assert.ok(toggle && !toggle.disabled);
    click(toggle);
    assert.equal(useViewerStore.getState().lcaColoursShown, false);
    assert.equal(useViewerStore.getState().overlayLayers.has(LCA_OVERLAY_LAYER_ID), false);
  });

  it('keeps the table through a model edit while the rematch runs (/code-review on #13356)', async () => {
    const container = render(<LcaPanel />);
    await waitFor(() => container.querySelector('tbody') !== null, 'a material row');
    // The override enables Undo, so the edit always changes the DOM. Any commit that swaps the table for the loading state, however brief, is recorded.
    let dropped = false;
    let changes = 0;
    const observer = new MutationObserver(() => { changes++; if (!container.querySelector('tbody')) dropped = true; });
    observer.observe(container, { childList: true, subtree: true, characterData: true, attributes: true });
    useViewerStore.setState({ mutationVersion: 1, lcaOverrides: { past: [], present: [{ materialName: 'Beton', code: '01.002' }], future: [] } });
    await waitFor(() => changes > 0, 'the panel re-rendered');
    await new Promise((resolve) => setTimeout(resolve, 50));
    observer.disconnect();
    assert.equal(dropped, false, 'the table stays while the rematch runs');
  });
});
