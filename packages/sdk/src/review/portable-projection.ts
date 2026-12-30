/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { ClashResult } from '@ifc-lite/clash';
import { clashFindings } from './clash.js';
import { validationFindings } from './validation.js';
import { savedValidationFacts } from './saved-validation.js';
import type { SavedAnalysisRun, SavedRunModel } from './portable-analysis.js';
import type { SavedValidationReport } from './portable-saved-validation.js';
import type { PortableOwner } from './portable-native-owners.js';
import type { FindingRun, FindingSourceResult, ReviewFinding, ReviewModel } from './types.js';

function indexByFirst<T, K>(items: readonly T[], keyOf: (item: T) => K | undefined): Map<K, T> {
  const map = new Map<K, T>();
  for (const item of items) {
    const key = keyOf(item);
    if (key !== undefined && !map.has(key)) map.set(key, item);
  }
  return map;
}

/** Preserve native evidence and statuses; import never attests a new run or
 * turns saved freshness/currentness into independent evaluation.
 */
function historical(result: FindingSourceResult, id: string, capturedAt: string): FindingSourceResult {
  const runMap = new Map<FindingRun, FindingRun>();
  const runs = result.runs.map(run => {
    const mapped: FindingRun = { ...run, id, capturedAt, temporal: 'historical' as const, complete: false,
      incomplete: [...run.incomplete, ...(run.incomplete.some(gap => gap.code === 'partial-source'
        && gap.detail === 'Imported history is not independent native execution.') ? [] : [{ code: 'partial-source' as const,
        detail: 'Imported history is not independent native execution.' }])] };
    if (!runMap.has(run)) runMap.set(run, mapped);
    return mapped;
  });
  const findings = result.findings.map(finding => {
    const run = runMap.get(finding.run);
    if (!run) throw new Error('Imported Review run ownership is unavailable');
    return { ...finding, id: JSON.stringify([id, finding.id]), run, lifecycle: 'not-evaluated' as const };
  });
  return { runs, findings };
}

function missingIdentity(finding: ReviewFinding, modelsById: ReadonlyMap<string, ReviewModel>): ReviewFinding {
  return { ...finding, elements: finding.elements.map(element => {
    const model = element.modelId !== null ? modelsById.get(element.modelId) : undefined;
    const expressId = model?.expressIdOf(element.globalId) ?? 0;
    const recorded = finding.evidence.kind === 'validation' ? finding.evidence.expressId : null;
    return model?.sourceIdentity && expressId > 0 && (recorded === null || recorded === expressId) ? { ...element }
      : { ...element, modelId: null, nativeUnresolved: 'unmatched' as const };
  }) };
}

