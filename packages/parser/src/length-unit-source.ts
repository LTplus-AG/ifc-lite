/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where a project length-unit scale came from (#7395), shared by the unit
 * walk in `unit-extractor.ts` and the parse in `columnar-parser.ts`.
 *
 * `declared` when the project's IFCUNITASSIGNMENT declares a LENGTHUNIT
 * that resolves; `default` when the scale is the unconfirmed 1.0 (metres)
 * every other path falls back to (#2104), or rests on such a default because
 * the unit a conversion factor is stated in has an unknown SI prefix (#14565).
 */
export type LengthUnitSource = 'declared' | 'default';

/** A resolved project length unit: its scale, where it came from, and why it defaulted. */
export interface ResolvedLengthUnit {
  scale: number;
  source: LengthUnitSource;
  /** Why the scale is unconfirmed; set only when `source` is `default`. */
  reason?: string;
  /** How the unit was read instead; absent when it defaulted to metres. */
  assumption?: string;
  /**
   * The unit is declared, but a conversion factor in its chain is unusable (#7678) or the chain cannot be followed to
   * metres (#15458): geometry refuses such a model.
   */
  unusableFactor?: true;
}

export const declared = (scale: number): ResolvedLengthUnit => ({ scale, source: 'declared' });
export const defaulted = (reason: string): ResolvedLengthUnit => ({ scale: 1.0, source: 'default', reason });
export const WITHOUT_PREFIX = 'reading the unit without a prefix';
export const unknownPrefixReason = (prefix: string): string => `Unrecognized SI prefix "${prefix}"`;
/** A conversion factor stated in a unit whose SI prefix is unknown: the factor holds, the unit is read without it. */
export const withoutPrefix = (reason: string, scale: number): ResolvedLengthUnit =>
  ({ scale, source: 'default', reason, assumption: WITHOUT_PREFIX });
export const unusableFactor = (): ResolvedLengthUnit =>
  ({ ...defaulted('ConversionFactor is not a positive finite number'), unusableFactor: true });
/** The size of the unit is as unknown as with an unusable factor; only the reason differs. */
export const unfollowedChain = (): ResolvedLengthUnit =>
  ({ ...unusableFactor(), reason: 'The units that the ConversionFactor is given in cannot be followed to metres' });

/**
 * The sentence both channels carry for a unit whose scale is unconfirmed: the
 * console prefixes it with `[UnitExtractor] ` (unchanged since #2104), and
 * `onDiagnostic` with `units: `, so the two cannot drift apart.
 */
export function unknownUnitMessage(reason: string, assumption = 'defaulting to meters'): string {
  return `${reason}, ${assumption} (unconfirmed — see issue #2104)`;
}
