/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import de from '@/i18n/locales/de';
import { registerLocale, setLocale } from '@/i18n/registry';
import { toast } from '@/components/ui/toast';
import type { TerrainImageryDrape } from '@/lib/terrain-imagery/drape-state';
import { drapeRasterOnTerrains, reportDrapeOutcomes } from './terrainImageryDrape';

const original = { success: toast.success, error: toast.error };
let messages: string[];
beforeEach(() => {
  messages = [];
  toast.success = (message: string) => { messages.push(message); };
  toast.error = (message: string) => { messages.push(message); };
});
afterEach(() => { setLocale('en'); Object.assign(toast, original); });

const outcomes: Parameters<typeof reportDrapeOutcomes>[0] = [
  { modelId: 'a', modelName: 'Hang', result: { ok: true, value: { sourceName: 'ortho.tif', coveredVertices: 1, totalVertices: 8 } as TerrainImageryDrape } },
  { modelId: 'b', modelName: 'Tal', result: { ok: false, reason: 'X' } },
];

test('the result of draping an own image is told in the chosen language', () => {
  registerLocale('de', de);
  setLocale('de');
  reportDrapeOutcomes(outcomes);
  assert.ok(messages[0] === 'ortho.tif liegt auf Hang: 12,5 % der Geländepunkte sind abgedeckt.', `the draped terrain: ${messages[0]}`);
  assert.ok(messages[1] === 'Bild nicht auf Tal gelegt: X', `the terrain without image: ${messages[1]}`);
});

test('the English wording of the result is unchanged', () => {
  reportDrapeOutcomes(outcomes);
  assert.ok(messages[0] === 'ortho.tif draped on Hang: 12.5 % of its vertices covered.', messages[0]);
  assert.ok(messages[1] === 'Imagery not draped on Tal: X', messages[1]);
});

test('an image without a terrain says so in the chosen language', async () => {
  registerLocale('de', de);
  setLocale('de');
  const raster = { name: 'ortho.tif', source: 'file' } as Parameters<typeof drapeRasterOnTerrains>[0];
  const reason = await drapeRasterOnTerrains(raster).then(() => 'draped', (error: Error) => error.message);
  assert.ok(reason === 'ortho.tif ist ein Bild und kein Modell: zuerst ein LandXML-Gelände laden, dann das Bild auflegen.', reason);
});
