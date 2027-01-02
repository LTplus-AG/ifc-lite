/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stubLcaEdition } from '@/test/lca-edition';
import { act } from 'react';
import { federationRegistry } from '@ifc-lite/renderer';
import { parseLocaleNumber } from '@/i18n/intlFormat';
import { render, cleanup, click, waitFor } from '@/test/render.js';
import { registerLocale, setLocale } from '@/i18n';
import { resolve } from '@/i18n/registry';
import { lcaPanelDe } from '@/i18n/locales/de/lca-panel';
import { lcaPanelIt } from '@/i18n/locales/it/lca-panel';
import { lcaPanelFr } from '@/i18n/locales/fr/lca-panel';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { EMPTY_HISTORY } from '@/lib/lca/override-history';
import type { ReadElementVolumes } from '@/lib/lca/volumes-reader';
import * as impactColours from '@/lib/lca/impact-colours';
import { LcaPanel } from './LcaPanel.js';

// Namespace reads, so a revert of #13657 fails an assertion rather than the import.
const { LCA_OVERLAY_LAYER_ID, NOT_ASSESSED_COLOUR } = impactColours;

// The wall is all concrete; the slab has concrete without a volume and some glulam.
const read: ReadElementVolumes = (_store, entityId) => ({
  entityId, elementVolume: 2, complete: true,
  associations: [{
    unresolved: false,
    shares: entityId === 10
      ? [{ materialName: 'Beton', volume: 2 }]
      : [{ materialName: 'Beton', volume: null }, { materialName: 'Brettschichtholz', volume: 0.5 }],
  }],
});

const total = (c: HTMLElement) => c.querySelector('[data-testid="lca-total"]')?.textContent ?? '';
const rowOf = (c: HTMLElement, material: string) => [...c.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('td')?.textContent?.startsWith(material));
const impactOf = (tr: Element) => parseLocaleNumber('en', tr.querySelectorAll('td')[2].firstChild?.textContent ?? '');

// 12 is drawn but no element LCA assesses, like terrain.
const geometryResult = { meshes: [10, 11, 12].map((expressId) => ({ expressId, color: [1, 1, 1, 1] })) };

function mount(entities = [{ expressId: 10, type: 'IfcWall' }, { expressId: 11, type: 'IfcSlab' }]) {
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('a', { idOffset: 0, entities }), geometryResult } as never), mutationViews: new Map() });
  return render(<LcaPanel readVolumes={read} />);
}

