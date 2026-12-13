/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export {
  DATASET_SCHEMA,
  INDICATOR_KEYS,
  INDICATOR_UNITS,
  DatasetError,
  parseDataset,
  staticSource,
  type DeclaredUnit,
  type Factors,
  type IndicatorKey,
  type Label,
  type LcaDataSource,
  type LcaDataset,
  type LcaMaterial,
  type MassPer,
} from './dataset.js';
export {
  calculate,
  materialKey,
  toDeclaredUnit,
  type Assignment,
  type CalculateOptions,
  type LcaResult,
  type LcaRow,
  type MaterialQuantity,
  type MaterialTotal,
  type RowIssue,
  type UnquantifiedReason,
} from './calculate.js';
export {
  lexicalMatch,
  lexicalMatcher,
  matchMaterials,
  type MatchCandidate,
  type Matcher,
  type MatchOptions,
  type MatchQuery,
  type MaterialMatch,
} from './match.js';
export { cleanMaterialName } from './normalize.js';
export { applyOverrides, type Override } from './overrides.js';
export { LCADATA_BASE_URL, lcadataSource, type LcadataOptions } from './lcadata.js';
export { sharesFromVolumes, type ElementVolumesInput, type VolumeShareInput } from './volumes.js';
