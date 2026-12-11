// SPDX-License-Identifier: MPL-2.0
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';
import { getModelingCommand, registerModelingCommand } from './registry';

export const BUILTIN_COMMAND_IDS: ReadonlySet<string> = new Set([
  'beam.place', 'column.place', 'curtainwall.place', 'door.place', 'element.align',
  'element.array', 'element.move', 'element.paste', 'element.pushPull', 'element.rotate',
  'element.split', 'element.trimExtend', 'grid.place', 'hosted.slide', 'opening.place',
  'plan.move', 'railing.place', 'room.place', 'slab.place', 'space.envelope',
  'split.multi', 'stair.place', 'wall.moveEndpoint', 'wall.place', 'window.place',
]);

let builtinLoaded = false;
let builtinPending: Promise<void> | null = null;

/** The built-in commands and authoring runtime load on first use. A failed load is retried. */
export function loadBuiltinCommands(): Promise<void> {
  builtinPending ??= Promise.all([import('./builtin'), ensureMutationAuthoringRuntime()]).then(
    () => { builtinLoaded = true; },
    (error: unknown) => { builtinPending = null; throw error; },
  );
  return builtinPending;
}

/** Keep Mirror/Offset's SDK and HUD graph, and known built-in commands, out of startup. */
export function isLazyEditCommand(id: string): boolean {
  return id === 'element.mirror' || id === 'element.offset' || (!builtinLoaded && BUILTIN_COMMAND_IDS.has(id));
}
export async function loadEditCommand(id: string): Promise<void> {
  if (getModelingCommand(id)) { await ensureMutationAuthoringRuntime(); return; }
  if (id === 'element.mirror') {
    const [{ ELEMENT_MIRROR }] = await Promise.all([import('./commands/element-mirror'), ensureMutationAuthoringRuntime()]);
    if (!getModelingCommand(id)) registerModelingCommand(ELEMENT_MIRROR);
  } else if (id === 'element.offset') {
    const [{ ELEMENT_OFFSET }] = await Promise.all([import('./commands/element-offset'), ensureMutationAuthoringRuntime()]);
    if (!getModelingCommand(id)) registerModelingCommand(ELEMENT_OFFSET);
  } else if (BUILTIN_COMMAND_IDS.has(id)) {
    await loadBuiltinCommands();
  }
}
