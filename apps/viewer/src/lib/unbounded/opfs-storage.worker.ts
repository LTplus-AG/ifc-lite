/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dedicated OPFS Storage Worker for unbounded local IFC streaming.
 *
 * Thin DedicatedWorker RPC wrapper around `OpfsStorageController` so all
 * `FileSystemSyncAccessHandle` ownership stays pinned to one worker while all
 * persistence, table-fence restoration, and handle-leak cleanup logic remains
 * directly unit-testable in Node.
 */

import {
  createBrowserOpfsHost,
  OpfsStorageController,
} from './opfs-storage-session.js';
import { signsOfLife } from './opfs-storage-host.js';
import {
  createSerializedOpfsDispatcher,
  type OpfsWorkerRequest,
} from './opfs-worker-dispatch.js';
import { postWorkerMessage } from './worker-post.js';

export type { UnboundedManifest } from './opfs-storage-session.js';

const controller = new OpfsStorageController(createBrowserOpfsHost(signsOfLife(alive => { postWorkerMessage({ alive }); })));
const dispatch = createSerializedOpfsDispatcher(controller, postWorkerMessage);

self.onmessage = (ev: MessageEvent<OpfsWorkerRequest>) => {
  void dispatch(ev.data);
};
// Without a reply the request would stay open for good (#14653).
self.onmessageerror = () => { void dispatch('unreadable'); };
