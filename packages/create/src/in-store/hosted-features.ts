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

/** Pre-scanned declared host-feature ties, reusable for both planning and batch removal. */
export interface FeatureHostGraph {
  /** Live feature id -> live hosts holding it via declared feature relations. */
  readonly hostsOfFeature: ReadonlyMap<number, readonly number[]>;
  /** Live host id -> live features it hosts via declared feature relations. */
  readonly featuresOfHost: ReadonlyMap<number, readonly number[]>;
  /** Features losing all hosts under `removedIds` (innermost first) and their tying relationships. */
  resolveHosted(removedIds: readonly number[]): { features: number[]; relationships: number[] };
}

interface ScannedTie {
  readonly kind: number;
  readonly id: number;
  readonly host: number | null;
  readonly features: ReadonlySet<number>;
}

/** Scan each declared `HOST_FEATURE_RELATIONS` type once and build reusable host/feature lookup tables. */
export function readFeatureHostGraph(reader: FeatureReader): FeatureHostGraph {
  const isFeatureCache = new Map<number, boolean>();
  const isFeature = (id: number): boolean => {
    let hit = isFeatureCache.get(id);
    if (hit === undefined) {
      hit = getInheritanceChainAcrossSchemas(reader.entity(id)?.type ?? '').includes('IfcFeatureElement');
      isFeatureCache.set(id, hit);
    }
    return hit;
  };

  const scanned: ScannedTie[] = [];
  const hostsOfFeature = new Map<number, number[]>();
  const featuresOfHost = new Map<number, number[]>();
  const declared = HOST_FEATURE_RELATIONS.filter(({ type }) => reader.declares(type));

  declared.forEach(({ type, hostAttr, featureAttr }, kind) => {
    for (const id of reader.ids(type)) {
      const entity = reader.entity(id);
      if (!entity) continue;
      const slot = (name: string) => entity.attributes[entity.names.indexOf(name)];
      const host = refId(slot(hostAttr));
      const features = new Set(refs(slot(featureAttr)));
      scanned.push({ kind, id, host, features });
      if (host !== null && reader.entity(host)) {
        for (const feature of features) {
          if (!isFeature(feature)) continue;
          let hosts = hostsOfFeature.get(feature);
          if (!hosts) { hosts = []; hostsOfFeature.set(feature, hosts); }
          if (!hosts.includes(host)) hosts.push(host);
          let hosted = featuresOfHost.get(host);
          if (!hosted) { hosted = []; featuresOfHost.set(host, hosted); }
          if (!hosted.includes(feature)) hosted.push(feature);
        }
      }
    }
  });

  const resolveHosted = (removedIds: readonly number[]): { features: number[]; relationships: number[] } => {
    const removedSet = new Set(removedIds);
    if (removedSet.size === 0 || scanned.length === 0) return { features: [], relationships: [] };
    const remainingByKind = declared.map(() => new Map<number, number>());
    const ties: Tie[] = scanned.map(({ kind, id, host, features }) => {
      const remaining = remainingByKind[kind];
      if (!removedSet.has(id)) {
        for (const feature of features) remaining.set(feature, (remaining.get(feature) ?? 0) + 1);
      }
      return { id, host, features, remaining };
    });
    const byHost = new Map<number, Tie[]>();
    for (const tie of ties) {
      const key = removedSet.has(tie.id) ? tie.id : tie.host;
      if (key === null) continue;
      const hosted = byHost.get(key);
      if (hosted) hosted.push(tie);
      else byHost.set(key, [tie]);
    }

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
    for (const host of gone) for (const { id, features, remaining } of byHost.get(host) ?? []) {
      if (!removedSet.has(id)) relationships.push(id);
      for (const feature of features) if (!remaining.get(feature) && isFeature(feature)) remove(feature);
    }
    for (const id of removedSet) gone.delete(id);
    return { features: [...gone].reverse(), relationships };
  };

  return { hostsOfFeature, featuresOfHost, resolveHosted };
}

/** The features (openings, projections, surface features) that lose their host with `removedId`, innermost first, and the
 * relationships that tie them to it. `removedId` is the host, or one of these relationships itself (#14854). A feature
 * another host still has through the same kind of relationship stays, as in the Rust delete (`plan/delete/unhost.rs`). So
 * does the feature of a relationship the file's schema does not declare (`IfcRelAdheresToElement` before IFC4X3), where
 * nothing says that it needs a host, and whatever a malformed relationship names that is no feature, such as a wall.
 * Each relationship is looked at once per feature it names, however many features the host has. */
export function hostedFeatures(reader: FeatureReader, removedId: number): { features: number[]; relationships: number[] } {
  return readFeatureHostGraph(reader).resolveHosted([removedId]);
}
