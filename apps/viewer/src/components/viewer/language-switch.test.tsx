/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Text translated inside a memo keyed on `t` kept the previous language after a
 * switch, because `t` is the same function in every locale (#13381). Each case
 * mounts the real component and switches the language while it is on screen.
 */

import '@/test/setup-dom.js';
import '@/test/content-backup-fixture.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act, type ReactElement } from 'react';
import type { GeometryResult } from '@ifc-lite/geometry';
import { AssistantRecipeIdeas } from '@/components/extensions/AssistantRecipeIdeas';
import { registerLocale, setLocale } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { cleanup, click, render } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { tabularFixtureStore } from '@/test/tabular-store-fixture';
import { parseFixtureModel } from './anonymized-export/anonymized-export-fixture.test-support';
import { RecipeLibrary } from './assistant/RecipeLibrary';
import { KmzExportDialog } from './KmzExportDialog';
import { PdfViewAppearanceSection } from './PdfViewAppearanceSection';
import { ShareDialog } from './ShareDialog';

registerLocale('qa', {
  'assistantRecipes.curated.clash.title': 'Kollisionen abstimmen',
  'sheetsPdf.pdfView.shadingResolution': 'Schattierung {dpi}',
  'sheetsPdf.pdfView.shadingResolutionCapped': 'Schattierung {dpi} von {maxDpi}',
  'shareDialog.shareSkipped.allRefused': 'Nicht teilbar: {models}',
  'geometryExport.shared.currentModelFallbackName': 'Umgebungsmodell',
});

const initial = useViewerStore.getState();
afterEach(() => {
  cleanup();
  act(() => setLocale('en'));
  useViewerStore.setState(initial, true);
});

const pageText = () => document.body.textContent ?? '';

function followsSwitch(element: ReactElement, english: RegExp, translated: RegExp) {
  render(element);
  assert.match(pageText(), english);
  act(() => setLocale('qa'));
  assert.match(pageText(), translated);
  assert.doesNotMatch(pageText(), english);
}

it('#13381 the recipe library retitles its built-in recipes', () => {
  followsSwitch(<RecipeLibrary />, /Clash coordination/, /Kollisionen abstimmen/);
});

it('#13381 the Ideas panel retitles its built-in recipes', () => {
  followsSwitch(<AssistantRecipeIdeas />, /Clash coordination/, /Kollisionen abstimmen/);
});

it('#13381 the PDF view dialog retranslates its shading resolution', () => {
  followsSwitch(
    <PdfViewAppearanceSection
      renderMode="shaded" onRenderModeChange={() => {}}
      showHiddenEdges={false} onShowHiddenEdgesChange={() => {}}
      showScaleStamp={false} onShowScaleStampChange={() => {}}
      scaleLabel={null} drawingWidthMm={190} drawingHeightMm={277}
    />,
    /Shading resolution: \d+ dpi/, /Schattierung \d+/,
  );
});

it('#13381 the Share dialog retranslates which models it cannot share', () => {
  const model = { ...fixtureModel('terrain.3dm'), schemaVersion: 'IFC4' as const, ifcDataStore: tabularFixtureStore() };
  useViewerStore.setState(fixtureModels(model));
  followsSwitch(
    <ShareDialog open onOpenChange={() => {}} />,
    /Nothing here can be shared, no IFC records to share from: terrain\.3dm\./, /Nicht teilbar: terrain\.3dm/,
  );
});

it('#13381 the KMZ dialog renames an unnamed model', async () => {
  const zero = { x: 0, y: 0, z: 0 };
  const geometryResult: GeometryResult = {
    meshes: [{ expressId: 1, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] }],
    totalTriangles: 1, totalVertices: 3,
    coordinateInfo: { originShift: zero, hasLargeCoordinates: false,
      originalBounds: { min: zero, max: { x: 1, y: 1, z: 0 } }, shiftedBounds: { min: zero, max: { x: 1, y: 1, z: 0 } } },
  };
  useViewerStore.setState({
    models: new Map(), geometryResult, ifcDataStore: await parseFixtureModel(),
    georefMutations: new Map([['__legacy__', {
      mapConversion: { eastings: 8, northings: 47, orthogonalHeight: 0 }, projectedCRS: { name: 'EPSG:4326' },
    }]]),
  });
  const trigger = render(<KmzExportDialog surface="ribbon" />).querySelector('button');
  assert.ok(trigger, 'the dialog has a trigger');
  click(trigger);
  const filename = () => document.querySelector('[data-export-dialog-shell] p .font-mono')?.textContent ?? '';
  assert.match(filename(), /\.kmz$/);
  assert.doesNotMatch(filename(), /Umgebungsmodell/);
  act(() => setLocale('qa'));
  assert.equal(filename(), 'Umgebungsmodell.kmz');
});
