/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { staticSource, type LcaDataset } from '@ifc-lite/lca';

let bundled: Promise<LcaDataset> | undefined;

/** The bundled KBOB edition, loaded on first use as its own chunk. A failed load is retried next time. */
export function loadBundledDataset(): Promise<LcaDataset> {
  bundled ??= import('@ifc-lite/lca/datasets/kbob-2009-1-2022-v9.0.json')
    .then((module) => staticSource(module.default).load())
    .catch((err: unknown) => {
      bundled = undefined;
      throw err;
    });
  return bundled;
}
