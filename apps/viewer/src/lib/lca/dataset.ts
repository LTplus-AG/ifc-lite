/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { lcadataSource, type LcaDataset } from '@ifc-lite/lca';

let dataset: Promise<LcaDataset> | undefined;

/** Load the pinned edition on demand and retry a failed fetch on the next call. */
export function loadLcaDataset(): Promise<LcaDataset> {
  dataset ??= lcadataSource({ version: '2009-1-2022-v9.0' }).load().catch((err: unknown) => {
    dataset = undefined;
    throw err;
  });
  return dataset;
}
