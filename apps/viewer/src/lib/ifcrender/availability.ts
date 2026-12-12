/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isFeatureEnabled } from '@/lib/features';

export const IFC_RENDER_FEATURES = ['ai.ifcrender', 'ai.assistant', 'privacy.third-party', 'export.files'] as const;

export function isIfcRenderEnabled(): boolean {
  return import.meta.env?.VITE_IFCRENDER_ENABLED !== 'false' && IFC_RENDER_FEATURES.every(isFeatureEnabled);
}

/** Explicit deployment opt-in. Never infer permission to spend from a stored preference. */
export function isIfcRenderApiEnabled(): boolean {
  return isIfcRenderEnabled() && import.meta.env?.VITE_IFCRENDER_API_ENABLED === 'true';
}
