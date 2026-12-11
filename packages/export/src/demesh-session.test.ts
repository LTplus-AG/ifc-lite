/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { GeometryProcessor } from '@ifc-lite/geometry';
import { afterEach, expect, it, vi } from 'vitest';
import { DemeshSession } from './demesh-session.js';

afterEach(() => vi.restoreAllMocks());

it('#12992 stops an in-flight simplification when the session is destroyed during the WASM wait', async () => {
  let entered!: () => void;
  let resume!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const waiting = new Promise<void>((resolve) => { resume = resolve; });
  const waitForWasm = () => {
    entered();
    return waiting;
  };
  const init = vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
  // The revert oracle runs this against the old monolithic init path as well.
  if (typeof GeometryProcessor.prototype.ensureExtras === 'function') {
    vi.spyOn(GeometryProcessor.prototype, 'ensureExtras').mockImplementation(waitForWasm);
  } else {
    init.mockImplementation(waitForWasm);
  }
  const dispose = vi.spyOn(GeometryProcessor.prototype, 'dispose').mockReturnValue(undefined);
  const simplify = vi.spyOn(GeometryProcessor.prototype, 'simplifyMeshes')
    .mockReturnValue({ elements: [], skipped: [] });
  const session = new DemeshSession(new Uint8Array(), { meshes: [], unitScale: 1 });

  const pending = session.simplify([1]);
  await started;
  session.destroy();
  resume();

  await expect(pending).rejects.toThrow('DemeshSession was destroyed');
  expect(simplify).not.toHaveBeenCalled();
  expect(dispose).toHaveBeenCalledTimes(1);
});
