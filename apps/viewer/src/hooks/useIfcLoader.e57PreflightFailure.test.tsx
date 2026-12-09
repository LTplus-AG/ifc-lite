/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #13042 / #13043: point-cloud spatial preflight failures (truncated E57 XML,
 * LAS/LAZ preflight errors and aborts) must settle cleanly in the point-cloud
 * error path and never escape into the outer `ifc_model_load`
 * `posthog.captureException`.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import { posthog } from '@/lib/analytics';
import { scanTestRenderer } from '@/test/scan-federation';
import { useIfcLoader } from './useIfcLoader.js';
import { setGlobalRendererRef } from './useBCF.js';

/** Valid 48-byte ASTM-E57 header declaring an ~8.97 GB XML tail, backed by only 64 bytes. */
function truncatedE57File(name: string): File {
  const bytes = new Uint8Array(64);
  bytes.set(new TextEncoder().encode('ASTM-E57'), 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 1, true);
  view.setUint32(12, 0, true);
  view.setBigUint64(16, 8_973_321_216n, true); // filePhysicalLength (~8.97 GB)
  view.setBigUint64(24, 8_973_317_660n, true); // xmlPhysicalOffset -> logical 8,938,265,640
  view.setBigUint64(32, 3312n, true);          // xmlLogicalLength
  view.setBigUint64(40, 1024n, true);          // pageSize
  return new File([bytes], name);
}

/** Valid LASF head whose spatial preflight slice (0..375) rejects with `error`. */
function failingLasPreflightFile(name: string, error: unknown): File {
  const bytes = new Uint8Array(256);
  bytes.set(new TextEncoder().encode('LASF'), 0);
  const file = new File([bytes], name);
  const origSlice = file.slice.bind(file);
  file.slice = (start?: number, end?: number, contentType?: string) => {
    const sliced = origSlice(start, end, contentType);
    if (start === 0 && end === 375) {
      sliced.arrayBuffer = () => Promise.reject(error);
    }
    return sliced;
  };
  return file;
}

let hookApi: ReturnType<typeof useIfcLoader> | null = null;
function Probe(): null {
  hookApi = useIfcLoader();
  return null;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(async () => {
  hookApi = null;
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  const { renderer } = scanTestRenderer();
  renderer.whenReady = async () => {};
  setGlobalRendererRef({ current: renderer as Renderer });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root!.render(<Probe />); });
  assert.ok(hookApi, 'the hook must expose loadFile');
});

afterEach(async () => {
  mock.restoreAll();
  setGlobalRendererRef({ current: null });
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  container?.remove();
  container = null;
  useViewerStore.getState().clearAllModels();
});

describe('useIfcLoader point-cloud spatial preflight failures (#13042)', () => {
  it('settles a primary truncated E57 XML preflight error without capturing an ifc_model_load exception', async () => {
    const capture = mock.method(posthog, 'captureException', () => undefined);
    const consoleError = mock.method(console, 'error', () => undefined);
    try {
      await act(async () => {
        await hookApi!.loadFile(truncatedE57File('truncated-scan.e57'), { kind: 'primary', modelId: 'e57-truncated' });
      });
    } finally {
      consoleError.mock.restore();
    }

    assert.equal(capture.mock.callCount(), 0, 'truncated E57 preflight must not hit outer posthog.captureException');
    const state = useViewerStore.getState();
    assert.equal(state.models.get('e57-truncated'), undefined, 'empty failed primary placeholder is discarded');
    assert.match(state.error ?? '', /file is invalid/i, 'user-facing error should use invalid_input guidance');
    assert.equal(state.loading, false);
  });

  it('settles a federated truncated E57 XML preflight error without capturing an ifc_model_load exception', async () => {
    const capture = mock.method(posthog, 'captureException', () => undefined);
    const consoleError = mock.method(console, 'error', () => undefined);
    try {
      await act(async () => {
        await hookApi!.loadFile(truncatedE57File('truncated-fed.e57'), { kind: 'federated', modelId: 'e57-fed' });
      });
    } finally {
      consoleError.mock.restore();
    }

    assert.equal(capture.mock.callCount(), 0, 'federated truncated E57 preflight must not hit outer posthog.captureException');
    const state = useViewerStore.getState();
    assert.match(state.error ?? '', /file is invalid/i, 'user-facing error should use invalid_input guidance');
    assert.equal(state.loading, false);
  });

  it('settles a LAS spatial preflight AbortError as cancelled without capturing an exception', async () => {
    const capture = mock.method(posthog, 'captureException', () => undefined);
    await act(async () => {
      await hookApi!.loadFile(
        failingLasPreflightFile('aborted-scan.las', new DOMException('Aborted', 'AbortError')),
        { kind: 'primary', modelId: 'las-aborted' },
      );
    });

    assert.equal(capture.mock.callCount(), 0, 'aborted LAS preflight must not hit outer posthog.captureException');
    const state = useViewerStore.getState();
    assert.equal(state.models.get('las-aborted')?.loadError, 'cancelled');
    assert.equal(state.error, null);
    assert.equal(state.loading, false);
  });

  it('settles a LAS spatial preflight error locally without capturing an ifc_model_load exception', async () => {
    const capture = mock.method(posthog, 'captureException', () => undefined);
    const consoleError = mock.method(console, 'error', () => undefined);
    try {
      await act(async () => {
        await hookApi!.loadFile(
          failingLasPreflightFile('broken-scan.las', new Error('LAS: header truncated')),
          { kind: 'primary', modelId: 'las-broken' },
        );
      });
    } finally {
      consoleError.mock.restore();
    }

    assert.equal(capture.mock.callCount(), 0, 'LAS preflight error must not hit outer posthog.captureException');
    const state = useViewerStore.getState();
    assert.match(state.error ?? '', /file is invalid/i);
    assert.equal(state.loading, false);
  });

  it('preserves file-recovery guidance when LAS spatial preflight throws NotReadableError', async () => {
    const capture = mock.method(posthog, 'captureException', () => undefined);
    const consoleError = mock.method(console, 'error', () => undefined);
    try {
      await act(async () => {
        await hookApi!.loadFile(
          failingLasPreflightFile('evicted-scan.las', new DOMException('The requested file could not be read', 'NotReadableError')),
          { kind: 'primary', modelId: 'las-unreadable' },
        );
      });
    } finally {
      consoleError.mock.restore();
    }

    assert.equal(capture.mock.callCount(), 0, 'unreadable LAS preflight must not hit outer posthog.captureException');
    const state = useViewerStore.getState();
    assert.match(state.error ?? '', /could(?:n't| not) read "evicted-scan\.las"/i);
    assert.equal(state.loading, false);
  });
});
