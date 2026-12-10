/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { retryWebGPU, useWebGPU, type WebGPUStatus } from './useWebGPU.js';

function Probe({ onStatus }: { onStatus: (status: WebGPUStatus) => void }) {
  const status = useWebGPU();
  onStatus(status);
  return null;
}

const originalIsSecureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
const originalGpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');

function setSecureContext(value: boolean) {
  Object.defineProperty(window, 'isSecureContext', { value, configurable: true });
}

function setNavigatorGpu(value: unknown) {
  Object.defineProperty(navigator, 'gpu', { value, configurable: true });
}

afterEach(() => {
  if (originalIsSecureContext) Object.defineProperty(window, 'isSecureContext', originalIsSecureContext);
  else Reflect.deleteProperty(window, 'isSecureContext');
  if (originalGpu) Object.defineProperty(navigator, 'gpu', originalGpu);
  else Reflect.deleteProperty(navigator, 'gpu');
});

describe('useWebGPU settled probe', () => {
  it('#12305 exposes a settled probe on the first consumer commit', async () => {
    setSecureContext(true);
    let calls = 0;
    setNavigatorGpu({ requestAdapter: async () => { calls++; return {}; } });
    await retryWebGPU();
    const container = document.createElement('div');
    const root = createRoot(container);
    const commits: boolean[] = [];
    let supported = false;
    try {
      act(() => root.render(
        <Profiler id="gpu" onRender={() => { commits.push(supported); }}>
          <Probe onStatus={status => { supported = status.supported; }} />
        </Profiler>,
      ));
      assert.equal(commits[0], true);
      assert.equal(calls, 1, 'the consumer reuses the settled browser probe');
    } finally { act(() => root.unmount()); }
  });
});
