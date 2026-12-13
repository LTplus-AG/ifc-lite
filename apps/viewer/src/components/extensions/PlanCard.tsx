/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `PlanCard` — render an AuthoringPlan with edit affordances.
 *
 * The plan-before-code UX: the AI proposes a structured plan; the user
 * trims contributions, prunes capabilities, edits the summary, then
 * approves. After approval, the chat panel routes through the actual
 * bundle synthesis (a follow-up that consumes this card's `onApprove`).
 *
 * Spec: docs/architecture/ai-customization/04-ai-authoring.md §4.
 */

import { useMemo, useState } from 'react';
import { useChanged } from '@/hooks/useChanged';
import { Check, ChevronRight, ShieldAlert, X, ShieldCheck } from 'lucide-react';
import {
  computeRisks,
  overallTier,
  parseCapability,
  type AuthoringPlan,
  type CapabilityRisk,
  type RiskTier,
} from '@ifc-lite/extensions';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/utils';
import { localizeCapabilityRisk, localizeRiskTier } from './localized-capability-risk';

interface PlanCardProps {
  /** The plan to show. Editable copy is stored in component state. */
  plan: AuthoringPlan;
  /** Called when the user confirms the (possibly edited) plan. */
  onApprove(plan: AuthoringPlan): void;
  /** Called when the user cancels / dismisses. */
  onCancel(): void;
  /** Hide the inline edit fields. Useful for read-only review of past plans. */
  readOnly?: boolean;
}

export function PlanCard({ plan, onApprove, onCancel, readOnly }: PlanCardProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<AuthoringPlan>(plan);
  if (useChanged([plan])) setDraft(plan);
  const risks = useMemo<CapabilityRisk[]>(() => {
    const parsed = plan.capabilities
      .map((raw) => parseCapability(raw))
      .filter((r): r is { ok: true; value: ReturnType<typeof parseCapability> extends { ok: true; value: infer V } ? V : never } => r.ok)
      .map((r) => r.value);
    return computeRisks(parsed);
  }, [plan.capabilities]);
  const selectedRisks = useMemo(
    () => risks.filter((risk) => draft.capabilities.includes(risk.capability.raw)),
    [risks, draft.capabilities],
  );
  const overall = overallTier(selectedRisks);

  const toggleCapability = (raw: string) => {
    setDraft((p) => ({
      ...p,
      capabilities: p.capabilities.includes(raw)
        ? p.capabilities.filter((c) => c !== raw)
        : [...p.capabilities, raw],
    }));
  };

  const removeContribution = (idx: number) => {
    setDraft((p) => ({
      ...p,
      contributions: p.contributions.filter((_, i) => i !== idx),
    }));
  };

  return (
    <div className={cn(
      'rounded-lg border bg-card p-4 space-y-3',
      overall === 'red' && 'border-destructive/50',
      overall === 'yellow' && 'border-warn-border',
    )}>
      <div className="flex items-start gap-2">
        <div className={cn(
          'mt-1 p-1.5 rounded-md',
          overall === 'red' ? 'bg-destructive/20 text-destructive' : overall === 'yellow' ? 'bg-muted text-warn' : 'bg-primary/20 text-primary',
        )}>
          {overall === 'red' ? <ShieldAlert className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4" />}
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-xs uppercase tracking-wide font-semibold text-muted-foreground">
            {t('extensionsPanels.planCard.heading')}
          </div>
          {readOnly ? (
            <div className="text-sm font-medium">{draft.summary}</div>
          ) : (
            <Input
              value={draft.summary}
              onChange={(e) => setDraft((p) => ({ ...p, summary: e.target.value }))}
              className="mt-1 text-sm font-medium"
              aria-label={t('extensionsPanels.planCard.summaryAriaLabel')}
            />
          )}
        </div>
      </div>

      <p className="text-xs text-muted-foreground leading-relaxed">{draft.rationale}</p>

      <div className="space-y-1.5">
        <Label className="text-2xs uppercase tracking-wide">{t('extensionsPanels.planCard.contributionsLabel')}</Label>
        {draft.contributions.length === 0 ? (
          <div className="text-xs text-muted-foreground italic">{t('extensionsPanels.planCard.noContributions')}</div>
        ) : (
          <ul className="space-y-1">
            {draft.contributions.map((c, i) => (
              <li key={i} className="flex items-center gap-2 text-xs rounded-md border bg-muted/30 px-2 py-1.5">
                <ChevronRight className="h-3 w-3 text-muted-foreground shrink-0" />
                <span className="font-mono uppercase text-2xs text-muted-foreground shrink-0">{c.kind}</span>
                <span className="flex-1 min-w-0 truncate">{c.label}</span>
                {c.slot && (
                  <code className="text-2xs text-muted-foreground font-mono">{c.slot}</code>
                )}
                {!readOnly && (
                  <IconButton
                    label={t('extensionsPanels.planCard.removeContributionAriaLabel', { index: i })}
                    size="icon-xs"
                    onClick={() => removeContribution(i)}
                  >
                    <X className="h-3 w-3" />
                  </IconButton>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-1.5">
        <Label className="text-2xs uppercase tracking-wide">{t('extensionsPanels.planCard.capabilitiesLabel')}</Label>
        {plan.capabilities.length === 0 ? (
          <div className="text-xs text-muted-foreground italic">{t('extensionsPanels.planCard.noCapabilitiesRequested')}</div>
        ) : (
          <ul className="space-y-1">
            {risks.map((risk) => (
              <li
                key={risk.capability.raw}
                className="flex items-start gap-2 text-xs rounded-md border bg-muted/30 px-2 py-1.5"
              >
                {!readOnly && (
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={draft.capabilities.includes(risk.capability.raw)}
                    onChange={() => toggleCapability(risk.capability.raw)}
                    aria-label={t('extensionsPanels.planCard.toggleCapabilityAriaLabel', { raw: risk.capability.raw })}
                  />
                )}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <code className="font-mono text-2xs">{risk.capability.raw}</code>
                    <RiskBadge tier={risk.tier} />
                  </div>
                  <div className="mt-0.5 text-2xs text-muted-foreground">
                    {localizeCapabilityRisk(risk, t)}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-1.5">
        <Label className="text-2xs uppercase tracking-wide">{t('extensionsPanels.planCard.triggersLabel')}</Label>
        <div className="flex flex-wrap gap-1">
          {draft.triggers.map((trigger) => (
            <code key={trigger} className="text-2xs font-mono rounded bg-muted px-1.5 py-0.5">{trigger}</code>
          ))}
        </div>
      </div>

      {draft.tests.length > 0 && (
        <div className="space-y-1.5">
          <Label className="text-2xs uppercase tracking-wide">{t('extensionsPanels.planCard.testsLabel')}</Label>
          <ul className="space-y-1">
            {draft.tests.map((test, i) => (
              <li key={i} className="text-xs rounded-md border bg-muted/30 px-2 py-1.5">
                <div className="font-medium">{test.name}</div>
                <div className="text-2xs text-muted-foreground">
                  {t('extensionsPanels.planCard.fixtureLabel')} <code className="font-mono">{test.fixture}</code>
                </div>
                <div className="text-2xs text-muted-foreground italic mt-0.5">
                  {test.assertionSummary}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {draft.notes && (
        <div className="text-2xs text-muted-foreground italic border-l-2 border-muted pl-2">
          {draft.notes}
        </div>
      )}

      {!readOnly && (
        <div className="flex items-center justify-end gap-2 pt-1">
          <Button variant="ghost" size="sm" onClick={onCancel}>
            <X className="mr-1 h-3.5 w-3.5" />
            {t('common.cancel')}
          </Button>
          <Button size="sm" onClick={() => onApprove(draft)} disabled={draft.summary.trim().length === 0}>
            <Check className="mr-1 h-3.5 w-3.5" />
            {t('extensionsPanels.planCard.authorItButton')}
          </Button>
        </div>
      )}
    </div>
  );
}

function RiskBadge({ tier }: { tier: RiskTier }) {
  const { t } = useTranslation();
  return (
    <span className={cn(
      'inline-flex items-center rounded-full px-1.5 py-0.5 text-2xs font-medium uppercase tracking-wide',
      tier === 'red' && 'bg-destructive/20 text-destructive',
      tier === 'yellow' && 'bg-muted text-warn',
      tier === 'green' && 'bg-muted text-ok',
    )}>
      {localizeRiskTier(tier, t)}
    </span>
  );
}
