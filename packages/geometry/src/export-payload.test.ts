/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The lazy export-payload loader keeps one load per payload and forgets a
 * failed one, without letting a stale reset drop a retry that is already
 * running (#12231 review). The wasm is mocked; the real payloads are loaded by
 * the CLI export tests.
 */

import { expect, it, vi } from 'vitest';

const init = vi.hoisted(() => vi.fn<() => Promise<void>>());

vi.mock('@ifc-lite/wasm/geoparquet', () => ({ default: init }));
vi.mock('./wasm-init-retry.js', () => ({ initWasmWithRetry: (run: () => Promise<void>) => run() }));
vi.mock('./node-wasm-bytes.js', () => ({ readNodeWasmBytes: async () => undefined }));

import { loadGeoParquetPayload } from './export-payload.js';

it('caches a retry started from a failed load while another caller still holds that load', async () => {
  init.mockRejectedValueOnce(new Error('first load fails')).mockResolvedValue(undefined);
  const first = loadGeoParquetPayload();
  let retry: Promise<unknown> | undefined;
  // Registered before the second caller: runs between the two callers' handlers.
  first.catch(() => { retry = loadGeoParquetPayload(); });
  const second = loadGeoParquetPayload();
  expect(second).toBe(first);
  await expect(second).rejects.toThrow('first load fails');
  await retry;
  expect(loadGeoParquetPayload()).toBe(retry);
  expect(init).toHaveBeenCalledTimes(2);
});
