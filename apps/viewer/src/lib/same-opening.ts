/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { FederatedModel } from '@/store/types';

/**
 * Whether `now` is still the opening of a model that `then` was, not another one under the same id (#14787). Told by
 * where the model came from, not by its data store: a load publishes its store several times, and a server model gets
 * its properties after its shapes, and again when they are read anew. A refresh keeps `loadedAt` but reads a new file.
 */
export function sameOpening(then: FederatedModel | undefined, now: FederatedModel | undefined): boolean {
  return then !== undefined && now !== undefined && then.loadedAt === now.loadedAt && then.sourceFile === now.sourceFile
    && then.processedModel?.sha256 === now.processedModel?.sha256 && then.processedModel?.serverUrl === now.processedModel?.serverUrl;
}
