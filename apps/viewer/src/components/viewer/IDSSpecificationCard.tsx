/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo, useState } from 'react';
import { Building2, ChevronDown, ChevronRight, Wrench } from 'lucide-react';
import type { EntityResult, SpecificationResult, SetResult } from '@ifc-lite/ids';
import { PlainButton } from '@/components/ui/plain-button';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Separator } from '@/components/ui/separator';
import { groupRequirementResults, computeCheckStats } from '@/hooks/ids/idsRequirementGrouping';
import { isUnmatchedSpecification } from '@/lib/validation/report-summary';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { EntityResultRow, RequirementGroupRow, SetResultRow } from './IDSResultRows';
import { PassRateBar, StatusIcon } from './IDSPanelStatus';
import { AnalysisResultList } from './analysis/AnalysisResultList';

interface SpecificationCardProps {
  result: SpecificationResult;
  isActive: boolean;
  onSelect: () => void;
  onEntityClick: (modelId: string, expressId: number) => void;
  filterMode: 'all' | 'failed' | 'passed';
  onIsolateSet: (members: SetResult['members']) => void;
  /** IDS-only (#3929 auto-correct); absent/false hides the action entirely —
   *  a rule-set spec has no correctable IDS facet to write through. */
  onCorrect?: () => void;
  correctable?: boolean;
  /** Use individual requirement outcomes for IDS percentages (#8065). */
  isIDS?: boolean;
  /** IDS evaluates one model. Applicability gaps can have no entity result. */
  modelId?: string;
}

function entityKey(entity: EntityResult): string {
  return `${entity.modelId}:${entity.expressId}`;
}

function EntityResultsList({ entities, onEntityClick }: {
  entities: EntityResult[];
  onEntityClick: (modelId: string, expressId: number) => void;
}) {
  const [expandedEntities, setExpandedEntities] = useState<Set<string>>(() => new Set());
  return (
    <AnalysisResultList
      data-ids-entity-results
      className="max-h-64"
      rowClassName="border-b border-border/60"
      items={entities}
      getKey={entityKey}
      estimateSize={() => 60}
      overscan={5}
      renderRow={(entity) => {
        const key = entityKey(entity);
        return (
          <EntityResultRow
            entity={entity}
            onClick={() => onEntityClick(entity.modelId, entity.expressId)}
            detailsOpen={expandedEntities.has(key)}
            onToggleDetails={() => setExpandedEntities((current) => {
              const next = new Set(current);
              if (next.has(key)) next.delete(key);
              else next.add(key);
              return next;
            })}
          />
        );
      }}
    />
  );
}

const NO_SET_RESULTS: SetResult[] = [];

