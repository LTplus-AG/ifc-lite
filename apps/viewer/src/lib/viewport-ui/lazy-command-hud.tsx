/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The running modeling command's bar and scene layer, loaded with the built-in
 * commands when a command first starts. Same settled-chunk pattern as the
 * Section tool (`lazy-section-tool.tsx`): once loaded, a later command mounts
 * in the same render without a Suspense fallback frame.
 */

import { lazyToolComponent } from './lazy-tool-component';
import { loadBuiltinCommands } from '@/lib/commands/modeling/lazy-edit-commands';

const hud = () => Promise.all([import('@/components/viewer/tools/command/CommandHud'), loadBuiltinCommands()]).then(([m]) => m);
const bar = lazyToolComponent(() => hud().then((m) => m.CommandBar), 'CommandHud');
const scene = lazyToolComponent(() => hud().then((m) => m.CommandScene), 'CommandHud');

export const CommandBar = bar.Component;
export const CommandScene = scene.Component;

export function loadCommandHud(): Promise<void> {
  return Promise.all([bar.ready(), scene.ready()]).then(() => undefined);
}
