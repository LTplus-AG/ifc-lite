/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight count of BCF outbox records currently in the `'sending'` state.
 * Keeps `ActivityTrayButton` (mounted on boot in the status bar) decoupled
 * from `outbox-store` and its codecs until BCF publication actually loads.
 */

import { create } from 'zustand';

export const useBcfOutboxSendingCount = create<number>(() => 0);
