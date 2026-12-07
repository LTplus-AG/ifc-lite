/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { useCentrelineRendererOverlay } from '@/hooks/useCentrelineRendererOverlay';

export interface CentrelineOverlayActiveProps {
  rendererRef: RefObject<Renderer | null>;
  isInitialized: boolean;
  recoveryEpoch: number;
}

export function CentrelineOverlayActive({
  rendererRef,
  isInitialized,
  recoveryEpoch,
}: CentrelineOverlayActiveProps): null {
  useCentrelineRendererOverlay(rendererRef, isInitialized, recoveryEpoch);
  return null;
}
