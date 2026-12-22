/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import init, { solarInput } from '@ifc-lite/wasm/solar';
import type { ModulePlacement, PanelSpec, Surface } from './types';

let pending: ReturnType<typeof init> | undefined;
export function ready() {
  return pending ??= init().catch(error => { pending = undefined; throw error; });
}
export function compute<T>(operation: 'weather'|'layout'|'terrain'|'buildings'|'surroundings', input: unknown): T {
  return JSON.parse(solarInput(operation, JSON.stringify(input)));
}
export function optimise(faces: Surface[], spec: PanelSpec, excluded: string[] = [], pinned: ModulePlacement[] = []) {
  return compute<ModulePlacement[]>('layout', { faces, spec, excluded, pinned });
}
export function evaluateLayout(faces: Surface[], spec: PanelSpec, fixed: ModulePlacement[]) {
  return compute<ModulePlacement[]>('layout', { faces, spec, fixed });
}
