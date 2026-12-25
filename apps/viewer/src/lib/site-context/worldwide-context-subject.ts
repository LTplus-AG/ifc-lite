/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolveTransformOperation } from '@ifc-lite/geo';
import { matchContextSubject, type ContextSnapshot, type SiteContextLayer } from '@ifc-lite/site-context';
import { canonicalRendererPlacement } from '@/hooks/ingest/federationCanonicalReference';
import { ModelShapesChangedError, ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
import { awaitTargetStoredSceneRead } from '@/lib/geometry-backing/hydrate-stored-model';
import { useViewerStore } from '@/store';
import { modelPlacement } from './site-context-anchor';
import { modelFootprint } from './site-context-subject';

export async function markWorldwideSubject(snapshot: ContextSnapshot, layer: SiteContextLayer, modelId: string): Promise<void> {
  const unread = awaitTargetStoredSceneRead(useViewerStore.getState, modelId);
  if (unread) {
    try { await unread; } catch (error) {
      if (error instanceof ModelShapesUnreadableError) {
        layer.issues.push({ code: 'context-subject-unreadable', severity: 'warning', message: error.message });
        return;
      }
      throw error;
    }
  }
  const model = useViewerStore.getState().models.get(modelId);
  if (!model || !snapshot.frame.crs || layer.features.some(feature => feature.subject)) return;
  const { frame } = modelPlacement(model);
  const crs = frame?.spatialReference.horizontal?.id;
  if (!frame || !crs) return;
  let footprint: Array<[number, number]> | null;
  try {
    footprint = await modelFootprint(model, canonicalRendererPlacement(frame));
  } catch (error) {
    if (error instanceof ModelShapesUnreadableError || error instanceof ModelShapesChangedError) {
      layer.issues.push({ code: 'context-subject-unreadable', severity: 'warning', message: error.message });
      return;
    }
    throw error;
  }
  if (!footprint) return;
  let ring = footprint.map(([x, y]) => ({ x, y }));
  if (crs !== snapshot.frame.crs) {
    const operation = await resolveTransformOperation({
      source: { crs: { name: crs }, axisOrder: 'east-north' },
      target: { crs: { name: snapshot.frame.crs }, axisOrder: 'east-north', horizontalUnit: 'metre' },
      requestedToleranceMetres: 1, accuracyPolicy: 'require-established',
    });
    if (operation.kind === 'refused') return;
    const transformed = footprint.map(point => operation.transform(point));
    if (transformed.some(point => !point)) return;
    ring = transformed.flatMap(point => point ? [{ x: point[0], y: point[1] }] : []);
  }

  const candidates = matchContextSubject(ring, layer.features);
  if (candidates.length > 1) {
    layer.issues.push({ code: 'context-subject-ambiguous', severity: 'warning',
      message: 'Several nearby buildings overlap the project footprint. Review their visibility before using the scene for shadows.' });
    return;
  }
  const candidate = candidates[0];
  if (!candidate) return;
  for (const index of candidate.indices) {
    const feature = layer.features[index];
    feature.subject = true;
    feature.provenance.subjectMatch = { method: 'footprint', overlap: candidate.overlap };
  }
}
