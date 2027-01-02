/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { UnreadRecord } from '@ifc-lite/parser';
import type { IDSFacet, IDSSpecification, IFCDataAccessor, IDSSpecificationResult } from '../types.js';
import { formatConstraint } from '../constraints/index.js';
import { unverifiableBounds } from '../facets/unverifiable-bounds.js';
import { facetPasses } from '../facets/index.js';
import { isStandaloneElementClass, unreadRecordAffectsIdsSpec } from './unread-relevance.js';

function unreadRecordBound(record: UnreadRecord): number {
  if (record.unbounded) return Infinity;
  if (typeof record.count === 'number' && Number.isFinite(record.count) && record.count >= 0) return record.count;
  if (record.entityType === null && record.expressId === null) return Infinity;
  return 1;
}

type Gap = NonNullable<IDSSpecificationResult['notEvaluated']>[number];

// Source evidence is optional. Custom and tabular accessors without STEP
// references retain ordinary missing-value semantics.
export interface SourceEvidence {
  propertyRisk(id: number): boolean;
  inspect(id: number, facet: IDSFacet, accessor: IFCDataAccessor): Gap | undefined;
  /** Refuse unreadable STEP models before evaluating any specification. */
  assertReadable?(): void;
  /** Structured unread/skipped/refused records retained from parsing. */
  unreadRecords?: readonly UnreadRecord[];
}
// Scoped accessors copy the bridge and replace only candidate enumeration.
// Its per-store property reader survives that copy and identifies the source.
// Sharing via Symbol.for preserves source evidence when `@ifc-lite/ids` and
// `@ifc-lite/ids/bridge` are loaded through separate module instances
// (e.g., `src` vs `dist` or split bundles).
const EVIDENCE_KEY = Symbol.for('ifc-lite.ids.sourceEvidence');
type EvidenceMap = WeakMap<IFCDataAccessor['getPropertySets'], SourceEvidence>;
function sharedEvidenceMap(): EvidenceMap {
  const existing = Reflect.get(globalThis, EVIDENCE_KEY);
  if (existing instanceof WeakMap) return existing as EvidenceMap;
  const created: EvidenceMap = new WeakMap();
  Reflect.set(globalThis, EVIDENCE_KEY, created);
  return created;
}
export const evidence: EvidenceMap = sharedEvidenceMap();

/** One specification, including uncertain applicability before cardinality. */
export class EvaluationGaps {
  private readonly entries = new Map<number | null, Set<string>>();
  private readonly bounds = new Map<IDSFacet, string | undefined>();
  private readonly source?: SourceEvidence;
  private uncertainCandidates = 0;
  private hasUnreadGap = false;
  private unreadCandidateBound = 0;
  definiteFailure = false;

  constructor(private readonly accessor: IFCDataAccessor) {
    this.source = evidence.get(accessor.getPropertySets);
  }

  record({ expressId, reason }: Gap): void {
    let reasons = this.entries.get(expressId);
    if (!reasons) this.entries.set(expressId, reasons = new Set());
    reasons.add(reason);
  }

  restriction(facet: IDSFacet): string | undefined {
    if (!this.bounds.has(facet)) {
      const bad = unverifiableBounds(facet);
      this.bounds.set(facet, bad && `Cannot verify ${formatConstraint(bad)}`);
    }
    return this.bounds.get(facet);
  }

  inspect(id: number, facet: IDSFacet): Gap | undefined {
    const reason = this.restriction(facet);
    if (reason) return { expressId: id, reason };
    return this.source?.inspect(id, facet, this.accessor);
  }

  matches(id: number, facets: readonly IDSFacet[]): boolean {
    let pending: Gap[] | undefined;
    for (const facet of facets) {
      const gap = this.inspect(id, facet);
      if (gap) (pending ??= []).push(gap);
      // A definite non-match excludes the candidate regardless of other gaps.
      else if (!facetPasses(facet, id, this.accessor)) return false;
    }
    if (!pending) return true;
    for (const gap of pending) this.record(gap);
    this.uncertainCandidates++;
    return false;
  }

  applyUnreadRecords(spec: IDSSpecification): void {
    const unread = this.source?.unreadRecords;
    if (!unread?.length) return;
    const schemaVersion = this.accessor.getSchemaVersion?.();
    const hasPartOfApplicability = spec.applicability.facets.some((facet) => facet.type === 'partOf');
    for (const rec of unread) {
      if (unreadRecordAffectsIdsSpec(rec, spec, schemaVersion)) {
        this.record({ expressId: rec.expressId, reason: rec.reason });
        this.hasUnreadGap = true;
        // Auxiliary/unknown records or transitive partOf links can make an
        // arbitrary number of existing entities match applicability.
        const bound = !rec.entityType || !isStandaloneElementClass(rec.entityType) || hasPartOfApplicability
          ? Infinity
          : unreadRecordBound(rec);
        this.unreadCandidateBound += bound;
      }
    }
  }

  finish(result: IDSSpecificationResult): IDSSpecificationResult {
    // A malformed selector cannot be certified by an empty index lookup.
    if (!this.uncertainCandidates && result.applicableCount === 0) {
      let addedRestriction = false;
      for (const facet of result.specification.applicability.facets) {
        const reason = this.restriction(facet);
        if (reason) {
          this.record({ expressId: null, reason });
          addedRestriction = true;
        }
      }
      if (addedRestriction) result.cardinalityResult = undefined;
    }
    if (!this.entries.size) return result;
    const notEvaluated: Gap[] = [];
    for (const [expressId, reasons] of this.entries) {
      for (const reason of reasons) notEvaluated.push({ expressId, reason });
    }
    const cardinality = result.cardinalityResult;
    // A lower bound may still be satisfied only if unknown candidates plus the
    // bounded/unbounded unread candidates can reach `minExpected`. An exceeded
    // upper bound is always proven because unread records can only add matches.
    const maxAdditional = this.uncertainCandidates + this.unreadCandidateBound;
    const exceededMax = cardinality?.passed === false &&
      cardinality.maxExpected !== undefined &&
      cardinality.maxExpected !== 'unbounded' &&
      result.applicableCount > cardinality.maxExpected;
    const missedMin = cardinality?.passed === false &&
      result.applicableCount < (cardinality.minExpected ?? 0);
    const definiteCardinality = cardinality?.passed === false && (
      exceededMax ||
      (missedMin && result.applicableCount + maxAdditional < (cardinality.minExpected ?? 0)) ||
      (!exceededMax && !missedMin)
    );
    const failed = this.definiteFailure || definiteCardinality;
    return {
      ...result, status: 'fail', notEvaluated,
      passRate: result.passRate === 100 ? 0 : result.passRate,
      cardinalityResult: (this.uncertainCandidates || this.hasUnreadGap) && !definiteCardinality ? undefined : cardinality,
      // A definite failure takes precedence. Keep the affected elements in both cases.
      ...(!failed && { error: `Specification could not be checked. ${notEvaluated[0].reason}` }),
    };
  }
}
