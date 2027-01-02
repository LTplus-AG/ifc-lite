/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IDS / information-validation findings: one finding per failed
 * (specification, element) pair of the live report. Immutable saved failure
 * facts are projected separately by saved-validation; count-only older
 * snapshots never acquire invented element rows.
 */

import type { ValidationReport } from '@ifc-lite/ids';
import type { ReviewMessage, FindingRun, FindingSourceResult, ReviewFinding, ReviewModel, RunGap } from './types.js';
import { typeDisciplines } from './disciplines.js';

export interface ValidationFindingInput { report: ValidationReport; stale: boolean }

function sourceLabel(report: ValidationReport): string {
  return report.source.kind === 'ids' ? report.source.document.info.title || 'IDS' : report.source.ruleSet.name;
}

export function validationFindings<Message extends ReviewMessage = ReviewMessage>(input: ValidationFindingInput | null, models: readonly ReviewModel[]): FindingSourceResult<Message> {
  if (!input) return { runs: [], findings: [] };
  const { report, stale } = input;
  const names = new Map<string, string>();
  const modelsById = new Map<string, ReviewModel>();
  for (const model of models) {
    names.set(model.id, model.name);
    if (!modelsById.has(model.id)) modelsById.set(model.id, model);
  }
  const checkErrors: RunGap<Message>[] = [];
  const setsTruncated: RunGap<Message>[] = [];
  const truncated: RunGap<Message>[] = [];
  for (const spec of report.specificationResults) {
    if (spec.error) checkErrors.push({ code: 'check-error', detail: `${spec.specification.name}: ${spec.error}` });
    if (spec.setResultsTruncated) setsTruncated.push({ code: 'sets-truncated', detail: spec.specification.name });
    // #7372: native maxEntities keeps the full applicability population while
    // passed+failed counts only evaluated elements. Hidden passing detail rows
    // retain those counts and therefore do not imply incomplete evaluation.
    if (spec.passedCount + spec.failedCount < spec.applicableCount) {
      truncated.push({
        code: 'truncated',
        detail: `${spec.specification.name}: ${spec.passedCount + spec.failedCount}/${spec.applicableCount} applicable elements evaluated`,
      });
    }
  }
  const incomplete: RunGap<Message>[] = [
    ...checkErrors,
    ...setsTruncated,
    ...truncated,
    ...(stale ? [{ code: 'stale' as const }] : []),
  ];
  const timestamp = report.timestamp instanceof Date && Number.isFinite(report.timestamp.getTime()) ? report.timestamp.toISOString() : null;
  const run: FindingRun<Message> = {
    id: 'validation:current', source: 'validation', temporal: 'current', label: sourceLabel(report), capturedAt: timestamp,
    complete: incomplete.length === 0, incomplete,
    models: report.modelInfo.flatMap(info => names.get(info.modelId) ?? []),
  };
  const findings: ReviewFinding<Message>[] = [];
  for (const spec of report.specificationResults) {
    for (const entity of spec.entityResults) {
      if (entity.passed) continue;
      const model = modelsById.get(entity.modelId);
      const globalId = entity.globalId ?? (model ? model.globalIdOf(entity.expressId) : '');
      const storey = model?.storeyOf?.(entity.expressId) ?? null;
      const detail: string[] = [];
      for (const requirement of entity.requirementResults) {
        if (requirement.status !== 'fail') continue;
        detail.push([requirement.checkedDescription, requirement.failureReason,
          requirement.actualValue !== undefined ? `actual ${requirement.actualValue}` : '',
          requirement.expectedValue !== undefined ? `expected ${requirement.expectedValue}` : ''].filter(Boolean).join(' · '));
        if (detail.length === 8) break;
      }
      findings.push({
        id: `${run.id}#${spec.specification.id}#${entity.modelId}#${entity.expressId}`,
        lineage: `validation|${run.label}|${spec.specification.id}|${globalId || `${entity.modelId}#${entity.expressId}`}`,
        source: 'validation', run,
        elements: globalId ? [{ globalId, modelId: entity.modelId, modelName: names.get(entity.modelId) ?? null,
          ifcType: entity.entityType, ...(entity.entityName ? { name: entity.entityName } : {}) }] : [],
        nativeStatus: spec.specification.severity === 'warning' ? 'warning' : 'failed',
        title: spec.specification.name,
        detail,
        lifecycle: 'observed', disciplines: typeDisciplines(entity.entityType), storeys: storey ? [storey] : [],
        evidence: { kind: 'validation', specificationId: spec.specification.id, modelId: entity.modelId, expressId: entity.expressId },
      });
    }
  }
  return { runs: [run], findings };
}
