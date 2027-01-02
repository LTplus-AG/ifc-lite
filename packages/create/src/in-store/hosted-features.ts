/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { HOST_FEATURE_RELATIONS } from '@ifc-lite/export/step-records';
import { getInheritanceChainAcrossSchemas } from '@ifc-lite/parser';
import type { AnchorEntityReader } from './resolve-anchor.js';
import { refId } from './host-geometry-frame.js';

export type FeatureReader = Pick<AnchorEntityReader, 'declares' | 'ids' | 'entity'>;

/** One relationship between a host and its features. `remaining` is shared by all relationships of its kind. */
interface Tie { readonly id: number; readonly host: number | null; readonly features: ReadonlySet<number>; readonly remaining: Map<number, number> }

/** The records `value` refers to: one reference or a list of them. */
export function refs(value: unknown): number[] {
  return (Array.isArray(value) ? value : [value]).map(refId).filter((id): id is number => id !== null);
}

/** Which relationship between features and their host `entity` is, when it is one and the file's schema declares it. */
export const featureTie = (reader: FeatureReader, entity: { readonly type: string }) =>
  HOST_FEATURE_RELATIONS.find(({ type }) => type === entity.type.toUpperCase() && reader.declares(type));

/** The features (openings, projections, surface features) that lose their host with `removedId`, innermost first, and the
 * relationships that tie them to it. `removedId` is the host, or one of these relationships itself (#14854). A feature
 * another host still has through the same kind of relationship stays, as in the Rust delete (`plan/delete/unhost.rs`). So
 * does the feature of a relationship the file's schema does not declare (`IfcRelAdheresToElement` before IFC4X3), where
 * nothing says that it needs a host, and whatever a malformed relationship names that is no feature, such as a wall.
 * Each relationship is looked at once per feature it names, however many features the host has. */
export function hostedFeatures(reader: FeatureReader, removedId: number): { features: number[]; relationships: number[] } {
  return hostedFeaturesForMany(reader, [removedId]);
}

/** Batch form of {@link hostedFeatures}: scans each declared feature relationship once for the whole removed set. */
export function hostedFeaturesForMany(
  reader: FeatureReader,
  removedIds: readonly number[],
): { features: number[]; relationships: number[] } {
  const removedSet = new Set(removedIds);
  if (removedSet.size === 0) return { features: [], relationships: [] };
  const ties: Tie[] = HOST_FEATURE_RELATIONS.filter(({ type }) => reader.declares(type)).flatMap(({ type, hostAttr, featureAttr }) => {
    // For each feature, the relationships of this kind that still give it a host.
    const remaining = new Map<number, number>();
    return [...reader.ids(type)].flatMap(id => {
      const entity = reader.entity(id);
      if (!entity) return [];
      const slot = (name: string) => entity.attributes[entity.names.indexOf(name)];
      const features = new Set(refs(slot(featureAttr)));
      if (!removedSet.has(id)) for (const feature of features) remaining.set(feature, (remaining.get(feature) ?? 0) + 1);
      return [{ id, host: refId(slot(hostAttr)), features, remaining }];
    });
  });
  const byHost = new Map<number, Tie[]>();
  for (const tie of ties) {
    // A removed relationship is taken up in place of a host, by its own id.
    const key = removedSet.has(tie.id) ? tie.id : tie.host;
    if (key === null) continue;
    const hosted = byHost.get(key);
    if (hosted) hosted.push(tie);
    else byHost.set(key, [tie]);
  }

  const isFeature = (id: number) => getInheritanceChainAcrossSchemas(reader.entity(id)?.type ?? '').includes('IfcFeatureElement');
  const relationships: number[] = [];
  const gone = new Set<number>();
  const remove = (host: number) => {
    if (gone.has(host)) return;
    gone.add(host);
    for (const { id, features, remaining } of byHost.get(host) ?? []) {
      if (!removedSet.has(id)) for (const feature of features) remaining.set(feature, remaining.get(feature)! - 1);
    }
  };
  for (const id of removedSet) remove(id);
  // A Set visits what is added to it on the way, so a feature that hosts another one takes that along.
  for (const host of gone) for (const { id, features, remaining } of byHost.get(host) ?? []) {
    if (!removedSet.has(id)) relationships.push(id);
    for (const feature of features) if (!remaining.get(feature) && isFeature(feature)) remove(feature);
  }
  for (const id of removedSet) gone.delete(id);
  return { features: [...gone].reverse(), relationships };
}
