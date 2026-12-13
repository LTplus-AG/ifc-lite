/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Immutable validation evidence (#6500). Only report snapshots are saved;
 * runtime entity ids and live model/store references never travel with them. */
import type { ValidationReport } from '@ifc-lite/ids';
import type { IfcDataStore } from '@ifc-lite/parser';
import { rememberValidationElements } from './element-evidence';
import { idsReportBlockFromReport } from '../../document/ids-report.js';
import { type IdsReportBlock } from '../../document/ids-report-types.js';
import { rememberReportModelScope, reportModelScope, type ReportModelScope } from '../../document/report-provenance.js';

export {
  newSavedReport,
  savedReportBlock,
  savedReportLabel,
  savedReportWithProvenance,
  validateSavedReport,
  type SavedValidationReport,
  type ValidationReportSnapshot,
} from './saved-report.js';

export type ReportScopeModel = { name: string; sourceFingerprint?: string | null; ifcDataStore?: IfcDataStore | null };

/** The report's evaluated modelInfo is authoritative, including models with
 * no applicable entities; do not infer the scope from failed entity rows. */
export function validationReportSnapshot(report: ValidationReport, models: ReadonlyMap<string, ReportScopeModel>, id: string): IdsReportBlock {
  const reportModels: ReportModelScope[] = report.modelInfo.map(({ modelId }) => {
    const model = models.get(modelId);
    return reportModelScope(model?.name, modelId, model?.sourceFingerprint);
  });
  rememberReportModelScope(report, reportModels);
  rememberValidationElements(report, reportModels, (modelId, expressId) => models.get(modelId)?.ifcDataStore?.entities.getGlobalId(expressId));
  return idsReportBlockFromReport(report, id);
}
