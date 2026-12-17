/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Button } from '@/components/ui/button';
import type { ClashSeverity } from '@ifc-lite/clash';
import { useTranslation, type TranslationKey } from '@/i18n';
import { ClashGroupStorage } from './ClashGroupStorage';
import { ClashHostSubmitButton } from './clash/ClashHostSubmitButton';

export type ClashResultView = 'pairs' | 'issues' | 'groups';

const ORDER: ClashSeverity[] = ['critical', 'major', 'minor', 'info'];
const SEVERITY: Record<ClashSeverity, { labelKey: TranslationKey; color: string }> = {
  critical: { labelKey: 'clashGroups.severity.critical', color: '#f7768e' },
  major: { labelKey: 'clashGroups.severity.major', color: '#ff9e64' },
  minor: { labelKey: 'clashGroups.severity.minor', color: '#e0af68' },
  info: { labelKey: 'clashGroups.severity.info', color: '#7aa2f7' },
};
const ZERO_BY_SEVERITY: Record<ClashSeverity, number> = { critical: 0, major: 0, minor: 0, info: 0 };

interface ClashResultSummaryProps {
  total: number;
  shown: number;
  issueCount: number;
  manualGroupCount: number;
  resultView: ClashResultView;
  effectiveView: ClashResultView;
  setResultView: (view: ClashResultView) => void;
  clusterEpsilon: number;
  groupsAvailable: boolean;
  duplicateSetView: boolean;
  bySeverity?: Record<ClashSeverity, number>;
}

export function ClashResultSummary({
  total,
  shown,
  issueCount,
  manualGroupCount,
  effectiveView,
  setResultView,
  clusterEpsilon,
  groupsAvailable,
  duplicateSetView,
  bySeverity = ZERO_BY_SEVERITY,
}: ClashResultSummaryProps) {
  const { t } = useTranslation();
  const count = effectiveView === 'issues' ? issueCount : effectiveView === 'groups' ? manualGroupCount : total;
  const issues = t('clashGroups.issueCount', { count: issueCount });
  const pairs = t('clashGroups.pairCount', { count: total });
  const clashes = t('clashGroups.clashCount', { count: total });
  const description = effectiveView === 'issues'
    ? t('clashGroups.issuePairs', { issues, pairs })
    : effectiveView === 'groups'
      ? t('clashGroups.groupPairs', { groups: t('clashGroups.groupCount', { count: manualGroupCount }), pairs })
      : t(shown < total
        ? (groupsAvailable && !duplicateSetView ? 'clashGroups.clashSummaryShownIssues' : 'clashGroups.clashSummaryShown')
        : (groupsAvailable && !duplicateSetView ? 'clashGroups.clashSummaryIssues' : 'clashGroups.clashSummary'),
      { clashes, shown, issues });
  return (
    <>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
      {total > 0 && (
        <div className="inline-flex overflow-hidden rounded-md border border-border text-2xs" title={t('clashGroups.viewTitle', { distance: clusterEpsilon })}>
          {(['pairs', 'issues', 'groups'] as const).filter((view) => !duplicateSetView || view !== 'issues').map((view) => (
            <Button
              key={view}
              type="button"
              variant="toggle"
              aria-pressed={effectiveView === view}
              onClick={() => setResultView(view)}
              disabled={view === 'issues' && !groupsAvailable}
              className="h-auto rounded-none px-2 py-0.5 text-2xs font-normal"
            >
              {t(`clashGroups.view.${view}`)}
            </Button>
          ))}
        </div>
      )}
      <div className="flex items-baseline gap-1.5">
        <span className="text-lg font-semibold tabular-nums">{count}</span>
        <span className="text-xs text-muted-foreground">{description}</span>
      </div>
      </div>
      {/* Any result, a clean run too: a host that files runs needs the clean ones as well. */}
      <ClashHostSubmitButton />
      {total > 0 && (
        <>
          <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
            {ORDER.map((severity) => bySeverity[severity] > 0 ? (
              <div key={severity} style={{ width: `${(bySeverity[severity] / total) * 100}%`, background: SEVERITY[severity].color }} />
            ) : null)}
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-2xs">
            {ORDER.filter((severity) => bySeverity[severity] > 0).map((severity) => (
              <span key={severity} className="inline-flex items-center gap-1 text-muted-foreground">
                <span className="h-2 w-2 rounded-full" style={{ background: SEVERITY[severity].color }} />
                {t(SEVERITY[severity].labelKey)} {bySeverity[severity]}
              </span>
            ))}
          </div>
        </>
      )}
      {effectiveView === 'groups' && <ClashGroupStorage />}
    </>
  );
}
