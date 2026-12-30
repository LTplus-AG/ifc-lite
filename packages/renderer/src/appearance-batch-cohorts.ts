/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MeshData } from '@ifc-lite/geometry';
import type { AppearanceOwner } from './appearance-preview.js';
import type { AppearanceBucket } from './scene-appearance-buckets.js';
import { BATCH_CONSTANTS } from './constants.js';

interface Cohort {
  id: number;
  live: Set<AppearanceBucket>;
  slots: Set<string>;
  active: Set<string>;
  vertexLimit: number;
  indexLimit: number;
}
const ownerKey = (owner: AppearanceOwner) =>
  `${owner.modelIndex}:${owner.expressId}:`;
const meshOwner = (part: MeshData) => ({
  expressId: part.expressId,
  modelIndex: part.modelIndex ?? 0,
});
const vertexBytes = (part: MeshData) =>
  (part.positions.length / 3) * BATCH_CONSTANTS.BYTES_PER_VERTEX;

interface PartScan {
  next: number;
  first: Map<MeshData, number>;
}

// Each registration sees stable source lists. Keep the first lookup cheap
// for owners represented by just one part in the bucket. On a second lookup
// remember the first position of each reference up to the furthest match.
function sourceIndex(
  source: readonly MeshData[],
  part: MeshData,
  scans: Map<readonly MeshData[], PartScan | null>,
): number {
  if (source.length <= 1) return source.indexOf(part);
  let scan = scans.get(source);
  if (scan === undefined) {
    scans.set(source, null);
    return source.indexOf(part);
  }
  if (scan === null) {
    scan = { next: 0, first: new Map() };
    scans.set(source, scan);
  }
  const known = scan.first.get(part);
  if (known !== undefined) return known;
  while (scan.next < source.length) {
    const index = scan.next++;
    const candidate = source[index];
    if (!scan.first.has(candidate)) scan.first.set(candidate, index);
    if (candidate === part) return index;
  }
  return -1;
}

/** Metadata only: original GPU resources and source arrays are never retained.
 * Only buckets descended from the same original batch can be rejoined. */
export class AppearanceBatchCohorts {
  private sequence = 0;
  private slots = new Map<string, Cohort>();
  private buckets = new WeakMap<AppearanceBucket, Cohort>();
  private cohorts = new Set<Cohort>();
  constructor(
    private readonly parts: (id: number) => readonly MeshData[] | undefined,
  ) {}

  register(bucket: AppearanceBucket): void {
    if (this.buckets.has(bucket)) return;
    const scans = new Map<readonly MeshData[], PartScan | null>();
    const slots = bucket.meshData.map((part) => {
      const source = this.parts(part.expressId);
      const index = source ? sourceIndex(source, part, scans) : -1;
      if (index < 0)
        throw new Error('Appearance batch lost its source part identity');
      return ownerKey(meshOwner(part)) + index;
    });
    const cohort: Cohort = {
      id: ++this.sequence,
      live: new Set([bucket]),
      slots: new Set(slots),
      active: new Set(),
      vertexLimit: bucket.meshData.reduce((n, p) => n + vertexBytes(p), 0),
      indexLimit: bucket.meshData.reduce((n, p) => n + p.indices.byteLength, 0),
    };
    for (const slot of slots) this.slots.set(slot, cohort);
    this.buckets.set(bucket, cohort);
    this.cohorts.add(cohort);
  }
  inherit(from: AppearanceBucket, to: AppearanceBucket): void {
    const cohort = this.buckets.get(from);
    if (cohort) this.buckets.set(to, cohort);
  }
  group(part: MeshData, index: number): Cohort | undefined {
    return this.slots.get(ownerKey(meshOwner(part)) + index);
  }
  assign(bucket: AppearanceBucket, cohort: Cohort | undefined): void {
    if (cohort) this.buckets.set(bucket, cohort);
  }
  attach(bucket: AppearanceBucket): void {
    this.buckets.get(bucket)?.live.add(bucket);
  }
  detach(bucket: AppearanceBucket): void {
    this.buckets.get(bucket)?.live.delete(bucket);
  }
  begin(owner: AppearanceOwner): void {
    const prefix = ownerKey(owner);
    for (const [slot, cohort] of this.slots)
      if (slot.startsWith(prefix)) cohort.active.add(prefix);
  }
  finish(
    owner: AppearanceOwner,
    rebuild: (old: AppearanceBucket[], parts: MeshData[]) => AppearanceBucket,
  ): void {
    const prefix = ownerKey(owner);
    const affected = new Set<Cohort>();
    for (const [slot, cohort] of this.slots)
      if (slot.startsWith(prefix)) {
        cohort.active.delete(prefix);
        affected.add(cohort);
      }
    for (const cohort of affected) {
      if (cohort.active.size || cohort.live.size < 2) continue;
      // Restore within original allocation bounds; changed colors remain distinct.
      const colors = new Map<string, AppearanceBucket[]>();
      for (const bucket of cohort.live) {
        const key = bucket.meshData[0].color.join(',');
        const group = colors.get(key) ?? [];
        group.push(bucket);
        colors.set(key, group);
      }
      for (const group of colors.values()) {
        const parts = group.flatMap((bucket) => bucket.meshData);
        if (
          group.length < 2 ||
          parts.reduce((n, p) => n + vertexBytes(p), 0) > cohort.vertexLimit ||
          parts.reduce((n, p) => n + p.indices.byteLength, 0) >
            cohort.indexLimit
        )
          continue;
        const replacement = rebuild(group, parts);
        for (const old of group) cohort.live.delete(old);
        this.buckets.set(replacement, cohort);
        cohort.live.add(replacement);
      }
    }
  }
  forget(expressId?: number): void {
    if (expressId === undefined) {
      this.slots.clear();
      this.cohorts.clear();
      this.buckets = new WeakMap();
      return;
    }
    for (const [slot, cohort] of this.slots) {
      if (Number(slot.split(':')[1]) !== expressId) continue;
      this.slots.delete(slot);
      cohort.slots.delete(slot);
      cohort.active.delete(slot.slice(0, slot.lastIndexOf(':') + 1));
    }
    for (const cohort of this.cohorts) {
      for (const bucket of cohort.live) {
        if (bucket.meshData.some((part) => part.expressId === expressId)) {
          this.buckets.delete(bucket);
          cohort.live.delete(bucket);
        }
      }
      if (!cohort.slots.size) this.cohorts.delete(cohort);
    }
  }
}
