/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RefObject } from 'react';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { useDxfUnderlays3DLines } from '@/hooks/useDxfUnderlay';
import { useDxfRendererOverlay } from './dxf-lines-3d-upload';

export interface DxfUnderlay3DActiveProps {
  rendererRef: RefObject<Renderer | null>;
  coordinateInfo: CoordinateInfo | undefined;
  isInitialized: boolean;
  recoveryEpoch: number;
}

export function DxfUnderlay3DActive({
  rendererRef,
  coordinateInfo,
  isInitialized,
  recoveryEpoch,
}: DxfUnderlay3DActiveProps): null {
  const dxfLines3D = useDxfUnderlays3DLines(coordinateInfo);
  useDxfRendererOverlay(rendererRef, dxfLines3D, isInitialized, recoveryEpoch);
  return null;
}
