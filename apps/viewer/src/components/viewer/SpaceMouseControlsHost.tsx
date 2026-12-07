/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light host for SpaceMouse controls (`useSpaceMouseControls`).
 *
 * Keeps the WebHID descriptor parser, report decoder, and 6DoF mapping off the
 * initial viewport entry chunk unless a granted HID device is already present,
 * a HID device connects, the user enables the 3Dconnexion driver, or the user
 * opens `SpaceMousePanel`.
 */

import { Suspense, useLayoutEffect, useState } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useLatch } from '@/lib/use-latch';
import { useViewerStore } from '@/store';
import type { UseSpaceMouseControlsParams } from './useSpaceMouseControls.js';
import { isSpaceMouseHostRequested, subscribeSpaceMouseHostRequest } from './spaceMouseWake.js';

const SpaceMouseControlsActive = lazyChunk(() =>
  import('./SpaceMouseControlsActive').then((m) => ({ default: m.SpaceMouseControlsActive })),
);

function isWebHidPresent(): boolean {
  return typeof navigator !== 'undefined' && navigator.hid !== undefined;
}

export function SpaceMouseControlsHost(props: UseSpaceMouseControlsParams) {
  const useDriver = useViewerStore((s) => s.spaceMouseUseDriver);
  const [requested, setRequested] = useState(isSpaceMouseHostRequested);
  const { rendererRef, isInitialized } = props;

  useLayoutEffect(() => {
    if (requested) return;
    const activate = () => setRequested(true);
    const unsubWake = subscribeSpaceMouseHostRequest(activate);
    if (isSpaceMouseHostRequested()) activate();

    if (!rendererRef.current || !isInitialized) {
      return () => { unsubWake(); };
    }

    const supported = isWebHidPresent();
    useViewerStore.getState().setSpaceMouseSupported(supported);
    if (!supported) {
      return () => { unsubWake(); };
    }

    let cancelled = false;
    navigator.hid?.getDevices().then(
      (devices) => {
        if (!cancelled && devices.length > 0) activate();
      },
      (error: unknown) => {
        console.warn('[spacemouse] Unable to enumerate granted WebHID devices:', error);
      },
    );
    const onHidConnect = () => activate();
    navigator.hid?.addEventListener('connect', onHidConnect);
    return () => {
      cancelled = true;
      unsubWake();
      navigator.hid?.removeEventListener('connect', onHidConnect);
    };
  }, [rendererRef, isInitialized, requested]);

  const active = useLatch(requested || useDriver);
  return active ? <Suspense fallback={null}><SpaceMouseControlsActive {...props} /></Suspense> : null;
}
