/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Runtime lookup table for registered surface commands. Boot UI (`HomeTab`,
 * `RibbonToolbar` header) registers only the commands it mounts via
 * `surface-commands-boot.ts`, while `surface-command-registry.ts` registers
 * the full catalog when CommandPalette, ContextMenu, MobileShell, or another
 * Ribbon tab loads.
 */

import type { CommandSurface, SurfaceCommandDefinition } from './surface-command-types';
import type { SurfaceCommandId } from './surface-command-registry';

const registry = new Map<string, SurfaceCommandDefinition>();

export function registerSurfaceCommands(commands: readonly SurfaceCommandDefinition[]): void {
  for (const command of commands) {
    registry.set(command.id, command);
  }
}

export function tryLookupSurfaceCommand(id: SurfaceCommandId): SurfaceCommandDefinition | undefined {
  return registry.get(id);
}

export function lookupSurfaceCommand<const Id extends SurfaceCommandId>(
  id: Id,
  surface: CommandSurface,
): SurfaceCommandDefinition & { readonly id: Id };
export function lookupSurfaceCommand(id: SurfaceCommandId, surface: CommandSurface): SurfaceCommandDefinition {
  const definition = registry.get(id);
  if (!definition) throw new Error(`Unknown surface command: ${id}`);
  if (!definition.surfaces.some((registered) => registered === surface)) {
    throw new Error(`${id} is not registered for ${surface}`);
  }
  return definition;
}
