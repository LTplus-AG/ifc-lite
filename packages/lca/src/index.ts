/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export {
  INDICATOR_KEYS,
  KBOB_CAPABILITIES,
  MODULE_KEYS,
  UNAVAILABLE_FACTORS,
  DatasetError,
  datasetCapabilities,
  hasIndicator,
  parseDataset,
  staticSource,
  type AssessmentStandard,
  type BiogenicCarbonUnit,
  type DatasetReleaseMetadata,
  type DeclaredUnit,
  type En15804ModuleValues,
  type Factors,
  type GwpComputationMethod,
  type IndicatorKey,
  type Label,
  type LcaDataSource,
  type LcaDataset,
  type LcaMaterial,
  type LifecycleSystem,
  type MassPer,
  type ModuleKey,
  type SourceCapabilities,
} from './dataset.js';
export {
  calculate,
  compareAssessments,
  materialKey,
  type AssessmentComparison,
  type AssessmentComparisonEntry,
  type Assignment,
  type BiogenicCarbonTotal,
  type CalculateOptions,
  type LcaResult,
  type LcaRow,
  type MaterialQuantity,
  type MaterialTotal,
  type ModuleTotal,
  type RowIssue,
  type UnquantifiedReason,
} from './calculate.js';
export {
  lexicalMatcher,
  matchMaterials,
  type MatchCandidate,
  type Matcher,
  type MatchOptions,
  type MatchQuery,
  type MaterialMatch,
} from './match.js';
export { applyOverrides, type Override } from './overrides.js';
export { kbobEditionLabel, lcadataSource, matchesEdition, withoutSecrets, type LcadataOptions } from './lcadata.js';
export {
  DEFAULT_OEKOBAUDAT_BASE_URL,
  DEFAULT_OEKOBAUDAT_RELEASE,
  OEKOBAUDAT_RELEASES,
  oekobaudatFileSource,
  oekobaudatSource,
  type OekobaudatOptions,
  type OekobaudatReleasePin,
  type PinnedOekobaudatRelease,
} from './oekobaudat.js';
export {
  OEKOBAUDAT_CAPABILITIES,
  OEKOBAUDAT_SCOPE_NOTE,
  OEKOBAUDAT_TERMS_URL,
  parseOekobaudatCsv,
  parseOekobaudatCsvWithStats,
  type OekobaudatParseOptions,
  type OekobaudatParseStats,
} from './oekobaudat-parse.js';
export { parseOekobaudatIlcd, parseOekobaudatIlcdProcess } from './oekobaudat-ilcd.js';
export { isUnreinforcedForReinforcedConcrete } from './oekobaudat-vocab.js';
export {
  OPENEPD_CAPABILITIES,
  isValidityExpired,
  openEpdFilesSource,
  parseOpenEpdFiles,
  type OpenEpdDiagnosticCode,
  type OpenEpdFileInput,
  type OpenEpdImportDiagnostic,
  type OpenEpdImportResult,
} from './openepd.js';
export { sharesFromVolumes, type ElementVolumesInput, type VolumeShareInput } from './volumes.js';
