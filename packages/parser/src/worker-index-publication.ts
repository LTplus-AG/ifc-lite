/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Re-export barrel for worker index publication halves.
 * Production entry points import `./worker-index-publisher.js` (worker) or
 * `./worker-index-receiver.js` (main thread) directly so each bundle only
 * carries its own half.
 */

export { WorkerIndexPublisher } from './worker-index-publisher.js';
export { WorkerIndexReceiver } from './worker-index-receiver.js';
export { LazyPackedIdListMap } from './packed-id-list-map.js';
export type { IndexTransportMode, WorkerStorePayload } from './worker-index-types.js';
