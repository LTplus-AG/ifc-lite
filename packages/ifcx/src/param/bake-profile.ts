/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Under which profile an instance is baked (ifcx-param `spec/hashes-records.md`, Bake profile digest). A reader without
 * an evaluator compares the digest with `bakeProfileDigest` of the derived record.
 */

import type { BakeProfile } from './carrier.js';
import type { EmbeddedDefinition } from './embedded-definitions.js';
import { paramRecord, sha256Digest } from './inputs-hash.js';
import { jcsCanonicalBytes } from './jcs.js';

export const BAKE_PROFILE = 'ifcxparam::bakeProfile';

/** What of a definition the profile depends on. */
export type ProfiledDefinition = Partial<Pick<EmbeddedDefinition, 'representations' | 'interface' | 'context'>>;

export interface EffectiveProfile {
  representations: string[];
  cutHeight?: unknown;
}

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** Whether a profile says which representations to bake. One that does not is read as `Body` alone. */
export const listsRepresentations = (profile: unknown): boolean => Array.isArray(paramRecord(profile)?.representations);

/**
 * What is left of the profile of the project for one definition: `Body`, and what the profile lists and the definition
 * has, by name. A definition with envelopes has a `Clearance`.
 *
 * @param profile the value of `ifcxparam::bakeProfile` on the project node, `undefined` when there is none.
 */
export function effectiveProfile(definition: ProfiledDefinition, profile: unknown): EffectiveProfile {
  const declared = new Set(listOf(definition.representations).map(entry => paramRecord(entry)?.identifier));
  const envelopes = paramRecord(definition.interface)?.envelopes;
  if (Array.isArray(envelopes) ? envelopes.length : Object.keys(paramRecord(envelopes) ?? {}).length) declared.add('Clearance');
  const { representations, cutHeight } = listsRepresentations(profile) ? paramRecord(profile)! : {};
  const listed = listOf(representations).filter((name): name is string => typeof name === 'string' && declared.has(name));
  // The default order of `sort` is by UTF-16 code units, as the format asks.
  const effective: EffectiveProfile = { representations: [...new Set(['Body', ...listed])].sort() };
  const readsCut = Object.values(paramRecord(definition.context) ?? {}).some(entry => paramRecord(entry)?.kind === 'viewCut');
  if (readsCut && cutHeight !== undefined) effective.cutHeight = cutHeight;
  return effective;
}

/** The `bakeProfileDigest` that the record of an instance has when it was baked under this profile. */
export const bakeProfileDigest = (definition: ProfiledDefinition, profile?: unknown): string =>
  digestOfProfile(effectiveProfile(definition, profile));

export const digestOfProfile = (bakeProfile: EffectiveProfile): string =>
  sha256Digest(jcsCanonicalBytes({ v: 'ifcx-param-profile/1', bakeProfile }));

/** A nested definition can declare more of the project's profile than its parent (ifcx-param sourceHash vectors). */
export function evaluationProfile(doc: ProfiledDefinition & { hasUse: boolean }, profile: unknown, selected = effectiveProfile(doc, profile)) {
  const requested = paramRecord(profile)?.representations;
  if (doc.hasUse && Array.isArray(requested) && requested.every((name): name is string => typeof name === 'string')) {
    return [...new Set(['Body', ...requested])].sort();
  }
  return selected.representations;
}

export type Profile = 'Body' | 'Clearance' | 'invalid';
export function projectProfile(value: unknown): [Profile, string[]] {
  const names = listsRepresentations(value) ? paramRecord(value)?.representations : ['Body'];
  if (!Array.isArray(names) || !names.every(name => typeof name === 'string')) return ['invalid', []];
  return [names.includes('Clearance') ? 'Clearance' : 'Body', names];
}

export function bakeDefinition(doc: EmbeddedDefinition) {
  const envelopes = paramRecord(doc.interface)?.envelopes;
  const named = paramRecord(envelopes) ?? {};
  const volumes = Array.isArray(envelopes) ? envelopes : Object.values(named);
  const requiredEnvelopes = Object.entries(named)
    .filter(([, volume]) => paramRecord(volume)?.when === undefined)
    .map(([id]) => 'Clearance.' + id);
  const entries = Array.isArray(doc.representations)
    ? doc.representations.filter(r => paramRecord(r)?.identifier === 'Clearance') : [];
  const clearance = volumes.length > 0 || entries.length > 0;
  const requiresClearance = [...volumes, ...entries].some(r => paramRecord(r)?.when === undefined);
  const ports = Object.hasOwn(paramRecord(doc.interface) ?? {}, 'ports');
  return { doc, clearance, requiresClearance, requiredEnvelopes, ports };
}

/** Check both the effective stamp and each unconditional envelope in a stored bake. */
export function profileRequirements(definition: ReturnType<typeof bakeDefinition>, selected: EffectiveProfile): BakeProfile {
  const clearance = selected.representations.includes('Clearance');
  return {
    digest: digestOfProfile(selected),
    allowed: selected.representations,
    required: clearance && definition.requiresClearance ? ['Clearance'] : [],
    requiredEnvelopes: clearance ? definition.requiredEnvelopes : [],
  };
}
