/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutableRefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer/core';
import { useAppearanceReferences } from './useAppearanceReferences.js';

export function ViewportAppearanceActive({
  rendererRef,
  isInitialized,
}: {
  rendererRef: MutableRefObject<Renderer | null>;
  isInitialized: boolean;
}): null {
  useAppearanceReferences(rendererRef, isInitialized);
  return null;
}
