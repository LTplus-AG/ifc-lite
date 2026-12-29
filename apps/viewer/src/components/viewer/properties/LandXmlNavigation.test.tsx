/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, click, render, type } from '@/test/render.js';
import type { LandXmlSourceRef, LandXmlTinDocument } from '@/hooks/ingest/landXmlSemantics.js';
import { registerLocale, setLocale } from '@/i18n/registry.js';
import { LandXmlModelSourceNavigation } from './LandXmlModelSourceNavigation.js';
import { LandXmlSourceInspector } from './LandXmlSourceInspector.js';

afterEach(cleanup);

// The alignment header takes the first slot, so segment 100 starts page two.
function survey(): LandXmlTinDocument {
  return {
    format: 'landxml', schema: 'LandXML-1.2', version: '1.2',
    capabilities: { renderableTin: false, preservedOnlySurfaces: 0, unknownExtensions: 0 },
    units: { linearUnit: 'meter', elevationUnit: 'meter', linearScaleToMeters: 1, elevationScaleToMeters: 1, assumed: false },
    alignments: [{
      sourceId: 'road', ordinal: 1, name: 'Main', length: 100, staStart: 1000,
      profileSourceIds: [], crossSectionSourceIds: [], cantStations: [], superelevations: [], unsupportedTransitions: [],
      segments: Array.from({ length: 100 }, (_, index) => ({
        sourceId: `line:${index + 1}`, ordinal: index + 1,
        primitive: {
          kind: 'line', declaredLength: 1,
          start: { kind: 'coordinates', point: { northing: index, easting: 0, elevation: null } },
          end: { kind: 'coordinates', point: { northing: index + 1, easting: 0, elevation: null } },
        },
      })),
    }],
    surfaces: [], extensions: [], warnings: [], profiles: [], crossSections: [], crossSectionSurfaces: [],
    roadways: [], capabilityDiagnostics: [], preservedOnlyExtensions: [], rendering: { meshProvenance: [], surfaceCounts: [] },
  };
}

function button(ui: HTMLElement, label: string) {
  const match = [...ui.querySelectorAll('button')].find(node => node.textContent === label);
  assert.ok(match, label);
  return match;
}

test('#13381 LandXML navigation retains model identity and exposes the current record across pages', () => {
  const selected = { modelId: 'survey', sourceId: 'line:100' };
  const picks: LandXmlSourceRef[] = [];
  const ui = render(<LandXmlModelSourceNavigation modelId="survey" document={survey()} selected={selected}
    onSelect={ref => picks.push(ref)} />);
  assert.equal(button(ui, 'Previous').disabled, true);
  assert.equal(ui.querySelector('[aria-current="true"]'), null);
  click(button(ui, 'Next'));
  assert.equal(button(ui, 'Next').disabled, true);
  const current = ui.querySelector('button[aria-current="true"]');
  assert.ok(current);
  assert.equal(current.querySelector('span')?.textContent, 'Segment 100');
  click(current);
  click(button(ui, 'Previous'));
  click(button(ui, 'Alignment: Main'));
  assert.deepEqual(picks, [selected, { modelId: 'survey', sourceId: 'road' }]);
});

test('#13381 LandXML alignment keeps independent numeric probes and a native mode selector while paging', () => {
  const models = new Map([['survey', { landXmlDocument: survey() }]]);
  const picks: LandXmlSourceRef[] = [];
  const ui = render(<LandXmlSourceInspector models={models} selected={{ modelId: 'survey', sourceId: 'road' }}
    onSelect={ref => picks.push(ref)} />);
  const mode = ui.querySelector('select');
  assert.ok(mode);
  function numberField(label: string) {
    const input = ui.querySelector<HTMLInputElement>(`input[type="number"][aria-label="${label}"]`);
    assert.ok(input, label);
    return input;
  }
  type(numberField('Geometric distance'), '12.5');
  type(numberField('Right offset'), '-2');
  act(() => { mode.value = 'station'; mode.dispatchEvent(new Event('change', { bubbles: true })); });
  type(numberField('Displayed station'), '1010');
  click(button(ui, 'Next'));
  click(button(ui, 'Segment 100: line'));
  assert.deepEqual(picks, [{ modelId: 'survey', sourceId: 'line:100' }]);
  assert.equal(numberField('Displayed station').value, '1010');
  act(() => { mode.value = 'distance'; mode.dispatchEvent(new Event('change', { bubbles: true })); });
  assert.equal(numberField('Geometric distance').value, '12.5');
  assert.equal(numberField('Right offset').value, '-2');
});

test('#14777 the LandXML surface state follows the locale in navigation and inspection', async () => {
  const document = survey();
  const selected = { modelId: 'survey', sourceId: 'landxml:surface:1' };
  document.surfaces = (['rendered', 'preserved_only', 'unsupported'] as const).map((renderState, i) => ({
    sourceId: `landxml:surface:${i + 1}`, ordinal: i, sourcePath: '/LandXML/Surfaces/Surface',
    name: `Surface ${i + 1}`, kind: 'tin', renderState, properties: {}, definitionProperties: {},
    points: [], sourceDataPoints: [], faces: [], faceSourceIds: [], faceVisibility: [],
    hiddenFaceCount: 0, boundaries: [], breaklines: [], contours: [],
  }));
  const models = new Map([['survey', { landXmlDocument: document }]]);
  const labels = { en: 'Displayed', de: 'Dargestellt', fr: 'Affichée', it: 'Visualizzata', ru: 'Отображается' };
  for (const tag of ['de', 'fr', 'it', 'ru'] as const) {
    registerLocale(tag, (await import(`../../../i18n/locales/${tag}.ts`)).default);
  }
  const nav = render(<LandXmlModelSourceNavigation modelId="survey" document={document} selected={selected} onSelect={() => undefined} />);
  const inspector = render(<LandXmlSourceInspector models={models} selected={selected} onSelect={() => undefined} />);
  try {
    for (const tag of ['en', 'de', 'fr', 'it', 'ru'] as const) {
      act(() => setLocale(tag));
      assert.ok(nav.textContent?.includes(labels[tag]), tag);
      assert.ok(inspector.textContent?.includes(labels[tag]), tag);
      assert.doesNotMatch(nav.textContent ?? '', /preserved_only|unsupported|rendered/);
    }
  } finally {
    act(() => setLocale('en'));
  }
});
