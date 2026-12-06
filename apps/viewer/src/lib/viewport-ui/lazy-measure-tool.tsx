/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Measure tool's scene/bar overlay, loaded on first activation.
 * Uses `lazyToolComponent` (same pattern as `lazy-section-tool.tsx`) so
 * repeated opens after first load mount synchronously with no fallback flash.
 */

import { lazyToolComponent } from './lazy-tool-component';

const scene = lazyToolComponent(() =>
  import('@/components/viewer/tools/MeasurePanel').then((m) => m.MeasureOverlay),
);

export const MeasureScene = scene.Component;

export function loadMeasureTool(): Promise<void> {
  return scene.ready().then(() => undefined);
}
