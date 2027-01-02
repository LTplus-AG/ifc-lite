/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { OEKOBAUDAT_RELEASES } from '@ifc-lite/lca';
import { federationRegistry } from '@ifc-lite/renderer';
import { syntheticLcaEdition } from '@/test/lca-edition';
import { render, cleanup, click, waitFor } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { clearLcaDatasetCache } from '@/lib/lca/dataset';
import { EMPTY_HISTORY } from '@/lib/lca/override-history';
import { LCA_OVERLAY_LAYER_ID } from '@/lib/lca/impact-colours';
import type { ReadElementVolumes } from '@/lib/lca/volumes-reader';
import { registerLocale, setLocale } from '@/i18n';
import { resolve } from '@/i18n/registry';
import { lcaPanelDe } from '@/i18n/locales/de/lca-panel';
import { lcaPanelFr } from '@/i18n/locales/fr/lca-panel';
import { lcaPanelIt } from '@/i18n/locales/it/lca-panel';
import { LcaPanel } from './LcaPanel.js';

const OEKO_CSV = [
  [
    'UUID', 'Version', 'Name (de)', 'Name (en)', 'Kategorie (original)', 'Kategorie (en)',
    'Konformitaet', 'Typ', 'Gueltig bis', 'Declaration owner', 'Registrierungsstelle',
    'Bezugsgroesse', 'Bezugseinheit', 'Schuettdichte (kg/m3)', 'Flaechengewicht (kg/m2)',
    'Rohdichte (kg/m3)', 'Schichtdicke (m)', 'Laengengewicht (kg/m)', 'Modul', 'Szenario',
    'GWP', 'GWPtotal (A2)', 'GWPbiogenic (A2)', 'GWPfossil (A2)', 'GWPluluc (A2)',
  ].join(';'),
  [
    'a71e60a5-b64b-4715-ae8a-c8c8819149d2', '00.01.000', 'Transportbeton C25/30', 'Ready-mix concrete C25/30',
    "'Mineralische Baustoffe' / 'Beton'", "'Mineral building products' / 'Concrete'",
    "'EN 15804+A2 (EF 3.1)'", 'generic dataset', '2030', 'Synthetic Owner', 'Synthetic Operator',
    '1', 'm3', '', '', '2300', '', '', 'A1-A3', '', '', '220', '-2', '221', '1',
  ].join(';'),
  [
    'a71e60a5-b64b-4715-ae8a-c8c8819149d2', '00.01.000', 'Transportbeton C25/30', 'Ready-mix concrete C25/30',
    "'Mineralische Baustoffe' / 'Beton'", "'Mineral building products' / 'Concrete'",
    "'EN 15804+A2 (EF 3.1)'", 'generic dataset', '2030', 'Synthetic Owner', 'Synthetic Operator',
    '1', 'm3', '', '', '2300', '', '', 'C3', '', '', '15', '0', '15', '0',
  ].join(';'),
  [
    'a71e60a5-b64b-4715-ae8a-c8c8819149d2', '00.01.000', 'Transportbeton C25/30', 'Ready-mix concrete C25/30',
    "'Mineralische Baustoffe' / 'Beton'", "'Mineral building products' / 'Concrete'",
    "'EN 15804+A2 (EF 3.1)'", 'generic dataset', '2030', 'Synthetic Owner', 'Synthetic Operator',
    '1', 'm3', '', '', '2300', '', '', 'D', '', '', '-5', '0', '-5', '0',
  ].join(';'),
  [
    '86138863-3c1c-4345-9ae9-03ba28a5f9a7', '00.01.000', 'Brettschichtholz Nadelholz (generisch)', 'Glued laminated timber',
    "'Holz' / 'Vollholz'", "'Wood' / 'Solid wood'",
    "'EN 15804+A2 (EF 3.1)'", 'generic dataset', '2030', 'Synthetic Owner', 'Synthetic Operator',
    '1', 'm3', '', '', '515', '', '', 'A1-A3', '', '', '-560', '-760', '195', '5',
  ].join(';'),
  [
    '86138863-3c1c-4345-9ae9-03ba28a5f9a7', '00.01.000', 'Brettschichtholz Nadelholz (generisch)', 'Glued laminated timber',
    "'Holz' / 'Vollholz'", "'Wood' / 'Solid wood'",
    "'EN 15804+A2 (EF 3.1)'", 'generic dataset', '2030', 'Synthetic Owner', 'Synthetic Operator',
    '1', 'm3', '', '', '515', '', '', 'C3', '', '', '770', '760', '10', '0',
  ].join(';'),
  [
    '86138863-3c1c-4345-9ae9-03ba28a5f9a7', '00.01.000', 'Brettschichtholz Nadelholz (generisch)', 'Glued laminated timber',
    "'Holz' / 'Vollholz'", "'Wood' / 'Solid wood'",
    "'EN 15804+A2 (EF 3.1)'", 'generic dataset', '2030', 'Synthetic Owner', 'Synthetic Operator',
    '1', 'm3', '', '', '515', '', '', 'D', '', '', '-250', '0', '-250', '0',
  ].join(';'),
].join('\n');

