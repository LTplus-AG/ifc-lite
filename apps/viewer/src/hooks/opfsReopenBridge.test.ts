/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getOpfsFastReopen, isOpfsCacheEnabled, registerOpfsFastReopen, type OpfsFastReopenHandler } from './opfsReopenBridge.js';

function withSearch(search: string, fn: () => void): void {
  const prev = (globalThis as { location?: unknown }).location;
  Object.defineProperty(globalThis, 'location', {
    value: { search },
    configurable: true,
    writable: true,
  });
  try {
    fn();
  } finally {
    if (prev === undefined) {
      delete (globalThis as { location?: unknown }).location;
    } else {
      Object.defineProperty(globalThis, 'location', { value: prev, configurable: true, writable: true });
    }
  }
}

describe('opfsReopenBridge', () => {
  it('registers and exposes the preloaded OPFS fast-reopen handler', () => {
    const handler: OpfsFastReopenHandler = async () => 'miss';
    registerOpfsFastReopen(handler);
    assert.strictEqual(getOpfsFastReopen(), handler);
  });

  it('defaults OPFS cache on and honors the ?perf.opfsCache=0 kill switch', () => {
    withSearch('', () => assert.strictEqual(isOpfsCacheEnabled(), true));
    withSearch('?perf.opfsCache=1', () => assert.strictEqual(isOpfsCacheEnabled(), true));
    withSearch('?perf.opfsCache=true', () => assert.strictEqual(isOpfsCacheEnabled(), true));
    withSearch('?perf.opfsCache=0', () => assert.strictEqual(isOpfsCacheEnabled(), false));
    withSearch('?perf.opfsCache=false', () => assert.strictEqual(isOpfsCacheEnabled(), false));
  });
});
