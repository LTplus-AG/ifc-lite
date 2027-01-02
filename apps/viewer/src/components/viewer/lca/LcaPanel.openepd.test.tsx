/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { federationRegistry } from '@ifc-lite/renderer';
import { render, cleanup, click, waitFor } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { EMPTY_HISTORY } from '@/lib/lca/override-history';
import { LCA_OVERLAY_LAYER_ID } from '@/lib/lca/impact-colours';
import type { ReadElementVolumes } from '@/lib/lca/volumes-reader';
import { registerLocale, setLocale } from '@/i18n';
import { resolve } from '@/i18n/registry';
import { lcaPanelDe } from '@/i18n/locales/de/lca-panel';
import { lcaPanelFr } from '@/i18n/locales/fr/lca-panel';
import { lcaPanelIt } from '@/i18n/locales/it/lca-panel';
import { LcaPanel } from './LcaPanel.js';

const CONCRETE_EPD = JSON.stringify({
  doctype: 'openEPD',
  id: 'epd-concrete-c30',
  name: 'Ready-Mix Concrete C30/37',
  program_operator: { name: 'IBU e.V.' },
  date_validity_ends: '2030-06-30',
  declared_unit: { qty: 1, unit: 'm3' },
  density: { qty: 2350, unit: 'kg/m3' },
  lcia_method: 'EF 3.1',
  impacts: {
    'gwp-fossil': { A1A2A3: { mean: 240, unit: 'kgCO2e' }, C3: { mean: 10, unit: 'kgCO2e' }, D: { mean: -5, unit: 'kgCO2e' } },
    'gwp-biogenic': { A1A2A3: { mean: -1, unit: 'kgCO2e' } },
  },
});

const EXPIRED_TIMBER_EPD = JSON.stringify({
  doctype: 'openEPD',
  id: 'epd-timber-clt',
  name: 'Cross-Laminated Timber CLT',
  program_operator: { name: 'EPD International' },
  date_validity_ends: '2024-12-31',
  declared_unit: { qty: 1, unit: 'm3' },
  density: { qty: 480, unit: 'kg/m3' },
  impacts: {
    'gwp-fossil': { A1A2A3: { mean: 150, unit: 'kgCO2e' }, C3: { mean: 20, unit: 'kgCO2e' }, D: { mean: -80, unit: 'kgCO2e' } },
    'gwp-biogenic': { A1A2A3: { mean: -700, unit: 'kgCO2e' } },
  },
});

const INVALID_MISSING_UNIT = JSON.stringify({
  doctype: 'openEPD',
  name: 'Broken Product',
  impacts: { gwp: { A1A2A3: { mean: 50 } } },
});

const read: ReadElementVolumes = (_store, entityId) => ({
  entityId,
  elementVolume: 2,
  complete: true,
  associations: [{
    unresolved: false,
    shares: entityId === 10
      ? [{ materialName: 'Concrete C30/37', volume: 2 }]
      : [{ materialName: 'Timber CLT', volume: 1 }],
  }],
});

