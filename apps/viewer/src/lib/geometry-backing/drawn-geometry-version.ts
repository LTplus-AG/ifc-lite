/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { Renderer } from '@ifc-lite/renderer/core';

// A turn changes resident vertices synchronously. Each viewport catches up separately (#15335).
const drawn = new WeakMap<object, number>();

export function noteDrawnGeometry(renderer: Renderer, version: number): void {
  drawn.set(renderer, version);
}

export function geometryAwaitingDraw(renderer: object, version: number): boolean {
  return (drawn.get(renderer) ?? 0) !== version;
}
