/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { isLandXmlSchema } from '@/hooks/ingest/landXmlSemantics';
import { keepsFlatMeshesStored } from '@/lib/geometry-backing/stored-flat-meshes';
import type { FederatedModel } from '@/store/types';
import { sharedRenderFrame } from './sharedRenderFrame';

/**
 * A model whose geometry is final. A model still streaming keeps receiving
 * batches meshed against the frame it started with, so moving what it has so
 * far would split it; it is converged when its own load settles.
 */
export function hasSettledGeometry(model: FederatedModel): boolean {
  return !model.gaussianSplat && model.geometryResult != null
    && model.loadState !== 'pending'
    && model.loadState !== 'streaming-geometry'
    && model.loadState !== 'error';
}

/** A LandXML document with lines and no surface: it takes over {@link meshBearingFrame} as a whole and nothing of it is moved. */
export function isMeshlessLandXml(model: FederatedModel): boolean {
  return !!model.sourceSchema && isLandXmlSchema(model.sourceSchema) && model.geometryResult?.meshes.length === 0;
}

/** The frame of the settled models that have meshes. A reopened model's stay in its stored copy, but the frame it draws in is as real as any (#14787). */
export function meshBearingFrame(models: Iterable<FederatedModel>): CoordinateInfo | null {
  return sharedRenderFrame([...models].filter((model) => hasSettledGeometry(model) && (!!model.geometryResult?.meshes?.length || keepsFlatMeshesStored(model))));
}