describe('LcaPanel openEPD multi-file import', () => {
  beforeEach(() => {
    federationRegistry.clear();
    useViewerStore.setState({
      ...fixtureModels(fixtureModel('a', {
        idOffset: 0,
        entities: [{ expressId: 10, type: 'IfcWall' }, { expressId: 11, type: 'IfcSlab' }],
      })),
      mutationViews: new Map(),
      mutationVersion: 0,
      lcaSource: 'kbob',
      lcaOverrides: EMPTY_HISTORY,
      lcaOverridesBySource: { kbob: EMPTY_HISTORY, oekobaudat: EMPTY_HISTORY, openepd: EMPTY_HISTORY },
      lcaOpenEpdFiles: [],
      lcaColoursShown: false,
      lcaIndicator: 'gwp',
    });
  });

  afterEach(() => {
    cleanup();
    federationRegistry.clear();
    useViewerStore.getState().removeOverlayLayer(LCA_OVERLAY_LAYER_ID);
  });

  it('imports multiple openEPD files, displays publisher, validity date, expired badge, diagnostics, and calculates EN 15804 totals', async () => {
    const c = render(<LcaPanel readVolumes={read} />);

    const openEpdRadio = c.querySelector<HTMLInputElement>('input[type="radio"][value="openepd"]');
    assert.ok(openEpdRadio, 'openEPD source radio rendered');
    click(openEpdRadio);

    await waitFor(() => Boolean(c.querySelector('[data-testid="lca-openepd-importer"]')), 'importer rendered');
    // Before files are chosen, no assessment total is shown yet.
    assert.equal(c.querySelector('[data-testid="lca-total"]'), null);

    // Load multiple files at once: two valid (one expired) + one with missing declared_unit.
    act(() => {
      useViewerStore.getState().addLcaOpenEpdFiles([
        { fileName: 'concrete.json', content: CONCRETE_EPD },
        { fileName: 'timber.json', content: EXPIRED_TIMBER_EPD },
        { fileName: 'broken.json', content: INVALID_MISSING_UNIT },
      ]);
    });

    await waitFor(() => Boolean(c.querySelector('[data-testid="lca-total"]')), 'openEPD assessment rendered');

    // Publisher and validity dates appear in the imported EPD list, with an Expired badge on the 2024 EPD.
    const listText = c.querySelector('[data-testid="lca-openepd-list"]')?.textContent ?? '';
    assert.match(listText, /IBU e\.V\./);
    assert.match(listText, /2030-06-30/);
    assert.match(listText, /EPD International/);
    assert.match(listText, /2024-12-31/);
    assert.ok(c.querySelector('[data-testid="lca-openepd-expired"]'), 'expired badge rendered');

    // Diagnostics report both the missing unit error and the expired warning.
    const diagText = c.querySelector('[data-testid="lca-openepd-diagnostics"]')?.textContent ?? '';
    assert.match(diagText, /broken\.json/);
    assert.match(diagText, /Missing declared unit/);
    assert.match(diagText, /timber\.json/);
    assert.match(diagText, /validity date has passed/i);

    // Concrete: 2 * (240 + 10) = 500; Timber: 1 * (150 + 20) = 170 -> Total = 670 kg CO2-eq; Module D = -90 separate!
    assert.match(c.querySelector('[data-testid="lca-total"]')?.textContent ?? '', /670 kg CO2-eq/);
    assert.match(c.querySelector('[data-testid="lca-module-A1-A3"]')?.textContent ?? '', /630 kg CO2-eq/);
    assert.match(c.querySelector('[data-testid="lca-module-C3"]')?.textContent ?? '', /40 kg CO2-eq/);
    assert.match(c.querySelector('[data-testid="lca-module-D"]')?.textContent ?? '', /-90 kg CO2-eq/);
    assert.match(c.querySelector('[data-testid="lca-biogenic"]')?.textContent ?? '', /-702 kg CO2-eq/);

    // Removing a file updates the dataset cleanly; clearing all returns to empty prompt.
    act(() => useViewerStore.getState().removeLcaOpenEpdFile('timber.json'));
    await waitFor(
      () => (c.querySelector('[data-testid="lca-total"]')?.textContent ?? '').includes('500 kg CO2-eq'),
      'total updated after removing timber EPD',
    );
    act(() => useViewerStore.getState().clearLcaOpenEpdFiles());
    await waitFor(() => c.querySelector('[data-testid="lca-total"]') === null, 'cleared all files');
  });

  it('provides EN, DE, FR and IT labels for openEPD import UI', () => {
    try {
      for (const [lang, catalogue, expectedExpired] of [
        ['de', lcaPanelDe, 'Abgelaufen'],
        ['fr', lcaPanelFr, 'Expirée'],
        ['it', lcaPanelIt, 'Scaduta'],
      ] as const) {
        registerLocale(lang, catalogue);
        setLocale(lang);
        assert.equal(resolve('lcaPanel.openepd.expiredBadge'), expectedExpired, lang);
      }
    } finally {
      setLocale('en');
    }
  });
});
