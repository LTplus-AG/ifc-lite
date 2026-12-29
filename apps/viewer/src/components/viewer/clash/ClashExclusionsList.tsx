/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The user's own exclusions: what is hidden, how much, and how to undo it.
 * Always reachable while any rule exists — a suppression the user cannot see
 * is indistinguishable from a detector that missed something. Shown inside the
 * panel's "Excluded" section so the list does not take height from the results.
 */

import { X } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useTranslation, type TranslationKey } from '@/i18n';
import type { ClashExclusionKind, ClashExclusionRule } from '@/lib/clash/exclusions';

const EXCLUSION_KIND_LABEL_KEY: Record<ClashExclusionKind, TranslationKey> = {
  typeAny: 'clashPanel.excluded.kindAny',
  typePair: 'clashPanel.excluded.kindType',
  elementPair: 'clashPanel.excluded.kindPair',
};

interface ClashExclusionsListProps {
  exclusions: readonly ClashExclusionRule[];
  suppressedCount: number;
  countOf: (rule: ClashExclusionRule) => number;
  onSetEnabled: (id: string, enabled: boolean) => void;
  onRemove: (id: string) => void;
  onClearAll: () => void;
}

export function ClashExclusionsList({ exclusions, suppressedCount, countOf, onSetEnabled, onRemove, onClearAll }: ClashExclusionsListProps) {
  const { t } = useTranslation();
  return (
    <div className="border-b border-border bg-muted/20 px-3 py-1.5 text-2xs">
      <div className="flex items-center gap-1.5">
        <span className="text-muted-foreground">
          {t('clashPanel.excluded.summary', { count: exclusions.length })}
          {suppressedCount > 0 && t('clashPanel.excluded.hiddenSuffix', { count: suppressedCount })}
        </span>
        <Button variant="ghost" size="sm" className="ml-auto h-5 px-1.5 text-2xs" title={t('clashPanel.excluded.clearAllTooltip')} onClick={onClearAll}>
          {t('clashPanel.excluded.clearAllButton')}
        </Button>
      </div>
      <ul className="mt-1 max-h-24 space-y-0.5 overflow-auto">
        {exclusions.map((rule) => {
          const n = countOf(rule);
          return (
            <li key={rule.id} className="flex items-center gap-1.5">
              <Checkbox
                checked={rule.enabled}
                onCheckedChange={(enabled) => onSetEnabled(rule.id, enabled)}
                aria-label={t('clashPanel.excluded.toggleAriaLabel', { action: t(rule.enabled ? 'clashPanel.action.disable' : 'clashPanel.action.enable'), label: rule.label })}
                className="h-3 w-3"
              />
              <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-2xs uppercase tracking-wide text-muted-foreground">{t(EXCLUSION_KIND_LABEL_KEY[rule.kind])}</span>
              <span className={cn('truncate', !rule.enabled && 'text-muted-foreground line-through')}>{rule.label}</span>
              <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
                {rule.enabled ? t('clashPanel.excluded.countHidden', { count: n }) : t('clashPanel.excluded.countWouldHide', { count: n })}
              </span>
              <PlainButton
                onClick={() => onRemove(rule.id)}
                aria-label={t('clashPanel.excluded.removeAriaLabel', { label: rule.label })}
                title={t('clashPanel.excluded.removeTooltip')}
                className="shrink-0 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </PlainButton>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
