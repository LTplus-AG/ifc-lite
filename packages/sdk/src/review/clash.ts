/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Clash findings: the live run is current; the saved revision baseline is
 * historical. Absence is decided by the native `compareClashRevisions`
 * (skipped rules, empty-match rules, lost models and unre-examined elements
 * stay `unretested`), and additionally never from a truncated or stale run.
 */

import { clashReviewKey, compareClashRevisions, type Clash, type ClashElementRef, type ClashResult } from '@ifc-lite/clash';
import { clashDisciplineCandidates } from './clash-identity.js';
import { clashOccurrenceKey as manualClashOccurrenceKey } from './clash-identity.js';
import type { FindingElement, FindingLifecycle, FindingRun, FindingSourceResult, ReviewFinding, ReviewModel, RunGap, ReviewMessage } from './types.js';

export interface ClashFindingInput {
  /** The live run with exclusions applied, and whether edits since make it stale. */
  current: { result: ClashResult; stale: boolean } | null;
  /** The saved baseline: its result plus the durable model names of its ephemeral model ids. */
  baseline: { result: ClashResult; modelNames: Readonly<Record<string, string>>; takenAt: number } | null;
}

/** Instanced occurrences fold `:<occurrenceKey>` into the key; GlobalIds never contain ':'. */
export function clashGlobalId(ref: Pick<ClashElementRef, 'key'>): string {
  const at = ref.key.indexOf(':');
  return at < 0 ? ref.key : ref.key.slice(0, at);
}

function ruleLabel(result: ClashResult): string {
  const names = result.rulesRun.map(rule => rule.name).filter(Boolean);
  return names.length ? names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '') : 'Clash detection';
}

function gaps<Message extends ReviewMessage>(result: ClashResult, stale: boolean): RunGap<Message>[] {
  return [
    ...(result.truncated ? [{ code: 'truncated' as const, detail: result.truncated.reason }] : []),
    ...(stale ? [{ code: 'stale' as const }] : []),
  ];
}

function storeyOf(element: FindingElement, modelsById: ReadonlyMap<string, ReviewModel>): string[] {
  if (element.modelId === null) return [];
  const model = modelsById.get(element.modelId);
  if (!model?.storeyOf) return [];
  const expressId = model.expressIdOf(element.globalId);
  const storey = expressId > 0 ? model.storeyOf(expressId) : null;
  return storey ? [storey] : [];
}

function finding<Message extends ReviewMessage>(clash: Clash, run: FindingRun<Message>, names: Readonly<Record<string, string>>, modelsById: ReadonlyMap<string, ReviewModel>,
  lifecycle: FindingLifecycle, historical: boolean): ReviewFinding<Message> {
  const element = (ref: ClashElementRef): FindingElement => ({
    globalId: clashGlobalId(ref),
    // A historical model id belonged to an earlier session; only its durable name identifies it now.
    modelId: historical ? null : ref.model,
    modelName: names[ref.model] ?? null,
    ifcType: ref.tag,
    ...(ref.name ? { name: ref.name } : {}),
  });
  const elements = [element(clash.a), element(clash.b)];
  const candidates = clashDisciplineCandidates(clash);
  const reviewKey = clashReviewKey(clash);
  const distance = Number.isFinite(clash.distance) ? `${Number(clash.distance.toPrecision(3))}` : 'n/a';
  return {
    id: `${run.id}#${clash.id}`, lineage: `clash|${reviewKey}`, source: 'clash', run, elements,
    nativeStatus: clash.status, title: `${clash.a.tag} × ${clash.b.tag}`,
    detail: [`rule ${clash.rule}`, `severity ${clash.severity}`, `distance ${distance}${clash.distanceKind ? ` (${clash.distanceKind})` : ''}`],
    lifecycle, disciplines: [...new Set([...candidates.a, ...candidates.b])],
    storeys: [...new Set(elements.flatMap(item => storeyOf(item, modelsById)))],
    evidence: historical ? { kind: 'clash-baseline', reviewKey }
      : { kind: 'clash', clashId: clash.id, occurrenceKey: manualClashOccurrenceKey(clash), reviewKey },
  };
}

export function clashFindings<Message extends ReviewMessage = ReviewMessage>(input: ClashFindingInput, models: readonly ReviewModel[]): FindingSourceResult<Message> {
  const liveNames: Record<string, string> = Object.create(null);
  const modelsById = new Map<string, ReviewModel>();
  for (const model of models) {
    liveNames[model.id] = model.name;
    if (!modelsById.has(model.id)) modelsById.set(model.id, model);
  }
  const runs: FindingRun<Message>[] = [];
  const findings: ReviewFinding<Message>[] = [];
  const { current, baseline } = input;
  let currentRun: FindingRun<Message> | null = null;
  if (current) {
    const currentGaps = gaps<Message>(current.result, current.stale);
    const currentModelNames = new Set<string>();
    for (const clash of current.result.clashes) {
      const nameA = liveNames[clash.a.model];
      if (nameA) currentModelNames.add(nameA);
      const nameB = liveNames[clash.b.model];
      if (nameB) currentModelNames.add(nameB);
    }
    currentRun = {
      id: 'clash:current', source: 'clash', temporal: 'current', label: ruleLabel(current.result), capturedAt: null,
      incomplete: currentGaps, complete: currentGaps.length === 0,
      models: [...currentModelNames],
    };
  }
  const baselineRun: FindingRun<Message> | null = baseline ? {
    id: 'clash:baseline', source: 'clash', temporal: 'historical', label: ruleLabel(baseline.result),
    capturedAt: new Date(baseline.takenAt).toISOString(), incomplete: gaps<Message>(baseline.result, false),
    complete: !baseline.result.truncated, models: [...new Set(Object.values(baseline.modelNames))],
  } : null;
  const revision = current && baseline ? compareClashRevisions(
    { result: baseline.result, modelNames: baseline.modelNames }, { result: current.result, modelNames: liveNames }) : null;
  const added = new Set(revision?.added.map(clash => clash.id));
  const resolvedIds = new Set(revision?.resolved.map(clash => clash.id));
  const currentLineages = new Set(current?.result.clashes.map(clash => `clash|${clashReviewKey(clash)}`));
  if (current && currentRun) {
    runs.push(currentRun);
    for (const clash of current.result.clashes) {
      const lifecycle: FindingLifecycle = !revision ? 'observed' : added.has(clash.id) ? 'new' : 'persistent';
      findings.push(finding(clash, currentRun, liveNames, modelsById, lifecycle, false));
    }
  }
  if (baseline && baselineRun) {
    runs.push(baselineRun);
    for (const clash of baseline.result.clashes) {
      const lineage = `clash|${clashReviewKey(clash)}`;
      // Only a complete current run may turn native `resolved` into a resolution candidate.
      const lifecycle: FindingLifecycle = currentLineages.has(lineage) ? 'persistent'
        : resolvedIds.has(clash.id) && currentRun?.complete ? 'no-longer-observed' : 'not-evaluated';
      findings.push(finding(clash, baselineRun, baseline.modelNames, modelsById, lifecycle, true));
    }
  }
  return { runs, findings };
}
