/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act } from 'react';
import { WORLDWIDE_CONTEXT_CATALOG } from '@ifc-lite/site-context';
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render';
import { fixtureModel } from '@/test/store-fixture';
import { Toaster } from '@/components/ui/toast';
import { ViewportHud } from '@/components/viewport-ui/hud/ViewportHud';
import { SiteContextAttribution } from './SiteContextAttribution';

const IMAGE_CREDIT = { datasetId: 'test-images', text: 'Test Survey Office', licence: 'CC BY 4.0', termsUrl: 'https://example.org/terms', restrictions: [], termsVerifiedOn: '2026-12-22' };
const initial = useViewerStore.getState();
afterEach(() => { cleanup(); useViewerStore.setState(initial, true); });

function showImagery(attribution = IMAGE_CREDIT) {
  const terrain = { ...fixtureModel('terrain'), visible: true };
  useViewerStore.setState({ models: new Map([[terrain.id, terrain]]) });
  useViewerStore.getState().registerSiteContextModel(terrain.id, {
    kind: 'terrain', attribution: [], issues: [], complete: true, origin: [0, 0, 0],
    imagery: { attribution, groundSampleDistance: 0.3 },
  });
  return terrain.id;
}
const hideImagery = (id: string) => act(() => useViewerStore.getState().updateSiteContextModel(id, { imagery: undefined }));

test('the image credit is in the viewport for as long as the images are', () => {
  const id = showImagery();
  const root = render(<><ViewportHud /><SiteContextAttribution /></>);
  const credit = () => root.querySelector('[data-testid="site-context-attribution"]');
  assert.equal(credit()?.textContent, IMAGE_CREDIT.text);
  hideImagery(id);
  assert.equal(credit(), null);
});

test('the credit of an official image service links to it and to its licence', () => {
  for (const [text, shown, expected] of [
    [
      'Data source: basemap.at',
      'Data source: basemap.at · CC BY 4.0',
      [
        ['Data source: basemap.at', 'https://basemap.at'],
        ['CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'],
      ],
    ],
    // The provider's credit line already names the licence: link both without repeating either.
    [
      'CC BY 4.0 scne.es',
      'CC BY 4.0 scne.es',
      [
        ['CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'],
        ['scne.es', 'https://www.scne.es/'],
      ],
    ],
  ] as const) {
    const id = showImagery({ ...IMAGE_CREDIT, text });
    const root = render(<><ViewportHud /><SiteContextAttribution /></>);
    const credit = root.querySelector('[data-testid="site-context-attribution"]');
    const links = [...credit?.querySelectorAll('a') ?? []];
    assert.equal(credit?.textContent, shown);
    assert.deepEqual(links.map(link => [link.textContent, link.getAttribute('href')]), expected);
    hideImagery(id);
    cleanup();
  }
});

test('the credit of the Austrian terrain links to its official page and to its licence', () => {
  const attribution = WORLDWIDE_CONTEXT_CATALOG.datasets.find(dataset => dataset.datasetId === 'als-dtm-1m-trieste')?.attribution;
  assert.ok(attribution);
  const terrain = { ...fixtureModel('terrain'), visible: true };
  useViewerStore.setState({ models: new Map([[terrain.id, terrain]]) });
  useViewerStore.getState().registerSiteContextModel(terrain.id, {
    kind: 'terrain', attribution, issues: [], complete: true, origin: [0, 0, 0],
  });
  const root = render(<><ViewportHud /><SiteContextAttribution /></>);
  const credit = root.querySelector('[data-testid="site-context-attribution"]');
  assert.equal(credit?.textContent, 'Bundesamt für Eich- und Vermessungswesen (BEV), ALS DTM 15.09.2025 · CC BY 4.0'
    + ' · Bundesamt für Eich- und Vermessungswesen (BEV), Höhen-Grid 07.02.2012 · CC BY 4.0', 'the terrain, and the grid that converts its heights');
  assert.deepEqual([...credit?.querySelectorAll('a') ?? []].map(link => link.getAttribute('href')),
    [attribution[0].termsUrl, 'https://creativecommons.org/licenses/by/4.0/', attribution[1].termsUrl, 'https://creativecommons.org/licenses/by/4.0/']);
});

test('the credit of the New York City buildings links to the public policies of NYC Open Data', () => {
  const text = 'City of New York, Office of Technology and Innovation · Building Footprints (NYC Open Data) · 5zhs-2jue · 2026-12-30';
  const id = showImagery({ ...IMAGE_CREDIT, text });
  const root = render(<><ViewportHud /><SiteContextAttribution /></>);
  const credit = root.querySelector('[data-testid="site-context-attribution"]');
  assert.equal(credit?.textContent, text);
  assert.deepEqual([...credit?.querySelectorAll('a') ?? []].map(link => link.getAttribute('href')), ['https://cityofnewyork.github.io/opendatatsm/publicpolicies.html']);
  hideImagery(id);
});

