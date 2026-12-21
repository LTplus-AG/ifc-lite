/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { assertContextBounds, parseContextCatalog } from '../catalog/validate.js';
import type { ContextBounds, ContextCatalog, ContextDatasetDescriptor } from '../catalog/types.js';
import type { ContextUsePolicy } from '../snapshot-types.js';
import type { SiteContextLayerKind } from '../types.js';
import { SWISS_CONTEXT_CATALOG } from '../providers/swiss-catalog.js';

export interface ContextPlanRequest {
  bounds: ContextBounds;
  layers: SiteContextLayerKind[];
  permittedUse?: keyof ContextUsePolicy;
  availableCapabilities?: string[];
  availableAdapters?: string[];
  credentialScopes?: string[];
  preferredDatasetIds?: string[];
}
export type ContextPlanGapReason = 'no-source' | 'no-data' | 'coverage-unknown' | 'coverage-hint' | 'unsupported-capability' | 'credentials-required' | 'use-not-permitted' | 'retired' | 'unversioned-source';
export interface ContextPlanGap { bounds: ContextBounds; reason: ContextPlanGapReason; datasetId?: string }
export interface ContextPlanPatch {
  bounds: ContextBounds;
  /** Ordered alternatives, retained until actual decoded coverage is known. Never a replacement mask. */
  choices: ContextDatasetDescriptor[];
}
export interface ContextLayerPlan {
  kind: SiteContextLayerKind;
  status: 'planned' | 'partial' | 'unavailable';
  patches: ContextPlanPatch[];
  gaps: ContextPlanGap[];
}
export interface ContextPlan { catalogRevision: string; bounds: ContextBounds; layers: ContextLayerPlan[] }
const KINDS: SiteContextLayerKind[] = ['terrain', 'parcel', 'buildings', 'vegetation'];
function intersects(a: ContextBounds, b: ContextBounds): boolean { return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]; }
function covers(a: ContextBounds, b: ContextBounds): boolean { return a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3]; }
function lexical(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }
function exclusion(d: ContextDatasetDescriptor, request: ContextPlanRequest): ContextPlanGapReason | null {
  if (!(request.availableAdapters ?? ['swiss-v1']).includes(d.adapterId)) return 'unsupported-capability';
  if (d.status === 'retired') return 'retired';
  if (d.coverage.confidence === 'no-data') return 'no-data';
  if (d.requiredCapabilities.some(c => !(request.availableCapabilities ?? []).includes(c))) return 'unsupported-capability';
  if (d.endpoint.credentialScope && !(request.credentialScopes ?? []).includes(d.endpoint.credentialScope)) return 'credentials-required';
  if (d.rights[request.permittedUse ?? 'display'] !== 'allow') return 'use-not-permitted';
  return null;
}
/** Pure finite discovery over an admitted catalog; no network, projection, or executable plugins. */
export function planContext(request: ContextPlanRequest, input: ContextCatalog = SWISS_CONTEXT_CATALOG): ContextPlan {
  assertContextBounds(request.bounds);
  if (!request.layers.length || request.layers.length > KINDS.length || request.layers.some(k => !KINDS.includes(k))) throw new RangeError('expected one to four context layers');
  for (const values of [request.availableAdapters, request.availableCapabilities, request.credentialScopes, request.preferredDatasetIds]) {
    if (values && (values.length > 64 || values.some(v => typeof v !== 'string' || v.length > 2048))) throw new RangeError('bounded planning preferences required');
  }
  if (request.permittedUse && !['display', 'analysis', 'export', 'offline', 'cache'].includes(request.permittedUse)) throw new RangeError('unknown permitted use');
  const catalog = parseContextCatalog(input);
  const bounds: ContextBounds = [...request.bounds];
  const datasets = catalog.datasets.filter(d => d.coverage.bounds.some(b => intersects(b, bounds)));
  const rank = (d: ContextDatasetDescriptor): number => {
    const i = request.preferredDatasetIds?.indexOf(`${d.providerId}/${d.datasetId}`) ?? -1;
    return i === -1 ? 65 : i;
  };
  datasets.sort((a, b) => rank(a) - rank(b)
    || ({ verified: 0, declared: 1, unknown: 2 }[a.quality.placement] - { verified: 0, declared: 1, unknown: 2 }[b.quality.placement])
    || b.priority - a.priority || lexical(b.quality.acquiredOn ?? '', a.quality.acquiredOn ?? '')
    || a.expectedWork - b.expectedWork || lexical(`${a.providerId}/${a.datasetId}`, `${b.providerId}/${b.datasetId}`));
  let choiceOccurrences = 0;
  const layers = KINDS.filter(k => request.layers.includes(k)).map(kind => {
    const candidates = datasets.filter(d => d.layers.includes(kind));
    const xs = new Set([bounds[0], bounds[2]]); const ys = new Set([bounds[1], bounds[3]]);
    for (const d of candidates) for (const b of d.coverage.bounds) if (intersects(b, bounds)) {
      xs.add(Math.max(bounds[0], b[0])); xs.add(Math.min(bounds[2], b[2]));
      ys.add(Math.max(bounds[1], b[1])); ys.add(Math.min(bounds[3], b[3]));
    }
    const x = [...xs].sort((a, b) => a - b); const y = [...ys].sort((a, b) => a - b);
    if ((x.length - 1) * (y.length - 1) > 4096) throw new RangeError('context partition budget exceeded (4096 patches)');
    const patches: ContextPlanPatch[] = []; const gaps: ContextPlanGap[] = [];
    for (let j = 0; j < y.length - 1; j++) for (let i = 0; i < x.length - 1; i++) {
      const patch: ContextBounds = [x[i], y[j], x[i + 1], y[j + 1]];
      const touching = candidates.filter(d => d.coverage.bounds.some(b => covers(b, patch)));
      const choices = touching.filter(d => exclusion(d, request) === null);
      choiceOccurrences += choices.length;
      if (choiceOccurrences > 8192) throw new RangeError('context choice budget exceeded (8192)');
      patches.push({ bounds: patch, choices });
      if (!choices.length) {
        if (!touching.length) gaps.push({ bounds: patch, reason: 'no-source' });
        for (const d of touching) gaps.push({ bounds: patch, datasetId: d.datasetId, reason: exclusion(d, request) ?? 'no-source' });
      } else {
        const first = choices[0];
        if (first.coverage.confidence !== 'verified') gaps.push({ bounds: patch, datasetId: first.datasetId, reason: first.coverage.confidence === 'hint' ? 'coverage-hint' : 'coverage-unknown' });
        if (first.release === null) gaps.push({ bounds: patch, datasetId: first.datasetId, reason: 'unversioned-source' });
      }
    }
    const status = patches.every(p => !p.choices.length) ? 'unavailable' : gaps.length ? 'partial' : 'planned';
    return { kind, status, patches, gaps } satisfies ContextLayerPlan;
  });
  return { catalogRevision: catalog.revision, bounds, layers };
}
