/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Finds level modules without naming them, so a missing or broken one never breaks another. */
import { again, isLeft } from './again.js';
import type { Level, LevelContext, LoadLevel } from './contract.js';
import { STOPS } from './journey.js';

const modules = import.meta.glob<{ load?: LoadLevel }>('./levels/*/index.ts');

/**
 * For the harnesses only: what to show for a level that is missing or broken, and whether to show it everywhere. The
 * page sets nothing, so there a level that fails is an error, and the engine shows the still of that stop.
 */
export const registry: { greybox: boolean; standIn: ((index: number, context: LevelContext) => Promise<Level>) | null } = {
  greybox: false,
  standIn: null,
};

export interface LoadedLevel {
  level: Level;
  /** Set when a greybox stands in: why the real level is not here. */
  standIn?: string;
}

export async function loadLevel(index: number, context: LevelContext): Promise<LoadedLevel> {
  const { id } = STOPS[index];
  const { standIn } = registry;
  if (registry.greybox && standIn) return { level: await standIn(index, context), standIn: 'asked for' };
  const module = modules[`./levels/${id}/index.ts`];
  try {
    if (!module) throw new Error(`there is no levels/${id}/index.ts`);
    // Files have had their three tries by then. This is for the code itself.
    const level = await again(async () => {
      const { load } = await module();
      if (!load) throw new Error(`levels/${id}/index.ts does not export load`);
      return load(context);
    }, {
      signal: context.signal,
      onFailure: (error) => {
        // The page is closed: there is nobody to try again for.
        if (isLeft(error)) throw error;
        console.warn(`[world] level ${id} failed, trying again`, error);
      },
    });
    return { level };
  } catch (error) {
    if (context.signal.aborted || isLeft(error) || !standIn) throw error;
    console.error(`[world] level ${id} failed, showing a greybox`, error);
    return { level: await standIn(index, context), standIn: String(error) };
  }
}
