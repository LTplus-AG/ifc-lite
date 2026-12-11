/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Typed, raw-byte bridge for numeric LandXML alignment inspection. */

import type { IfcAPI } from '@ifc-lite/wasm';
import type { LandXmlSourceBuffer } from './landXmlIngest.js';
import { decodeLandXmlCantStation } from './landXmlAlignmentDocumentWasm.js';
import { array, decodeSuperelevations, finite, record, string } from './landXmlWasmDecode.js';
import { withLandXmlWasmApi } from './landXmlWasmInit.js';
import type { LandXmlCantStation, LandXmlSuperelevation } from './landXmlSemantics.js';

export interface LandXmlAlignmentProbeResult {
  segmentSourceId: string;
  distance: number;
  northing: number;
  easting: number;
  displayedBack: number;
  displayedAhead: number;
}

export interface LandXmlAlignmentInspectionResult {
  previousCantStation: LandXmlCantStation | null;
  nextCantStation: LandXmlCantStation | null;
  superelevations: LandXmlSuperelevation[];
  superelevationBlockCount: number;
  superelevationEventCount: number;
  superelevationTruncated: boolean;
}

function decodeProbeResult(value: unknown, context: string): LandXmlAlignmentProbeResult {
  const raw = record(value, context);
  const station = record(raw.station, `${context} station`);
  return {
    segmentSourceId: string(raw.segment_source_id, `${context} segment`),
    distance: finite(raw.geometric_distance, `${context} distance`),
    northing: finite(raw.northing, `${context} northing`),
    easting: finite(raw.easting, `${context} easting`),
    displayedBack: finite(station.displayed_back, `${context} station back`),
    displayedAhead: finite(station.displayed_ahead, `${context} station ahead`),
  };
}

/** Invoke one f64 numeric probe in a non-worker host. */
export function probeLandXmlAlignmentAtDistance(
  buffer: LandXmlSourceBuffer, alignmentSourceId: string, distance: number, offsetRight = 0,
): Promise<LandXmlAlignmentProbeResult> {
  return withLandXmlWasmApi((api) => probeLandXmlAlignmentAtDistanceWithApi(api, buffer, alignmentSourceId, distance, offsetRight));
}

/** Decode one native distance probe using an API owned by this realm/worker. */
export function probeLandXmlAlignmentAtDistanceWithApi(
  api: IfcAPI, buffer: LandXmlSourceBuffer, alignmentSourceId: string, distance: number, offsetRight = 0,
): LandXmlAlignmentProbeResult {
  return decodeProbeResult(api.probeLandXmlAlignmentAtDistance(new Uint8Array(buffer), alignmentSourceId, distance, offsetRight), 'alignment probe');
}

/** Resolve the bounded displayed-station result in a non-worker host. */
export function probeLandXmlAlignmentAtStation(
  buffer: LandXmlSourceBuffer, alignmentSourceId: string, station: number, offsetRight = 0,
): Promise<LandXmlAlignmentProbeResult[]> {
  return withLandXmlWasmApi((api) => probeLandXmlAlignmentAtStationWithApi(api, buffer, alignmentSourceId, station, offsetRight));
}

/** Decode bounded station probes using an API owned by this realm/worker. */
export function probeLandXmlAlignmentAtStationWithApi(
  api: IfcAPI, buffer: LandXmlSourceBuffer, alignmentSourceId: string, station: number, offsetRight = 0,
): LandXmlAlignmentProbeResult[] {
  return array(api.probeLandXmlAlignmentAtStation(new Uint8Array(buffer), alignmentSourceId, station, offsetRight), 'alignment station probes')
    .map((value, index) => decodeProbeResult(value, `alignment station probe ${index}`));
}

/** Inspect only authored cant/superelevation records; no interpolation occurs. */
export function inspectLandXmlAlignmentAtDistance(
  buffer: LandXmlSourceBuffer, alignmentSourceId: string, distance: number,
): Promise<LandXmlAlignmentInspectionResult> {
  return withLandXmlWasmApi((api) => inspectLandXmlAlignmentAtDistanceWithApi(api, buffer, alignmentSourceId, distance));
}

/** Decode authored cant/superelevation records using an API owned by this realm/worker. */
export function inspectLandXmlAlignmentAtDistanceWithApi(
  api: IfcAPI, buffer: LandXmlSourceBuffer, alignmentSourceId: string, distance: number,
): LandXmlAlignmentInspectionResult {
  const raw = record(api.inspectLandXmlAlignmentAtDistance(new Uint8Array(buffer), alignmentSourceId, distance), 'alignment inspection');
  const cant = raw.cant === undefined || raw.cant === null ? null : record(raw.cant, 'cant inspection');
  const previous = cant?.previous === undefined || cant.previous === null ? null : record(cant.previous, 'previous CantStation');
  const next = cant?.next === undefined || cant.next === null ? null : record(cant.next, 'next CantStation');
  return {
    previousCantStation: previous === null ? null : decodeLandXmlCantStation(previous, 'previous CantStation'),
    nextCantStation: next === null ? null : decodeLandXmlCantStation(next, 'next CantStation'),
    superelevations: decodeSuperelevations(raw.superelevations, '', true),
    superelevationBlockCount: finite(raw.superelevation_block_count, 'superelevation block count'),
    superelevationEventCount: finite(raw.superelevation_event_count, 'superelevation event count'),
    superelevationTruncated: raw.superelevation_truncated === true,
  };
}
