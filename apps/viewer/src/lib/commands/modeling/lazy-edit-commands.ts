// SPDX-License-Identifier: MPL-2.0
import { getModelingCommand, registerModelingCommand } from './registry';

let builtinLoaded = false;
let builtinPending: Promise<void> | null = null;

/** The built-in commands and their authoring graph load on first use. A failed load is retried. */
export function loadBuiltinCommands(): Promise<void> {
  builtinPending ??= import('./builtin').then(
    () => { builtinLoaded = true; },
    (error: unknown) => { builtinPending = null; throw error; },
  );
  return builtinPending;
}

/** Keep Mirror/Offset's SDK and HUD graph, and the built-in commands, out of startup. Retry failed loads. */
export function isLazyEditCommand(id: string): boolean {
  return id === 'element.mirror' || id === 'element.offset' || !builtinLoaded;
}
export async function loadEditCommand(id: string): Promise<void> {
  if (getModelingCommand(id)) return;
  if (id === 'element.mirror') {
    const { ELEMENT_MIRROR } = await import('./commands/element-mirror');
    if (!getModelingCommand(id)) registerModelingCommand(ELEMENT_MIRROR);
  } else if (id === 'element.offset') {
    const { ELEMENT_OFFSET } = await import('./commands/element-offset');
    if (!getModelingCommand(id)) registerModelingCommand(ELEMENT_OFFSET);
  } else {
    await loadBuiltinCommands();
  }
}
