/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Coordinate, CrsInput } from './transformer.js';
import type { WktBoundingBox } from './spatial-wkt.js';
import type { VerticalShiftGrid } from './vertical-grid.js';

export interface TransformFrame {
  crs: CrsInput;
  /** File ordinate convention, independent of EPSG's formal axis order. Default east/north. */
  axisOrder?: 'east-north' | 'north-east';
  /** Projected ordinates only. Geographic ordinates are always degrees. */
  horizontalUnit?: 'native' | 'metre';
  /** Omit to read the compound declaration, or retain unknown heights. */
  vertical?: { datum: string | null; unitToMetres: number };
  /** Epoch-aware operations are not implemented by this backend. */
  coordinateEpoch?: number;
}

export interface NormalizedTransformFrame {
  horizontalCrsId: string | null;
  verticalCrsId: string | null;
  nativeUnitToMetres: number | null;
  horizontalKind: 'projected' | 'geographic';
  axisOrder: 'east-north' | 'north-east';
  horizontalUnit: 'native' | 'metre';
  verticalUnitToMetres: number;
  /** Declared WKT or bundled EPSG geographic bounds; null does not imply worldwide validity. */
  areaOfUse: WktBoundingBox | null;
  coordinateEpoch: null;
}

export interface TransformOperationRequest {
  source: TransformFrame;
  target: TransformFrame;
  requestedToleranceMetres: number;
  /** Strict is the default. Preview preserves source Z and its original datum/unit. */
  verticalPolicy?: 'strict' | 'context-preview-unconverted';
  /** An explicit concession, never evidence that requested tolerance is met. */
  accuracyPolicy?: 'require-established' | 'allow-unestablished';
  allowApproximate?: boolean;
  /** Source measurement accuracy, separate from conversion error. */
  sourceAccuracyMetres?: number;
  /** Optional cryptographically pinned vertical datum shift grid (source -> target or reverse). */
  verticalGrid?: VerticalShiftGrid;
}

export interface TransformOperationMetadata {
  id: string;
  description: string;
  source: NormalizedTransformFrame;
  target: NormalizedTransformFrame;
  provenance: {
    backend: '@ifc-lite/geo';
    method: 'same-crs-normalization' | 'horizontal-via-wgs84';
    definitions: readonly [string, string];
    datumShifts: readonly [string, string];
    grids: readonly string[];
    /** Immutable SHA-256 digests of verified vertical shift grids, or null when none used. */
    gridDigests: readonly string[] | null;
    coordinateEpoch: null;
  };
  accuracy: {
    conversionMetres: number | null;
    sourceMetres: number | null;
    requestedToleranceMetres: number;
    toleranceStatus: 'met' | 'unestablished';
  };
  verticalStatus: 'unchanged-compatible' | 'assumed-unconverted' | 'grid-converted';
  /** Actual output Z reference, even when preview target declares a different one. */
  outputHeightReference: { datum: string | null; unitToMetres: number };
  trustedForAnalysis: boolean;
}

export type TransformRefusalReason = 'invalid-request' | 'unsupported-crs' | 'unsupported-compound'
  | 'unsupported-axis' | 'unsupported-unit' | 'unsupported-epoch' | 'vertical-declaration-conflict'
  | 'vertical-unknown' | 'vertical-mismatch' | 'vertical-unit-mismatch'
  | 'required-grid-unavailable' | 'accuracy-unestablished';

export type TransformOperationResult =
  | { kind: 'refused'; reason: TransformRefusalReason }
  | {
    kind: 'supported';
    operation: TransformOperationMetadata;
    /** Null for non-finite input, declared-area/grid rejection or invalid projection. Z changes only where a vertical grid is applied. */
    transform(coordinate: Coordinate): [number, number] | [number, number, number] | null;
  };
