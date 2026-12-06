/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The host's clash rules (`ViewerRuntimeConfig.clash`, e.g. a coordination
 * round's matrix) in the clash panel: each rule with its models, tolerance and
 * severity, selected as the host set it, and one button that runs the selection.
 */

import { ListChecks } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useTranslation } from '@/i18n';
import { formatLocaleList, formatLocaleNumber } from '@/i18n/intlFormat';
import type { HostClashRule, HostClashSide } from '@/lib/clash/host-rules';
import { useViewerStore } from '@/store';
import { SEVERITY } from './severity';

/**
 * Nothing without host rules. Reads them from the store; `run` is the clash panel's own runner, so the panel's
 * cancel and its later runs reach a run started here (useClash keeps the run in per-instance refs). `running` and
 * `shapeOnlyReason` are the panel's, so this button is disabled exactly when its other run buttons are.
 */
export function ClashHostRules({ run, running, shapeOnlyReason }: {
  run: () => Promise<void>;
  running: boolean;
  shapeOnlyReason: string | undefined;
}) {
  const rules = useViewerStore((s) => s.clashHostRules);
  const onToggle = useViewerStore((s) => s.setClashHostRuleEnabled);
  const { t, locale } = useTranslation();
  // Model names only, each slot once, so the panel re-renders when one changes and not on other model updates.
  const slotIds = [...new Set((rules?.rules ?? []).flatMap((rule) => [...rule.a.slots, ...(rule.b?.slots ?? [])]))];
  const names = useViewerStore(useShallow((s) => slotIds.map((slot) => s.models.get(slot)?.name ?? slot)));
  if (!rules) return null;
  const nameBySlot = new Map(slotIds.map((slot, i) => [slot, names[i]]));
  const nameOf = (slot: string) => nameBySlot.get(slot) ?? slot;
  const sideText = (side: HostClashSide) =>
    side.slots.length ? formatLocaleList(locale, side.slots.map(nameOf)) : t('clashPanel.hostRules.noModel');
  // Below 1 mm two significant digits, so a fine band (0.004 mm) does not read as 0 mm.
  const mm = (metres: number) =>
    formatLocaleNumber(locale, metres * 1000, metres < 0.001 ? { maximumSignificantDigits: 2 } : { maximumFractionDigits: 1 });
  // A clearance rule's touch band is shown too when it has one, so the rule reads as it runs.
  const distances = ({ clearance, tolerance }: HostClashRule) => [
    clearance !== null && t('clashPanel.hostRules.clearance', { mm: mm(clearance) }),
    (clearance === null || tolerance > 0) && t('clashPanel.hostRules.tolerance', { mm: mm(tolerance) }),
  ].filter(Boolean).join(' · ');
  const selected = rules.rules.filter((rule) => rule.enabled).length;
  const title = t('clashPanel.hostRules.title', { name: rules.name });
  return (
    <section className="space-y-2 rounded-md border border-border p-2" aria-label={title} data-clash-host-rules>
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-xs font-medium">{title}</h3>
        <span className="text-2xs text-muted-foreground">{t('clashPanel.hostRules.selected', { selected, total: rules.rules.length })}</span>
      </div>
      <p className="text-2xs text-muted-foreground">{t('clashPanel.hostRules.intro')}</p>
      <ul className="space-y-1">
        {rules.rules.map((rule) => (
          <li key={rule.id}>
            <Checkbox
              checked={rule.enabled}
              onCheckedChange={(enabled) => onToggle(rule.id, enabled)}
              label={
                <span className="flex items-center gap-1.5">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: SEVERITY[rule.severity].color }} aria-hidden="true" />
                  <span className="truncate">{rule.name}</span>
                </span>
              }
              description={
                <>
                  {/* In words as well as the dot's colour, so severity does not rest on colour alone. */}
                  {t(SEVERITY[rule.severity].labelKey)}
                  {' · '}
                  {rule.b
                    ? t('clashPanel.hostRules.sides', { a: sideText(rule.a), b: sideText(rule.b) })
                    : t('clashPanel.hostRules.self', { a: sideText(rule.a) })}
                  {' · '}
                  {distances(rule)}
                </>
              }
            />
          </li>
        ))}
      </ul>
      <Button className="h-8 w-full" disabled={running || shapeOnlyReason !== undefined || selected === 0} onClick={() => void run()} title={shapeOnlyReason ?? t('clashPanel.hostRules.runTooltip')}>
        <ListChecks className="mr-1.5 h-4 w-4" aria-hidden="true" />
        {t('clashPanel.hostRules.run')}
      </Button>
    </section>
  );
}