export function SpecificationCard({
  result,
  isActive,
  onSelect,
  onEntityClick,
  filterMode,
  onIsolateSet,
  onCorrect,
  correctable = false,
  isIDS = false,
  modelId,
}: SpecificationCardProps) {
  const { t, locale } = useTranslation();
  const [isExpanded, setIsExpanded] = useState(false);

  // Filter entity results based on mode
  const filteredEntities = useMemo(() => {
    if (filterMode === 'all') return result.entityResults;
    return result.entityResults.filter((e) =>
      filterMode === 'failed' ? !e.passed : e.passed
    );
  }, [result.entityResults, filterMode]);

  // Regroup this specification's entity results by requirement ("check")
  // rather than by entity. A specification can carry several requirements
  // (fire rating, certificate ref, width, ...) — grouping first (before any
  // status filtering) keeps the per-requirement counts aligned across
  // entities; see idsRequirementGrouping.ts for why that ordering matters.
  const requirementGroups = useMemo(
    () => groupRequirementResults(result.entityResults),
    [result.entityResults]
  );
  const checkStats = useMemo(
    () => computeCheckStats(result.entityResults),
    [result.entityResults]
  );
  const filteredRequirementGroups = useMemo(() => {
    if (filterMode === 'all') return requirementGroups;
    return requirementGroups.filter((g) =>
      filterMode === 'failed' ? g.failedCount > 0 : g.passedCount > 0
    );
  }, [requirementGroups, filterMode]);
  const applicableChecks = checkStats.passedChecks + checkStats.failedChecks;
  const gaps = isIDS ? result.notEvaluated : undefined;
  const incomplete = !!gaps?.length && !!result.error;
  const notChecked = isIDS && !gaps?.length && isUnmatchedSpecification(result.applicableCount, result.error);
  // Only use retained checks when all entities are present. Partial reports
  // must not silently turn a failures-only sample into the overall rate.
  const checkRateAvailable = isIDS && result.error === undefined && result.entityResults.length === result.applicableCount && applicableChecks > 0;
  const displayRate = notChecked ? 0 : checkRateAvailable ? checkStats.checkPassRate : result.passRate;

  // #5138: set-level (uniqueness/aggregate) results — never populated by
  // IDS, so this section only ever renders for a rule-set report.
  const setResults = result.setResults ?? NO_SET_RESULTS;
  const duplicateGroupCount = setResults.filter((s) => s.kind === 'duplicate' && !s.passed).length;
  const failedAggregateCount = setResults.filter((s) => s.kind === 'aggregate' && !s.passed).length;
  // The toolbar's failed/passed filter applies to set rows exactly as it
  // does to entity rows (review PRRT_kwDOQ3UF-86kc6tJ /
  // PRRT_kwDOQ3UF-86kdJDs): unfiltered, a rules report with mixed set
  // outcomes showed every set row regardless of the active filter.
  const filteredSetResults = useMemo(() => {
    if (filterMode === 'all') return setResults;
    return setResults.filter((s) => (filterMode === 'failed' ? !s.passed : s.passed));
  }, [setResults, filterMode]);

  const hasCorrectable = !gaps?.length && correctable && result.failedCount > 0;

  return (
    <Collapsible open={isExpanded} onOpenChange={setIsExpanded}>
      <div
        className={cn(
          'rounded-lg border transition-colors',
          isActive ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/50'
        )}
      >
        {/* Specification Header. The "Correct" action is a real interactive
            control, so it lives OUTSIDE the collapse-toggle <button> as a
            sibling rather than nested inside it (a <button> inside a
            <button> is invalid HTML and breaks click targeting). */}
        <div className="flex items-start gap-2 p-3">
          <CollapsibleTrigger asChild>
            <PlainButton className="flex-1 min-w-0 flex items-start gap-2 text-left" onClick={onSelect}>
              {isExpanded ? (
                <ChevronDown className="h-4 w-4 mt-0.5 shrink-0" />
              ) : (
                <ChevronRight className="h-4 w-4 mt-0.5 shrink-0" />
              )}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  {!incomplete && <StatusIcon status={result.status} />}
                  <span className="font-medium text-sm truncate">
                    {result.specification.name}
                  </span>
                </div>
                {result.specification.description && (
                  <p className="text-xs text-muted-foreground line-clamp-2 mb-2">
                    {result.specification.description}
                  </p>
                )}
                {incomplete && <div className="text-xs text-muted-foreground">
                  <span className="font-medium">{t('idsPanel.status.couldNotCheck')}</span>
                  <p className="mt-1 break-words">{gaps[0]?.reason}</p>
                </div>}
                {!incomplete && <>
                <div className="flex items-center gap-4 text-xs text-muted-foreground">
                  <span className="flex items-center gap-1">
                    <Building2 className="h-3 w-3" />
                    {t('idsPanel.entities', { count: result.applicableCount, countDisplay: formatLocaleNumber(locale, result.applicableCount) })}
                  </span>
                  <span className="text-ok">{t('idsPanel.passedCount', {
                    count: result.passedCount,
                    countDisplay: formatLocaleNumber(locale, result.passedCount),
                  })}</span>
                  <span className="text-danger">{t('idsPanel.failedCount', {
                    count: result.failedCount,
                    countDisplay: formatLocaleNumber(locale, result.failedCount),
                  })}</span>
                </div>
                <div className="mt-2">
                  <PassRateBar passRate={displayRate} />
                  {notChecked && <span className="text-xs text-muted-foreground">{t('manualValidation.verdict.unanswered')}</span>}
                </div>
                {isIDS && result.error !== undefined && <p className="mt-1 text-xs text-danger">{result.error}</p>}
                {isIDS && result.cardinalityResult?.passed === false && (
                  <p className="mt-1 text-xs text-danger">{result.cardinalityResult.message}</p>
                )}
                {/* The breakdown names the units used by the IDS percentage. */}
                {applicableChecks > 0 && (
                  <div className="mt-1 text-xs text-muted-foreground">
                    {t(requirementGroups.length > 1 ? 'idsPanel.checksPassedAcross' : 'idsPanel.checksPassed', {
                      passed: formatLocaleNumber(locale, checkStats.passedChecks),
                      total: formatLocaleNumber(locale, applicableChecks),
                      rate: formatLocaleNumber(locale, checkStats.checkPassRate / 100, { style: 'percent', maximumFractionDigits: 2 }),
                      count: requirementGroups.length,
                      requirements: formatLocaleNumber(locale, requirementGroups.length),
                    })}
                  </div>
                )}
                {/* #5138: set-level (uniqueness/aggregate) failures — never
                    populated by IDS, so this line only appears for a
                    rule-set report that has one of these requirement kinds. */}
                {(duplicateGroupCount > 0 || failedAggregateCount > 0) && (
                  <div className="mt-1 text-xs text-danger">
                    {duplicateGroupCount > 0 && t('validationPanel.setResult.duplicateGroupsSummary', {
                      count: duplicateGroupCount,
                      countDisplay: formatLocaleNumber(locale, duplicateGroupCount),
                    })}
                    {duplicateGroupCount > 0 && failedAggregateCount > 0 && ' · '}
                    {failedAggregateCount > 0 && t('validationPanel.setResult.aggregateFailuresSummary', {
                      count: failedAggregateCount,
                      countDisplay: formatLocaleNumber(locale, failedAggregateCount),
                    })}
                  </div>
                )}
                </>}
              </div>
            </PlainButton>
          </CollapsibleTrigger>
          {hasCorrectable && onCorrect && (
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2 shrink-0"
              onClick={onCorrect}
            >
              <Wrench className="h-3.5 w-3.5 mr-1" />
              {t('idsPanel.correct')}
            </Button>
          )}
        </div>

        {!!gaps?.length && (
          <CollapsibleContent>
            <Separator />
            <div className="px-3 pt-2 text-xs font-medium text-muted-foreground">{t('idsPanel.status.couldNotCheck')}</div>
            <AnalysisResultList
              className="max-h-64 text-xs text-muted-foreground"
              items={gaps}
              estimateSize={() => 48}
              getKey={(gap, i) => `${gap.expressId}:${i}`}
              renderRow={({ expressId, reason }) => expressId === null || modelId === undefined
                ? <p className="px-3 py-2 break-words">{reason}</p>
                : <PlainButton className="block w-full px-3 py-2 text-left break-words hover:bg-muted"
                    onClick={() => onEntityClick(modelId, expressId)}>#{expressId} · {reason}</PlainButton>}
            />
          </CollapsibleContent>
        )}

        {!incomplete && <>
        {/* Requirement Breakdown */}
        <CollapsibleContent>
          <Separator />
          <div className="p-2 space-y-1">
            {filteredRequirementGroups.length === 0 ? (
              <div className="p-3 text-sm text-muted-foreground text-center">
                {t(filterMode === 'failed' ? 'idsPanel.noFailedRequirements' : filterMode === 'passed' ? 'idsPanel.noPassedRequirements' : 'idsPanel.noRequirements')}
              </div>
            ) : (
              filteredRequirementGroups.map((group) => (
                <RequirementGroupRow key={group.key} group={group} onEntityClick={onEntityClick} />
              ))
            )}
          </div>
        </CollapsibleContent>

        {/* Set Results (#5138: uniqueness/aggregate groups) — above the
            entity rows, since a SetResult describes a GROUP, not one entity. */}
        {filteredSetResults.length > 0 && (
          <CollapsibleContent>
            <Separator />
            <div className="p-2 pt-1 text-xs font-medium text-muted-foreground">{t('validationPanel.setResult.heading')}</div>
            <div className="p-2 pt-0 space-y-1">
              {filteredSetResults.map((set, idx) => (
                <SetResultRow key={`${set.kind}:${set.label}:${idx}`} result={set} onIsolate={onIsolateSet} />
              ))}
              {result.setResultsTruncated && (
                <div className="p-1 text-xs text-muted-foreground text-center">
                  {t('validationPanel.setResult.truncated')}
                </div>
              )}
            </div>
          </CollapsibleContent>
        )}

        {/* Entity Results */}
        <CollapsibleContent>
          <Separator />
          <div className="p-2 pt-1 text-xs font-medium text-muted-foreground">{t('idsPanel.byEntity')}</div>
          {filteredEntities.length === 0 ? (
            <div className="p-3 text-sm text-muted-foreground text-center">
              {t(filterMode === 'failed' ? 'idsPanel.noFailedEntities' : filterMode === 'passed' ? 'idsPanel.noPassedEntities' : 'idsPanel.noEntities')}
            </div>
          ) : (
            <EntityResultsList entities={filteredEntities} onEntityClick={onEntityClick} />
          )}
        </CollapsibleContent>
        </>}
      </div>
    </Collapsible>
  );
}
