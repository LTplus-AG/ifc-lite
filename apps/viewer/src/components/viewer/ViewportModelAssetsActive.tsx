/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useModelAssetsSync } from './useModelAssetsSync.js';
import type { UsePointCloudSyncParams } from './usePointCloudSync.js';

export interface ViewportModelAssetsActiveProps extends UsePointCloudSyncParams {
  modelIdToIndex?: ReadonlyMap<string, number>;
  geometry: unknown;
}

export function ViewportModelAssetsActive(props: ViewportModelAssetsActiveProps): null {
  useModelAssetsSync(props);
  return null;
}
