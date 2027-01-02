/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Always-labeled tree grouping mode selector for the Hierarchy panel header.
 * Replaces the unlabeled icons + duplicate SectionHeader strip with one
 * scannable row that gives the active mode label first claim on width even at
 * the narrow ~213px pane floor on 1280×800 viewports.
 */

import type { ReactNode } from 'react';
import { Building2, ChevronDown, FileBox, Layers3, Network, Palette, Shapes, Tags } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useTranslation, type TranslationKey } from '@/i18n';
import type { HierarchyMode } from '@/store';

const MODE_OPTIONS: ReadonlyArray<{
  value: HierarchyMode;
  labelKey: TranslationKey;
  Icon: typeof Building2;
}> = [
  { value: 'spatial', labelKey: 'hierarchy.panel.grouping.spatial', Icon: Building2 },
  { value: 'type', labelKey: 'hierarchy.panel.grouping.class', Icon: Shapes },
  { value: 'ifc-type', labelKey: 'hierarchy.panel.grouping.type', Icon: FileBox },
  { value: 'material', labelKey: 'hierarchy.panel.grouping.materialsTooltip', Icon: Palette },
  { value: 'groups', labelKey: 'hierarchy.panel.grouping.groups', Icon: Network },
  { value: 'classifications', labelKey: 'hierarchy.panel.groupFilter.classifications', Icon: Tags },
  { value: 'presentation-layers', labelKey: 'hierarchy.panel.grouping.presentationLayersTooltip', Icon: Layers3 },
];

export function HierarchyModeSelect({
  value,
  onChange,
  count,
  actions,
}: {
  value: HierarchyMode;
  onChange: (mode: HierarchyMode) => void;
  count?: number;
  actions?: ReactNode;
}) {
  const { t } = useTranslation();
  const active = MODE_OPTIONS.find((option) => option.value === value) ?? MODE_OPTIONS[0];
  const ActiveIcon = active.Icon;
  const activeLabel = t(active.labelKey);

  return (
    <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border px-1.5">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            aria-label={t('hierarchy.panel.groupingModeAriaLabel', { mode: activeLabel })}
            className="h-7 min-w-0 flex-1 justify-start gap-1.5 px-1.5 text-xs font-semibold text-foreground"
          >
            <ActiveIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 truncate">{activeLabel}</span>
            <ChevronDown className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-52">
          <DropdownMenuRadioGroup value={value} onValueChange={(next) => onChange(next as HierarchyMode)}>
            {MODE_OPTIONS.map(({ value: optionValue, labelKey, Icon }) => (
              <DropdownMenuRadioItem key={optionValue} value={optionValue} className="gap-2 text-xs">
                <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>{t(labelKey)}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {count !== undefined && (
        <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
          {count}
        </span>
      )}
      {actions && <div className="flex shrink-0 items-center gap-0.5">{actions}</div>}
    </div>
  );
}
