/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { MAX_MANIFEST_LENGTH, MAX_PLACEMENTS, placementDocument, readPlacementEntry, type PlacementManifest, type PlacementManifestEntry } from './manifest.js';
import { retainPlacementRows } from './placement-row-text.js';
import { assertRenderableTranslation } from './translation.js';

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
    readonly remaining?: () => string,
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
        const count = 'models' in value && Array.isArray(value.models) && value.models.length > 0 ? value.models.length : undefined;
        return new UnreadablePlacements(saved, newer ? 'newer' : 'damaged', count);
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return new UnreadablePlacements(saved, 'damaged');
}

/** Enforce the read limit on the final serialized text, including merges. */
export function placementText(value: unknown): string {
  const text = JSON.stringify(value);
  if (text.length > MAX_MANIFEST_LENGTH) throw new Error('Placement manifest exceeds 2 MB.');
  return text;
}

/** Read open and closed models alike. A missing or ambiguous hash cannot safely bind a position. */
export function readSavedPlacements(
  saved: SavedPlacements,
  checkPivot?: (entry: PlacementManifestEntry) => void,
  notify?: (problem: UnreadablePlacements) => void,
): PlacementManifest {
  let document: ReturnType<typeof placementDocument>;
  try { document = placementDocument(saved.text); }
  catch { throw unreadable(saved); }
  if (document.frameKey !== saved.frame) throw unreadable(saved);
  const counts = new Map<string, number>();
  const readable: { hash: string; entry: PlacementManifestEntry; index: number }[] = [];
  for (const [index, raw] of document.models.entries()) {
    try {
      const entry = readPlacementEntry(raw);
      // Normal saves also need to keep the compact form of a position saved without a rotation.
      if (raw && typeof raw === 'object' && !('rotation' in raw)) delete entry.rotation;
      const hash = entry.sourceContentHash;
      if (!hash) continue;
      if (entry.rotation?.angle) {
        if (entry.pivotOffset) assertRenderableTranslation(entry.pivotOffset);
        checkPivot?.(entry);
      }
      counts.set(hash, (counts.get(hash) ?? 0) + 1);
      readable.push({ hash, entry, index });
    } catch {
      // Report every omitted row below, including ones that cannot be rendered in the current model.
      continue;
    }
  }
  const good = readable.filter(({ hash }) => counts.get(hash) === 1);
  const invalid = document.models.length - good.length;
  if (invalid) {
    // Neither restoration nor the recovery notice depends on encoding a replacement.
    const keep = new Set(good.map(item => item.index));
    const remaining = keep.size ? () => retainPlacementRows(saved.text, keep) : undefined;
    const problem = new UnreadablePlacements(saved, 'partial', invalid, remaining);
    if (!notify) throw problem;
    notify(problem);
  }
  return { ...document, models: good.map(item => item.entry) };
}

/** Replace by source, keeping every other position, including closed models. */
export function mergedPlacementText(
  pending: PlacementManifest, written: PlacementManifestEntry[], old: PlacementManifestEntry[],
): string {
  const incoming = new Set(written.map(entry => entry.sourceContentHash));
  const kept = old.filter(entry => !incoming.has(entry.sourceContentHash));
  if (written.length + kept.length > MAX_PLACEMENTS) throw new Error(`Cannot save more than ${MAX_PLACEMENTS} model positions.`);
  const manifest = { ...pending, models: [...written, ...kept] };
  // A model refreshed from a changed file keeps its id, and so does the record of the file before. Earlier viewers refuse that.
  const ids = new Set<string>();
  for (const entry of manifest.models) {
    if (ids.has(entry.instanceId)) entry.instanceId = `source:${entry.sourceContentHash}`;
    ids.add(entry.instanceId);
  }
  return placementText(manifest);
}
