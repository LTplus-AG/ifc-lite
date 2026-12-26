/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Refusal reasons in terrain cutting/replacement, zone emission, comparison
 * and BCF publication follow the active language while keeping English on
 * `error.message` / `refusal.reason` for logs, scripts and existing tests (#14777).
 */

import assert from 'node:assert/strict';
import { afterEach, before, it } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { registerLocale, setLocale } from '@/i18n/registry';
import { requiredModule } from '@/i18n/__tests__/required-module';
import { refusalFrom, shownRefusal } from '@/lib/refusal';
import { subtractTerrain, terrainTriangles, type TerrainTriangle } from './terrain-replacement-geometry';
import { emitRefusalText } from '@/lib/zones/emit-spatial-zones';
import { snapshotComparison } from '@/lib/compare/savedComparisons';
import {
  publishNativeBcfReview,
  stageBcfPublicationReview,
  useBcfPublicationReview,
} from '@/lib/bcf-publication/review-candidate';

before(async () => {
  for (const tag of ['de', 'fr', 'it', 'ru'] as const) {
    registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default);
  }
});
afterEach(() => { setLocale('en'); });

function square(): MeshData {
  return {
    expressId: 1,
    positions: new Float32Array([0, 0, 0, 2, 0, 0, 2, 0, 2, 0, 0, 2]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    color: [1, 1, 1, 1],
  };
}

it('#14777 terrain replacement geometry refusals render in German and keep English reasons', async () => {
  const beside: TerrainTriangle[] = [[[50, 50], [60, 50], [50, 60]]];
  let caught: unknown;
  try {
    await subtractTerrain([{ ...square(), origin: [Number.NaN, 0, 0] }], beside, [0, 0, 0]);
  } catch (error) { caught = error; }
  const posRefusal = refusalFrom(caught);
  assert.match(posRefusal.reason, /^The position of the terrain is not a number/);
  setLocale('de');
  const dePos = shownRefusal(posRefusal);
  assert.match(dePos, /Position des Geländes ist keine Zahl/);
  assert.doesNotMatch(dePos, /position of the terrain/i);

  let chanErr: unknown;
  try {
    await subtractTerrain([{ ...square(), entityIds: new Uint32Array([1]) }], beside, [0, 0, 0]);
  } catch (error) { chanErr = error; }
  const deChan = shownRefusal(refusalFrom(chanErr));
  assert.match(deChan, /zusammengeführten oder texturierten Vertex-Kanäle/);
  assert.doesNotMatch(deChan, /merged or textured/i);

  let triErr: unknown;
  const tooMany = { ...square(), indices: new Uint32Array(2049 * 3) };
  try { terrainTriangles([tooMany], [0, 0, 0]); } catch (error) { triErr = error; }
  const deTri = shownRefusal(refusalFrom(triErr));
  assert.match(deTri, /zu viele Dreiecke/);
  assert.doesNotMatch(deTri, /triangle budget/i);

  const { budgetLedgerRefusal, clipTerrainRefusalError, terrainRefusalError } = await requiredModule(
    () => import('../terrain-refusals'),
    'terrain clipper and budget ledger errors map to localized refusals',
  );
  const clipped = clipTerrainRefusalError(new Error('terrain clipping work budget exceeded'));
  const deClip = shownRefusal(refusalFrom(clipped));
  assert.match(deClip, /zu detailliert zum Ausschneiden/);
  assert.doesNotMatch(deClip, /work budget/i);

  const gpuErr = terrainRefusalError('terrain.budgetRefused', {
    reason: budgetLedgerRefusal({ ok: false, reason: 'capacity', resource: 'gpuBytes' }),
  });
  assert.equal(gpuErr.name, 'Error');
  assert.match(refusalFrom(gpuErr).reason, /graphics memory limit reached/);
  const deGpu = shownRefusal(refusalFrom(gpuErr));
  assert.match(deGpu, /Speicherbudget für die Geländeersetzung abgelehnt: Grafikspeicher-Limit erreicht/);
  assert.doesNotMatch(deGpu, /\bcapacity\b|gpuBytes/i);

  const staleErr = terrainRefusalError('terrain.retainedRefused', {
    reason: budgetLedgerRefusal({ ok: false, reason: 'stale-generation' }),
  });
  assert.equal(staleErr.name, 'Error');
  const deStale = shownRefusal(refusalFrom(staleErr));
  assert.match(deStale, /Szene hat sich geändert/);
  assert.doesNotMatch(deStale, /stale-generation/i);
});

it('#14777 zone emission refusals render in German and switch back to English', () => {
  setLocale('de');
  const deSchema = emitRefusalText('schema-too-old', 'Haus.ifc');
  const deMembers = emitRefusalText('no-members', 'Haus.ifc');
  assert.match(deSchema, /Haus\.ifc verwendet IFC2X3/);
  assert.doesNotMatch(deSchema, /which has no/);
  assert.match(deMembers, /Kein Bauteil von Haus\.ifc/);
  assert.doesNotMatch(deMembers, /No element of/);

  setLocale('en');
  assert.match(emitRefusalText('schema-too-old', 'Haus.ifc'), /Haus\.ifc is IFC2X3, which has no IfcSpatialZone/);
  assert.match(emitRefusalText('no-members', 'Haus.ifc'), /No element of Haus\.ifc is in a zone of this set/);
});

it('#14777 comparison and BCF publication review refusals render in German while preserving English messages', async () => {
  let compareErr: unknown;
  try {
    snapshotComparison({ baseModelId: 'a', headModelId: 'b' } as never, new Map(), 'test');
  } catch (error) { compareErr = error; }
  assert.match(refusalFrom(compareErr).reason, /Both compared models must still be loaded/);
  setLocale('de');
  const deCompare = shownRefusal(refusalFrom(compareErr));
  assert.match(deCompare, /Beide verglichenen Modelle müssen noch geladen sein/);
  assert.doesNotMatch(deCompare, /Both compared models/);

  const target = { serverUrl: 'https://bcf.example.test', projectId: 'p1', userId: 'u1' };
  const batch = { id: 'b1', modifiedAt: '2026-01-01T00:00:00Z' } as never;
  const plan = { record: { entries: [] } } as never;
  stageBcfPublicationReview(batch, target, {}, plan, {} as never);
  let bcfErr: unknown;
  try {
    await publishNativeBcfReview(
      { id: 'b1', modifiedAt: '2026-01-01T00:01:00Z' } as never,
      target,
      {} as never,
      {},
    );
  } catch (error) {
    bcfErr = error;
  } finally {
    useBcfPublicationReview.setState({ candidate: null });
  }
  assert.match(refusalFrom(bcfErr).reason, /The staged BCF publication changed/);
  const deBcf = shownRefusal(refusalFrom(bcfErr));
  assert.match(deBcf, /vorbereitete BCF-Veröffentlichung hat sich geändert/);
  assert.doesNotMatch(deBcf, /staged BCF publication/i);
});
