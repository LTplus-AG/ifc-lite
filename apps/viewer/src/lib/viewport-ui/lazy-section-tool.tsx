/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Section tool's bar and scene layer, loaded when the tool is first opened (#7616).
 *
 * The Section UI (the bar, its menus, saved views, zoom, the in-scene marks) is only needed once
 * the tool is open, so it does not belong in the entry chunk that every session pays for.
 *
 * These are not `React.lazy`: a lazy component suspends on its FIRST render even when its module
 * is already loaded. Here the settled chunk is kept and rendered directly, so reopening the tool
 * mounts in the same render with no Suspense fallback frame; before that the render suspends on
 * the load (React's thenable protocol, the same one `lazy` uses).
 */

import { lazyToolComponent } from './lazy-tool-component';

const bar = lazyToolComponent(() => import('@/components/viewer/tools/SectionToolbar').then((m) => m.SectionToolbar), 'SectionToolbar');
const scene = lazyToolComponent(() => import('@/components/viewer/tools/SectionPanel').then((m) => m.SectionOverlay), 'SectionPanel');

export const SectionBar = bar.Component;
export const SectionScene = scene.Component;

/** Resolves once the Section tool's chunks are loaded; a failure rejects, and the next call tries again. */
export function loadSectionTool(): Promise<void> {
  return Promise.all([bar.ready(), scene.ready()]).then(() => undefined);
}
