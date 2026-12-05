/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ViewerState } from '@/store';
import { beginLayerPublish } from '@/store/mutation-permission';

export async function whileLayerPublishes<T>(store: { setState: (partial: Partial<ViewerState>) => void }, publish: () => Promise<T>): Promise<T> {
  const release = beginLayerPublish();
  try {
    store.setState({});
    return await publish();
  } finally {
    release();
    // Zustand may stop notifying at a throwing subscriber. The dedicated
    // listeners still run so edit controls can read the released lock.
    try { store.setState({}); } catch (error) { console.error('[layers] a store listener failed on the publish lock release', error); }
  }
}

