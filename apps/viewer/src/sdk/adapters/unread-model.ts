/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { storedSceneRead } from '../../lib/geometry-backing/stored-scene-read.js';
import type { StoreApi } from './types.js';

/**
 * `adapter`, refusing calls while a reopened model is on screen and its data is still being read (#14752). The calls
 * cannot wait, and an empty answer would look like an empty model. `model:loaded` says when to ask. `always` names the
 * calls that need no model: refusing the end of a batch would leave it open, and later edits would land in it.
 */
export function refusingUnreadModel<T extends object>(store: StoreApi, adapter: T, always: readonly (keyof T & string)[] = []): T {
  const free: readonly string[] = always;
  const refusing = Object.entries(adapter).map(([name, member]) => [name, typeof member !== 'function' || free.includes(name) ? member : (...args: unknown[]) => {
    if (storedSceneRead() && [...store.getState().models.values()].some((model) => !model.ifcDataStore)) {
      throw new Error('The model is still being read. Ask again after "model:loaded".');
    }
    return member.apply(adapter, args);
  }]);
  return Object.fromEntries(refusing) as T;
}
