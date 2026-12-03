/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The host's clash rules (`ViewerRuntimeConfig.clash`, e.g. a coordination
 * round's matrix) in the clash panel: each rule with its models, tolerance and
 * severity, selected as the host set it, and one button that runs the selection.
 */

import { ListChecks } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { formatLocaleList, formatLocaleNumber } from '@/i18n/intlFormat';
import type { HostClashRules, HostClashSide } from '@/lib/clash/host-rules';
import { useViewerStore } from '@/store';
import type { ClashSeverity } from '@ifc-lite/clash';

interface Props {
  rules: HostClashRules;
  severityColor: Record<ClashSeverity, string>;
  disabled: boolean;
  disabledReason?: string;
  onToggle: (id: string, enabled: boolean) => void;
  onRun: () => void;
}

export function ClashHostRules({ rules, severityColor, disabled, disabledReason, onToggle, onRun }: Props) {
  const { t, locale } = useTranslation();
  const models = useViewerStore((s) => s.models);
  const sideText = (side: HostClashSide) =>
    side.slots.length ? formatLocaleList(locale, side.slots.map((slot) => models.get(slot)?.name ?? slot)) : t('clashPanel.hostRules.noModel');
  const mm = (metres: number) => formatLocaleNumber(locale, metres * 1000, { maximumFractionDigits: 1 });
  const selected = rules.rules.filter((rule) => rule.enabled).length;
  return (
    <section className="space-y-2 rounded-md border border-border p-2" aria-label={t('clashPanel.hostRules.title', { name: rules.name })} data-clash-host-rules>
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-xs font-medium">{t('clashPanel.hostRules.title', { name: rules.name })}</h3>
        <span className="text-2xs text-muted-foreground">{t('clashPanel.hostRules.selected', { selected, total: rules.rules.length })}</span>
      </div>
      <p className="text-2xs text-muted-foreground">{t('clashPanel.hostRules.intro')}</p>
      <ul className="space-y-1">
        {rules.rules.map((rule) => (
          <li key={rule.id}>
            <label className="flex items-start gap-2 text-xs">
              <input type="checkbox" className="mt-0.5" checked={rule.enabled} onChange={(e) => onToggle(rule.id, e.target.checked)} />
              <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: severityColor[rule.severity] }} aria-hidden="true" />
              <span className="min-w-0">
                <span className="block truncate">{rule.name}</span>
                <span className="block text-2xs text-muted-foreground">
                  {rule.b
                    ? t('clashPanel.hostRules.sides', { a: sideText(rule.a), b: sideText(rule.b) })
                    : t('clashPanel.hostRules.self', { a: sideText(rule.a) })}
                  {' · '}
                  {rule.mode === 'clearance' && rule.clearance !== null
                    ? t('clashPanel.hostRules.clearance', { mm: mm(rule.clearance) })
                    : t('clashPanel.hostRules.tolerance', { mm: mm(rule.tolerance) })}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <Button className="h-8 w-full" disabled={disabled || selected === 0} onClick={onRun} title={disabledReason ?? t('clashPanel.hostRules.runTooltip')}>
        <ListChecks className="mr-1.5 h-4 w-4" aria-hidden="true" />
        {t('clashPanel.hostRules.run')}
      </Button>
    </section>
  );
}
