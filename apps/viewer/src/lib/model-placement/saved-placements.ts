/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { MAX_MANIFEST_LENGTH, parsePlacementManifest, type PlacementManifest } from './manifest.js';

export interface SavedPlacements {
  frame: string;
  text: string;
}

/** The exact record the user was warned about, including positions of closed models. */
export class UnreadablePlacements extends Error {
  constructor(
    readonly saved: SavedPlacements,
    readonly reason: 'newer' | 'damaged' | 'partial',
    readonly count?: number,
    readonly remaining?: string,
  ) {
    super('Unreadable saved model positions');
  }
}

function unreadable(saved: SavedPlacements): UnreadablePlacements {
  if (saved.text.length <= MAX_MANIFEST_LENGTH) {
    try {
      const value: unknown = JSON.parse(saved.text);
      if (value && typeof value === 'object') {
        const newer = 'version' in value && typeof value.version === 'number' && value.version > 1;
        const count = 'models' in value && Array.isArray(value.models) ? value.models.length : undefined;
        return new UnreadablePlacements(saved, newer ? 'newer' : 'damaged', count);
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return new UnreadablePlacements(saved, 'damaged');
}

/** Restore valid neighbours, but block writes until the user discards the unreadable part. */
export function readSavedPlacements(saved: SavedPlacements, notify?: (problem: UnreadablePlacements) => void): PlacementManifest {
  let invalid = 0;
  let manifest: PlacementManifest;
  try {
    manifest = parsePlacementManifest(saved.text, true, () => { invalid++; });
    if (manifest.frameKey !== saved.frame) throw new Error('Saved coordinate frame mismatch');
  } catch {
    throw unreadable(saved);
  }
  if (invalid) {
    const problem = new UnreadablePlacements(saved, 'partial', invalid, JSON.stringify(manifest));
    if (!notify) throw problem;
    notify(problem);
  }
  return manifest;
}
