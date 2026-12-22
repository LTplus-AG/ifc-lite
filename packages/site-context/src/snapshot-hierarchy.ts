/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextSnapshot } from './snapshot-types.js';
import { SiteContextFormatError } from './glb-validation.js';

/** Source hierarchy is a bounded DAG, not an untrusted recursive tree walk. */
export function validateSnapshotHierarchy(snapshot: ContextSnapshot): void {
  const features = snapshot.layers.flatMap(layer => layer.features);
  if (!features.some(feature => feature.parentSourceObjectIds !== undefined)) return;
  if (!snapshot.requiredCapabilities.includes('source-hierarchy')) throw new SiteContextFormatError('source hierarchy requires the source-hierarchy capability');
  const key = (source: string, object: string): string => JSON.stringify([source, object]);
  const indices = new Map<string, number>();
  features.forEach((feature, index) => {
    const id = key(feature.sourceId, feature.sourceObjectId);
    if (indices.has(id)) throw new SiteContextFormatError('source hierarchy has ambiguous object identities');
    indices.set(id, index);
  });
  const children = features.map(() => [] as number[]);
  const pending = new Uint32Array(features.length);
  let links = 0;
  let characters = 0;
  features.forEach((feature, index) => {
    const parents = feature.parentSourceObjectIds ?? [];
    if (!Array.isArray(parents) || parents.length > 1000) throw new SiteContextFormatError('invalid or excessive source parents');
    const seen = new Set<string>();
    for (const parent of parents) {
      if (typeof parent !== 'string' || !parent || parent.length > 2048 || seen.has(parent)) throw new SiteContextFormatError('invalid or duplicate source parent');
      characters += parent.length;
      if (characters > 2_000_000) throw new SiteContextFormatError('source hierarchy exceeds the metadata budget');
      seen.add(parent);
      if (++links > 200_000) throw new SiteContextFormatError('source hierarchy exceeds the reference budget');
      const at = indices.get(key(feature.sourceId, parent));
      if (at === undefined) throw new SiteContextFormatError('source hierarchy references an undeclared object');
      children[at].push(index); pending[index]++;
    }
  });
  const ready: number[] = [];
  pending.forEach((count, index) => { if (!count) ready.push(index); });
  for (let cursor = 0; cursor < ready.length; cursor++) for (const child of children[ready[cursor]]) {
    if (--pending[child] === 0) ready.push(child);
  }
  if (ready.length !== features.length) throw new SiteContextFormatError('source hierarchy contains a cycle');
}
