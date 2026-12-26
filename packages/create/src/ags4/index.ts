/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * AGS 4 ground investigation parser and IFC4X3 converter.
 */

export { parseAgs4 } from './parser.js';
export { ags4ToIfc, ags4GlobalId } from './ifc-writer.js';
export { extractAgs4GroundData, USED_AGS4_GROUPS, DEFAULT_BOREHOLE_DIAMETER_M } from './extract.js';
export { SUPPORTED_AGS4_TEST_GROUPS } from './extract-samples-tests.js';
export { DEFAULT_AGS4_LIMITS, resolveAgs4Limits } from './limits.js';
export { lengthUnitToMetersFactor } from './units.js';
export { Ags4Error } from './types.js';
export type {
  Ags4ErrorCode,
  Ags4Limits,
  Ags4ParseOptions,
  Ags4GroupData,
  Ags4Document,
  Ags4CrsInput,
  Ags4ToIfcOptions,
  Ags4WarningCode,
  Ags4Warning,
  Ags4UnusedGroup,
  Ags4ProjectInfo,
  Ags4TransmissionInfo,
  Ags4Borehole,
  Ags4Stratum,
  Ags4Sample,
  Ags4TestRecord,
  Ags4WaterStrike,
  Ags4MonitoringPipe,
  Ags4WaterMonitoring,
  Ags4CrsResolution,
  Ags4ExtractedData,
  Ags4Coverage,
  Ags4StratumMapping,
  Ags4BoreholeMapping,
  Ags4ToIfcResult,
} from './types.js';
