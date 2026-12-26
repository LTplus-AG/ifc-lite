/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * AGS 4 ground investigation parsing and IFC4X3 conversion re-exports for `@ifc-lite/sdk`.
 */

export {
  ags4ToIfc,
  ags4GlobalId,
  parseAgs4,
  extractAgs4GroundData,
  Ags4Error,
  DEFAULT_AGS4_LIMITS,
  DEFAULT_BOREHOLE_DIAMETER_M,
  USED_AGS4_GROUPS,
  SUPPORTED_AGS4_TEST_GROUPS,
} from '@ifc-lite/create';

export type {
  BoreholeParams,
  BoreholeResult,
  GeotechnicalStratumParams,
  GeotechnicalStratumPredefinedType,
  GeotechnicalStratumResult,
  GeotechnicalWriter,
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
} from '@ifc-lite/create';