describe('LcaPanel with volumes (#13356)', () => {
  stubLcaEdition();
  beforeEach(() => {
    federationRegistry.clear();
    useViewerStore.setState({ mutationVersion: 0, lcaOverrides: EMPTY_HISTORY, lcaColoursShown: false, lcaIndicator: 'gwp', geometryStreamingActive: false });
  });
  afterEach(() => {
    cleanup();
    federationRegistry.clear();
    useViewerStore.getState().removeOverlayLayer(LCA_OVERLAY_LAYER_ID);
  });

  it('names one or several assumed shares in the selected language (#16154)', () => {
    try {
      for (const [lang, catalogue, one, two] of [
        ['de', lcaPanelDe, '1 berechneter Anteil', '2 berechnete Anteile'],
        ['fr', lcaPanelFr, '1 part calculée', '2 parts calculées'],
        ['it', lcaPanelIt, '1 quota calcolata', '2 quote calcolate'],
      ] as const) {
        registerLocale(lang, catalogue);
        setLocale(lang);
        assert.ok(resolve('lcaPanel.assumedEqualShares', { count: 1 }).includes(one), lang);
        assert.ok(resolve('lcaPanel.assumedEqualShares', { count: 2 }).includes(two), lang);
      }
    } finally {
      setLocale('en');
    }
  });

  it('explains an assumed split beside the complete total (#16154)', async () => {
    const entities = [{ expressId: 10, type: 'IfcWall' }];
    useViewerStore.setState({ ...fixtureModels(fixtureModel('a', { entities })), mutationViews: new Map() });
    const readList: ReadElementVolumes = (_store, entityId) => ({
      entityId, complete: true, elementVolume: 1,
      associations: [{ unresolved: false, shares: [
        { materialName: 'Beton', volume: 0.5, fractionSource: 'equal' },
        { materialName: 'Brettschichtholz', volume: 0.5, fractionSource: 'equal' },
      ] }],
    });
    const c = render(<LcaPanel readVolumes={readList} />);
    await waitFor(() => !!total(c), 'calculated total');
    assert.match(c.textContent ?? '', /assumed equal shares \(2 calculated\)/);
    assert.equal(c.querySelector('[data-testid="lca-gaps"]'), null);
    assert.doesNotMatch(c.textContent ?? '', /total is partial/);
  });

  it('prices calculated rows, sorts by impact and marks the partly calculated material', async () => {
    const c = mount();
    await waitFor(() => !!rowOf(c, 'Brettschichtholz') && impactOf(rowOf(c, 'Brettschichtholz')!) !== null, 'priced rows');
    const impacts = [...c.querySelectorAll('tbody tr')].map(impactOf).filter((v): v is number => v !== null);
    assert.ok(impacts.length >= 2);
    assert.deepEqual(impacts, [...impacts].sort((a, b) => Math.abs(b) - Math.abs(a)));
    assert.match(rowOf(c, 'Beton')?.textContent ?? '', /1 share not calculated/);
    assert.match(total(c), /kg CO2-eq$/);
  });

  it('keeps one number in the impact column and the quantity with the element count (#13657)', async () => {
    const c = mount();
    await waitFor(() => !!rowOf(c, 'Brettschichtholz') && impactOf(rowOf(c, 'Brettschichtholz')!) !== null, 'a priced glulam row');
    const [material, , impact] = rowOf(c, 'Brettschichtholz')!.querySelectorAll('td');
    assert.match(material.textContent ?? '', /1 element · [\d.,]+ \S+$/);
    assert.match(impact.textContent ?? '', /^-?[\d.,]+$/);
  });

  it('recalculates with a what-if, shows its badge, and undoes it', async () => {
    const c = mount();
    await waitFor(() => !!rowOf(c, 'Beton') && impactOf(rowOf(c, 'Beton')!) !== null, 'a priced concrete row');
    const before = total(c);
    const beton = impactOf(rowOf(c, 'Beton')!);
    act(() => useViewerStore.getState().setLcaOverride({ materialName: 'Beton', code: '01.002', quantityFactor: 2 }));
    await waitFor(() => total(c) !== before, 'the new total');
    assert.match(rowOf(c, 'Beton')?.textContent ?? '', /what-if/);
    assert.notEqual(impactOf(rowOf(c, 'Beton')!), beton);
    act(() => useViewerStore.getState().undoLcaOverride());
    await waitFor(() => total(c) === before, 'the total back');
    assert.doesNotMatch(rowOf(c, 'Beton')?.textContent ?? '', /what-if/);
  });

  it('drops a superseded match that would land after the current one (Neon r2 on PR4)', async () => {
    // Many names keep the first match busy past the second, which has one.
    const names = ['Beton', 'Stahl', 'Glas', 'Kupfer', 'Zink', 'Aluminium', 'Ziegel', 'Kalksandstein', 'Gips', 'Holz', 'Mineralwolle', 'Steinwolle', 'Glaswolle', 'Polystyrol', 'Bitumen', 'Kies', 'Sand', 'Mörtel', 'Putz', 'Lehm', 'Linoleum', 'Parkett'];
    const many: ReadElementVolumes = (_store, entityId) => ({
      entityId, elementVolume: 1, complete: true,
      associations: [{ unresolved: false, shares: [{ materialName: entityId === 200 ? 'Brettschichtholz' : names[entityId - 100], volume: 1 }] }],
    });
    useViewerStore.setState({ ...fixtureModels(fixtureModel('a', { entities: names.map((_, i) => ({ expressId: 100 + i, type: 'IfcWall' })) })), mutationViews: new Map() });
    const c = render(<LcaPanel readVolumes={many} />);
    act(() => useViewerStore.setState({ ...fixtureModels(fixtureModel('b', { entities: [{ expressId: 200, type: 'IfcWall' }] })) }));
    await waitFor(() => !!rowOf(c, 'Brettschichtholz') && impactOf(rowOf(c, 'Brettschichtholz')!) !== null, 'the glulam row priced');
    // Give the first match time to land: it must not take the row's match away.
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    assert.notEqual(impactOf(rowOf(c, 'Brettschichtholz')!), null);
  });

  it('opens and closes the what-if editor from the row', async () => {
    const c = mount();
    await waitFor(() => !!rowOf(c, 'Beton'), 'a concrete row');
    click(c.querySelector('button[aria-label="What-if for Beton"]')!);
    assert.ok(c.querySelector('form[aria-label="What-if for Beton"]'));
    click([...c.querySelectorAll('form button')].find((b) => b.textContent === 'Cancel')!);
    assert.equal(c.querySelector('form'), null);
  });

  it('switches the indicator and draws a legend from the thresholds', async () => {
    const c = mount();
    await waitFor(() => total(c).endsWith('kg CO2-eq'), 'a GWP total');
    click(c.querySelector('input[type="radio"][value="ubp21"]')!);
    await waitFor(() => total(c).endsWith(' UBP'), 'a UBP total');
    click(c.querySelector('[data-panel-action="lca-colour"]')!);
    await waitFor(() => c.querySelector('ul[aria-label="Colour by impact"]') !== null, 'the legend');
    const legend = c.querySelector('ul[aria-label="Colour by impact"]')?.textContent ?? '';
    assert.match(legend, /up to .* UBP/);
    assert.match(legend, /Not fully calculated/);
    assert.match(legend, /Not assessed/);
    const layer = useViewerStore.getState().overlayLayers.get(LCA_OVERLAY_LAYER_ID);
    assert.equal(layer?.colorOverrides?.size, 3);
    assert.deepEqual(layer?.colorOverrides?.get(12), NOT_ASSESSED_COLOUR);
  });

  it('greys nothing while a model streams, then greys once it is drawn (/code-review on f43c371e42)', async () => {
    const c = mount();
    act(() => useViewerStore.setState({ geometryStreamingActive: true }));
    await waitFor(() => !!rowOf(c, 'Beton'), 'a concrete row');
    click(c.querySelector('[data-panel-action="lca-colour"]')!);
    const grey = () => useViewerStore.getState().overlayLayers.get(LCA_OVERLAY_LAYER_ID)?.colorOverrides?.get(12);
    await waitFor(() => useViewerStore.getState().overlayLayers.has(LCA_OVERLAY_LAYER_ID), 'the colour layer');
    assert.equal(grey(), undefined);
    act(() => useViewerStore.setState({ geometryStreamingActive: false }));
    await waitFor(() => grey() !== undefined, 'the grey after streaming');
    assert.deepEqual(grey(), NOT_ASSESSED_COLOUR);
  });

  it('says so when the models have no physical elements', async () => {
    const c = mount([{ expressId: 12, type: 'IfcSpace' }]);
    await waitFor(() => c.textContent?.includes('no physical elements to assess') ?? false, 'the empty state');
  });
});