/** Shared canonical adapters, with no mutation of the supplied decoded wire. */
export function projectPortableAnalysis(saved: SavedAnalysisRun, owners: readonly PortableOwner[]): FindingSourceResult {
  const ownersByHash = indexByFirst(owners, item => item.sourceSHA256);
  const savedModelsByKey = new Map<string, SavedRunModel>();
  const models: ReviewModel[] = [];
  const modelsById = new Map<string, ReviewModel>();
  const modelNames: Record<string, string> = Object.create(null);
  // These models are aliases within the imported wire, not live model ids.
  // Only a verified full source hash binds them to actual columnar identities.
  for (const savedModel of saved.models) {
    if (!savedModelsByKey.has(savedModel.key)) savedModelsByKey.set(savedModel.key, savedModel);
    modelNames[savedModel.key] = savedModel.name;
    const owner = savedModel.sourceContentHash !== undefined ? ownersByHash.get(savedModel.sourceContentHash) : undefined;
    const model: ReviewModel = { id: savedModel.key, name: owner?.model.name ?? savedModel.name,
      ...(owner ? { sourceIdentity: owner.sourceSHA256 } : {}),
      expressIdOf: GlobalId => owner?.identities.get(GlobalId) ?? 0,
      globalIdOf: expressId => owner?.GlobalIds.get(expressId) ?? '',
      ...(owner?.model.storeyOf ? { storeyOf: (expressId: number) => owner.model.storeyOf?.(expressId) ?? null } : {}) };
    models.push(model);
    if (!modelsById.has(model.id)) modelsById.set(model.id, model);
  }
  let result: FindingSourceResult;
  if (saved.kind === 'validation') {
    result = validationFindings({ report: { ...saved.report, timestamp: new Date(saved.report.timestamp) }, stale: false }, models);
  } else {
    // The canonical baseline adapter consumes no renderer geometry. `ref`
    // retains the recorded local EXPRESS id; it is never an invented offset.
    const native: ClashResult = { ...saved.result, clashes: saved.result.clashes.map(clash => ({ ...clash,
      a: { ...clash.a, ref: clash.a.expressId }, b: { ...clash.b, ref: clash.b.expressId },
      distance: typeof clash.distance === 'number' ? clash.distance : Number(clash.distance) })) };
    result = clashFindings({ current: null, baseline: { result: native,
      modelNames, takenAt: Date.parse(saved.capturedAt) } }, models);
    // The baseline adapter intentionally emits no live model id. Rebind each
    // occurrence only via its original saved model key and full source proof.
    result.findings = result.findings.map((finding, index) => ({ ...finding,
      elements: finding.elements.map((element, side) => {
        const ref = side === 0 ? saved.result.clashes[index].a : saved.result.clashes[index].b;
        const model = modelsById.get(ref.model);
        const actualGuid = model?.globalIdOf(ref.expressId) ?? '';
        const recordedGuid = ref.key.startsWith('expressid:') ? '' : element.globalId;
        return { ...element, globalId: recordedGuid || actualGuid, modelId: ref.model,
          ...(!actualGuid || (recordedGuid && recordedGuid !== actualGuid)
            ? { modelId: null, nativeUnresolved: 'unmatched' as const } : {}) };
      }) }));
  }
  result.findings = result.findings.map(finding => {
    const checked = missingIdentity(finding, modelsById);
    return { ...checked, elements: checked.elements.map(element => {
      const savedModel = element.modelId !== null ? savedModelsByKey.get(element.modelId) : undefined;
      const owner = savedModel?.sourceContentHash !== undefined ? ownersByHash.get(savedModel.sourceContentHash) : undefined;
      return { ...element, modelId: owner?.model.id ?? null };
    }) };
  });
  return historical(result, JSON.stringify(['imported-analysis', saved.id]), saved.capturedAt);
}

/** Saved failure evidence keeps its recorded detail, gaps and identity. A
 * name/fingerprint match alone cannot bind an imported row to a live source.
 */
export function projectPortableValidation(saved: SavedValidationReport, owners: readonly PortableOwner[]): FindingSourceResult {
  const ownersByHash = indexByFirst(owners, item => item.sourceSHA256);
  const result = savedValidationFacts(saved, { identityAvailable: row => !!row.GlobalId
    && row.modelContentHash !== undefined
    && !!ownersByHash.get(row.modelContentHash)?.identities.has(row.GlobalId) });
  if (saved.snapshot.kind !== 'ids-report') return result;
  const rows = saved.snapshot.elementEvidence?.rows ?? [];
  result.findings = result.findings.map((finding, index) => {
    const row = rows[index];
    const owner = row?.modelContentHash ? ownersByHash.get(row.modelContentHash) : undefined;
    return { ...finding, elements: finding.elements.map(element => {
      if (!owner || !owner.identities.has(element.globalId)) return { ...element, modelId: null, nativeUnresolved: 'unmatched' as const };
      const bound = { ...element, modelId: owner.model.id, modelName: owner.model.name };
      // The legacy adapter's missing-name marker is not a native identity
      // failure. Full source/GUID proof binds independently of display names.
      delete bound.nativeUnresolved;
      return bound;
    }) };
  });
  return historical(result, JSON.stringify(['imported-saved-validation', saved.id]), saved.snapshot.generatedAt);
}