const OEKO_SHA = createHash('sha256').update(OEKO_CSV, 'utf8').digest('hex');

const read: ReadElementVolumes = (_store, entityId) => ({
  entityId,
  elementVolume: 2,
  complete: true,
  associations: [{
    unresolved: false,
    shares: entityId === 10
      ? [{ materialName: 'Beton', volume: 2 }]
      : [{ materialName: 'Brettschichtholz', volume: 1 }],
  }],
});

describe('LcaPanel multi-source (KBOB & ÖKOBAUDAT)', () => {
  const originalPinSha = OEKOBAUDAT_RELEASES.OBD_2024_III.sha256;

  beforeEach(() => {
    clearLcaDatasetCache();
    (OEKOBAUDAT_RELEASES.OBD_2024_III as { sha256: string }).sha256 = OEKO_SHA;
    mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/kbob/datasets/')) return Response.json(syntheticLcaEdition);
      if (url.includes('/api/oekobaudat/releases/OBD_2024_III')) {
        return new Response(OEKO_CSV, { status: 200, headers: { 'content-type': 'text/csv;charset=ISO-8859-1' } });
      }
      return new Response('not found', { status: 404 });
    });
    federationRegistry.clear();
    useViewerStore.setState({
      ...fixtureModels(fixtureModel('a', {
        idOffset: 0,
        entities: [{ expressId: 10, type: 'IfcWall' }, { expressId: 11, type: 'IfcBeam' }],
      })),
      mutationViews: new Map(),
      mutationVersion: 0,
      lcaSource: 'kbob',
      lcaOverrides: EMPTY_HISTORY,
      lcaOverridesBySource: { kbob: EMPTY_HISTORY, oekobaudat: EMPTY_HISTORY, openepd: EMPTY_HISTORY },
      lcaOpenEpdFiles: [],
      lcaColoursShown: false,
      lcaIndicator: 'ubp21',
    });
  });

  afterEach(() => {
    cleanup();
    mock.restoreAll();
    (OEKOBAUDAT_RELEASES.OBD_2024_III as { sha256: string }).sha256 = originalPinSha;
    clearLcaDatasetCache();
    federationRegistry.clear();
    useViewerStore.getState().removeOverlayLayer(LCA_OVERLAY_LAYER_ID);
  });

  it('switches from KBOB to ÖKOBAUDAT, displays EN 15804 modules with D and biogenic separate, and resets unavailable indicators', async () => {
    const c = render(<LcaPanel readVolumes={read} />);
    await waitFor(() => c.textContent?.includes('Dataset: KBOB 2009-1-2022-v9.0') ?? false, 'KBOB loaded');
    assert.match(c.querySelector('[data-testid="lca-total"]')?.textContent ?? '', /UBP$/);

    const oekoRadio = c.querySelector<HTMLInputElement>('input[type="radio"][value="oekobaudat"]');
    assert.ok(oekoRadio, 'ÖKOBAUDAT source radio rendered');
    click(oekoRadio);

    await waitFor(() => c.textContent?.includes('Dataset: ÖKOBAUDAT OBD_2024_III') ?? false, 'ÖKOBAUDAT loaded');
    assert.equal(useViewerStore.getState().lcaIndicator, 'gwp', 'unavailable UBP indicator reset to GWP');
    // Attribution, official scope note, and element/volume coverage are visibly displayed.
    assert.match(c.querySelector('[data-testid="lca-attribution"]')?.textContent ?? '', /ÖKOBAUDAT/);
    assert.match(c.querySelector('[data-testid="lca-scope-note"]')?.textContent ?? '', /primarily intended for performing life cycle assessment of buildings/);
    assert.match(c.querySelector('[data-testid="lca-coverage"]')?.textContent ?? '', /2\/2 elements · 3\/3 m³ \(100%\)/);
    // Concrete: 2 * (222 + 15) = 474; Timber: 1 * (200 + 10) = 210 -> Total (A1-A3 + C3 + C4) = 684 (D = -260 separate!)
    assert.match(c.querySelector('[data-testid="lca-total"]')?.textContent ?? '', /684 kg CO2-eq/);
    assert.match(c.querySelector('[data-testid="lca-module-A1-A3"]')?.textContent ?? '', /644 kg CO2-eq/);
    assert.match(c.querySelector('[data-testid="lca-module-C3"]')?.textContent ?? '', /40 kg CO2-eq/);
    assert.match(c.querySelector('[data-testid="lca-module-C4"]')?.textContent ?? '', /Not available/);
    assert.match(c.querySelector('[data-testid="lca-module-D"]')?.textContent ?? '', /-260 kg CO2-eq/);
    assert.match(c.querySelector('[data-testid="lca-biogenic"]')?.textContent ?? '', /-764 kg CO2-eq/);
  });

  it('keeps overrides and undo history separate per source', async () => {
    const c = render(<LcaPanel readVolumes={read} />);
    await waitFor(() => c.textContent?.includes('Dataset: KBOB') ?? false, 'KBOB loaded');

    act(() => useViewerStore.getState().setLcaOverride({ materialName: 'Beton', code: '01.002', quantityFactor: 2 }));
    assert.equal(useViewerStore.getState().lcaOverrides.present.length, 1);

    // Switch to ÖKOBAUDAT: starts with clean overrides and disabled Undo.
    act(() => useViewerStore.getState().setLcaSource('oekobaudat'));
    await waitFor(() => c.textContent?.includes('Dataset: ÖKOBAUDAT') ?? false, 'ÖKOBAUDAT loaded');
    assert.equal(useViewerStore.getState().lcaOverrides.present.length, 0);
    assert.equal(useViewerStore.getState().lcaOverrides.past.length, 0);

    // Apply an ÖKOBAUDAT override, then switch back to KBOB and undo KBOB's override.
    act(() => useViewerStore.getState().setLcaOverride({
      materialName: 'Beton',
      code: 'a71e60a5-b64b-4715-ae8a-c8c8819149d2',
      quantityFactor: 3,
    }));
    act(() => useViewerStore.getState().setLcaSource('kbob'));
    assert.equal(useViewerStore.getState().lcaOverrides.present[0]?.quantityFactor, 2);
    act(() => useViewerStore.getState().undoLcaOverride());
    assert.equal(useViewerStore.getState().lcaOverrides.present.length, 0);

    // ÖKOBAUDAT's override is still intact.
    act(() => useViewerStore.getState().setLcaSource('oekobaudat'));
    assert.equal(useViewerStore.getState().lcaOverrides.present[0]?.quantityFactor, 3);
  });

  it('flags "Reinforcement not included" when reinforced concrete is overridden to unreinforced concrete', async () => {
    const readRc: ReadElementVolumes = (_store, entityId) => ({
      entityId,
      elementVolume: 10,
      complete: true,
      associations: [{ unresolved: false, shares: [{ materialName: 'Stahlbeton 65690', volume: 10 }] }],
    });
    const c = render(<LcaPanel readVolumes={readRc} />);
    act(() => useViewerStore.getState().setLcaSource('oekobaudat'));
    await waitFor(() => c.textContent?.includes('Dataset: ÖKOBAUDAT') ?? false, 'ÖKOBAUDAT loaded');
    // Unassigned by default (0/2 elements, 0/20 m³ covered) so steel is never silently omitted.
    assert.match(c.querySelector('[data-testid="lca-coverage"]')?.textContent ?? '', /0\/2 elements · 0\/20 m³ \(0%\)/);

    act(() => useViewerStore.getState().setLcaOverride({
      materialName: 'Stahlbeton 65690',
      code: 'a71e60a5-b64b-4715-ae8a-c8c8819149d2',
    }));
    await waitFor(() => Boolean(c.querySelector('[data-testid="lca-no-reinforcement"]')), 'warning shown');
    assert.match(c.querySelector('[data-testid="lca-no-reinforcement"]')?.textContent ?? '', /Reinforcement not included/);
  });

  it('provides EN, DE, FR and IT labels for multi-source EN 15804 controls', () => {
    try {
      for (const [lang, catalogue, expectedD] of [
        ['de', lcaPanelDe, 'Modul D (separat, nicht im Gesamt)'],
        ['fr', lcaPanelFr, 'Module D (séparé, hors total)'],
        ['it', lcaPanelIt, 'Modulo D (separato, escluso dal totale)'],
      ] as const) {
        registerLocale(lang, catalogue);
        setLocale(lang);
        assert.equal(resolve('lcaPanel.modules.dSeparate'), expectedD, lang);
      }
    } finally {
      setLocale('en');
    }
  });
});
