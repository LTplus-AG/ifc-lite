/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer/core';
import { useCentrelineRendererOverlay } from '@/hooks/useCentrelineRendererOverlay';

export function CentrelineOverlayActive({ rendererRef, isInitialized, recoveryEpoch }: {
  rendererRef: RefObject<Renderer | null>; isInitialized: boolean; recoveryEpoch: number;
}): null {
  useCentrelineRendererOverlay(rendererRef, isInitialized, recoveryEpoch);
  return null;
}