test('buildings measured by lidar credit the Environment Agency, its official record and its licence', () => {
  const licence = 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/';
  const text = '© Environment Agency copyright and/or database right 2022. All rights reserved. Lidar surface model (first return), surveyed 2016 to 2022';
  const buildings = { ...fixtureModel('buildings'), visible: true };
  useViewerStore.setState({ models: new Map([[buildings.id, buildings]]) });
  useViewerStore.getState().registerSiteContextModel(buildings.id, { kind: 'buildings', attribution: [{ ...IMAGE_CREDIT, text, licence: 'Open Government Licence v3.0', termsUrl: licence }], issues: [], complete: true, origin: [0, 0, 0] });
  const root = render(<><ViewportHud /><SiteContextAttribution /></>);
  const credit = root.querySelector('[data-testid="site-context-attribution"]');
  assert.equal(credit?.textContent, `${text} · OGL v3.0`);
  const links = [...credit?.querySelectorAll('a') ?? []].map(link => link.getAttribute('href'));
  assert.match(links[0] ?? '', /^https:\/\/www\.data\.gov\.uk\/dataset\/.*first-return-digital-surface-model/);
  assert.equal(links[1], licence);
});

test('the credit of the Vienna building blocks links to its official page and to its licence', () => {
  for (const datasetId of ['wien-baukoerpermodell', 'wien-baukoerpermodell-trieste'] as const) {
    const attribution = WORLDWIDE_CONTEXT_CATALOG.datasets.find(dataset => dataset.datasetId === datasetId)?.attribution;
    assert.ok(attribution, datasetId);
    assert.equal(attribution[0].termsUrl, 'https://digitales.wien.gv.at/ogd-nutzungsbedingungen/', datasetId);
    const buildings = { ...fixtureModel(datasetId), visible: true };
    useViewerStore.setState({ models: new Map([[buildings.id, buildings]]) });
    useViewerStore.getState().registerSiteContextModel(buildings.id, {
      kind: 'buildings', attribution, issues: [], complete: true, origin: [0, 0, 0],
    });
    const root = render(<><ViewportHud /><SiteContextAttribution /></>);
    const credit = root.querySelector('[data-testid="site-context-attribution"]');
    assert.equal(credit?.textContent, 'Datenquelle: Stadt Wien – data.wien.gv.at · CC BY 4.0', datasetId);
    assert.deepEqual([...credit?.querySelectorAll('a') ?? []].map(link => link.getAttribute('href')),
      [attribution[0].termsUrl, 'https://creativecommons.org/licenses/by/4.0/'], datasetId);
    cleanup();
    useViewerStore.setState(initial, true);
  }
});

test('messages in the viewport stay above the credits, at any height of theirs, and come down when they go', () => {
  const original = globalThis.ResizeObserver;
  const { innerHeight } = window;
  const reports: Array<() => void> = [];
  const observed: Element[] = [];
  globalThis.ResizeObserver = class {
    constructor(report: () => void) { reports.push(report); }
    observe(target: Element) { observed.push(target); } unobserve() {} disconnect() {}
  } as unknown as typeof ResizeObserver;
  try {
    const id = showImagery();
    const root = render(<div><ViewportHud /><SiteContextAttribution /><Toaster variant="absolute" /></div>);
    const credits = root.querySelector<HTMLElement>('[data-testid="site-context-attribution"]')!;
    const region = credits.closest<HTMLElement>('[data-hud-region]')!;
    const reserved = (edge = 'viewport') => document.documentElement.style.getPropertyValue(`--${edge}-credits-height`);
    // 300 px of the window are below the viewport, as with a docked panel.
    window.innerHeight = 1100;
    region.getBoundingClientRect = () => ({ bottom: 800 }) as DOMRect;
    for (const [top, height, windowHeight] of [[737.5, '63px', '363px'], [640, '160px', '460px']] as const) {
      credits.getBoundingClientRect = () => ({ top }) as DOMRect;
      act(() => reports.forEach(report => report()));
      assert.equal(reserved(), height);
      assert.equal(reserved('window'), windowHeight);
    }
    assert.match(root.querySelector('[data-toast-anchor]')!.className, /bottom-\(--viewport-message-bottom\)/);
    assert.deepEqual(observed.filter(target => target === credits || target === region || target === region.parentElement),
      [credits, region, region.parentElement], 'each observed once, however often sizes are reported');
    hideImagery(id);
    assert.equal(reserved(), '');
    assert.equal(reserved('window'), '');
  } finally {
    globalThis.ResizeObserver = original;
    window.innerHeight = innerHeight;
  }
});

test('processed GSI terrain links the visible credit to the official tile list', async () => {
  const { JAPAN_GSI_TERRAIN } = await import('@ifc-lite/site-context');
  const terrain = { ...fixtureModel('terrain'), visible: true };
  useViewerStore.setState({ models: new Map([[terrain.id, terrain]]) });
  useViewerStore.getState().registerSiteContextModel(terrain.id, {
    kind: 'terrain', attribution: [JAPAN_GSI_TERRAIN.credit], issues: [], complete: true, origin: [0, 0, 0],
  });
  const root = render(<><ViewportHud /><SiteContextAttribution /></>);
  const link = root.querySelector('[data-testid="site-context-attribution"] a');
  assert.equal(link?.getAttribute('href'), 'https://maps.gsi.go.jp/development/ichiran.html');
  assert.match(link?.textContent ?? '', /国土地理院.*加工/);
});
