/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether a model is still the one it was a while ago (#14787): asked by everything that waits, or keeps something it
 * read off a model. An id alone does not tell: a model can be closed and opened again, or replaced, under the same id.
 */

import { keepsFlatMeshesStored } from '@/lib/geometry-backing/stored-flat-meshes';
import type { FederatedModel } from '@/store/types';

type Model = FederatedModel | undefined;

/**
 * Whether `now` is still the opening of a model that `then` was, not another one under the same id.
 * 1. The same data store is always the same opening: the load time can be set back later, and the source file named anew.
 * 2. A reopened model's stored shapes belong to its store, so with another store it is another opening.
 * 3. For any other model another store need not be another opening: a load publishes its store several times, and a
 *    server model gets its properties after its shapes, and again when they are read anew. There the source decides; a
 *    refresh reads a new file.
 */
export function sameOpening(then: Model, now: Model): boolean {
  if (!then || !now) return false;
  if (then.ifcDataStore && then.ifcDataStore === now.ifcDataStore) return true;
  if (keepsFlatMeshesStored(then)) return false;
  return then.loadedAt === now.loadedAt && then.sourceFile === now.sourceFile
    && then.processedModel?.sha256 === now.processedModel?.sha256 && then.processedModel?.serverUrl === now.processedModel?.serverUrl;
}

/** Whether, besides, its shapes are still where they were, so that a point picked on them counts: a shared room replaces and moves shapes within one opening. */
export function sameShapes(then: Model, now: Model): boolean {
  return sameOpening(then, now) && then?.roomShapesRevision === now?.roomShapesRevision;
}
