/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The activity rail's categorized panel directory (#8802 R1): lists every
 * offered panel not pinned directly on the rail under the shared task-group
 * headings. When many panels live in the directory, groups split dynamically
 * into two balanced columns so all 30+ entries scan at a glance at 1280×800
 * without clipping or scrolling, while still preserving a single Radix menu
 * for arrow-key traversal and typeahead.
 */

import { Fragment } from 'react';
import { LayoutGrid, SlidersHorizontal } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import type { PanelLocation } from '@/hooks/usePanelControls';
import { getPanelDef, panelGroupDefinition, type PanelGroup, type WorkspacePanelId } from '@/lib/panels/registry';
import { panelIcon } from '../house-icons';

type T = ReturnType<typeof useTranslation>['t'];

interface GroupRun {
  groupId: PanelGroup;
  ids: WorkspacePanelId[];
}

/** Where an open panel is, in words: the menu's stand-in for the rail's
 *  `aria-pressed` and corner dots, so state never rides on colour alone. */
function locationText(t: T, location: PanelLocation, title: string): { name: string; hint: string | null } {
  switch (location) {
    case 'docked':
      return { name: t('shellChrome.activityBar.iconAriaLabelOpen', { title }), hint: t('shellChrome.activityBar.openHint') };
    case 'floating':
      return { name: t('shellChrome.activityBar.iconAriaLabelFloating', { title }), hint: t('shellChrome.activityBar.floatingHint') };
    case 'popped':
      return { name: t('shellChrome.activityBar.iconAriaLabelPopped', { title }), hint: t('shellChrome.activityBar.poppedHint') };
    default:
      return { name: title, hint: null };
  }
}

/** Partition consecutive group runs into two balanced columns by visual row weight. */
function splitIntoColumns(runs: readonly GroupRun[]): [GroupRun[], GroupRun[]] {
  const weights = runs.map((run) => run.ids.length + 1);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let bestSplit = 1;
  let bestDelta = Infinity;
  let left = 0;
  for (let i = 0; i < runs.length - 1; i++) {
    left += weights[i];
    const delta = Math.abs(left - (total - left));
    if (delta < bestDelta) {
      bestDelta = delta;
      bestSplit = i + 1;
    }
  }
  return [runs.slice(0, bestSplit), runs.slice(bestSplit)];
}

export function ActivityBarOverflow({
  ids,
  named,
  locationOf,
  onSelect,
  waiting = [],
  altKeys,
  onCustomize,
}: {
  ids: readonly WorkspacePanelId[];
  /** The rail shows names, so its items are taller and wider. */
  named: boolean;
  locationOf: (id: WorkspacePanelId) => PanelLocation;
  onSelect: (id: WorkspacePanelId) => void;
  /** Panels here because no model is loaded yet (`foldModelPanels`), marked as such. */
  waiting?: readonly WorkspacePanelId[];
  altKeys?: ReadonlyMap<WorkspacePanelId, string>;
  onCustomize?: () => void;
}) {
  const { t } = useTranslation();
  const anyOpen = ids.some((id) => locationOf(id) !== 'closed');
  const label = t(anyOpen ? 'shellChrome.activityBar.morePanelsSomeOpen' : 'shellChrome.activityBar.morePanels', { count: ids.length });

  // Group consecutive entries by task group in rail order.
  const runs: GroupRun[] = [];
  for (const id of ids) {
    const def = getPanelDef(id);
    if (!def) continue;
    const last = runs[runs.length - 1];
    if (last && last.groupId === def.group) last.ids.push(id);
    else runs.push({ groupId: def.group, ids: [id] });
  }
  const useTwoColumns = runs.length >= 3 && ids.length > 12;
  const columns = useTwoColumns ? splitIntoColumns(runs) : [runs];

  const renderGroupColumn = (columnRuns: readonly GroupRun[]) => (
    <div className="min-w-0">
      {columnRuns.map((run, runIndex) => {
        const group = panelGroupDefinition(run.groupId);
        return (
          <Fragment key={`${run.groupId}-${runIndex}`}>
            {runIndex > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel
              data-panel-group={group.id}
              title={t(group.descriptionKey)}
              className="px-2 py-1 text-2xs font-medium uppercase tracking-wider text-muted-foreground"
            >
              {t(group.labelKey)}
            </DropdownMenuLabel>
            {run.ids.map((id) => {
              const def = getPanelDef(id);
              if (!def) return null;
              const Icon = panelIcon(def.id) ?? def.Icon;
              const location = locationOf(id);
              const title = t(def.titleKey);
              const located = locationText(t, location, title);
              const needsModel = waiting.includes(id);
              const altKey = altKeys?.get(id);
              const hint = needsModel ? t('shellChrome.activityBar.needsModelHint') : located.hint;
              return (
                <DropdownMenuItem
                  key={id}
                  data-panel-id={id}
                  data-panel-location={location}
                  aria-label={located.hint ? located.name : needsModel ? `${title} · ${hint}` : undefined}
                  aria-keyshortcuts={altKey ? `Alt+${altKey}` : undefined}
                  data-needs-model={needsModel ? '' : undefined}
                  onSelect={() => onSelect(id)}
                  className="h-7 gap-2 px-2 py-1 text-xs"
                >
                  <Icon
                    className={cn('h-3.5 w-3.5 shrink-0', location !== 'closed' ? 'text-primary' : 'text-muted-foreground')}
                    aria-hidden
                  />
                  {/* First direct span carries only the canonical title (`readRailSurface`). */}
                  <span className="flex-1 truncate">{title}</span>
                  {altKey && !hint && (
                    <kbd aria-hidden className="shrink-0 font-mono text-2xs text-muted-foreground/70">
                      {t('shellChrome.activityBar.altShortcutHint', { key: altKey })}
                    </kbd>
                  )}
                  {hint && <span className="shrink-0 text-2xs text-muted-foreground" aria-hidden>{hint}</span>}
                </DropdownMenuItem>
              );
            })}
          </Fragment>
        );
      })}
    </div>
  );

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <PlainButton
              data-rail-overflow=""
              // aria-description is a global WAI-ARIA 1.3 property.
              aria-description={label}
              className={cn(
                named ? 'h-12 w-19' : 'h-9 w-11',
                'relative shrink-0 inline-flex flex-col items-center justify-center gap-0.5 rounded-md transition-colors',
                'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              <LayoutGrid className="h-4 w-4 shrink-0" aria-hidden />
              <span data-rail-overflow-caption="" className={cn('max-w-full text-2xs font-medium tracking-tight leading-none', named ? 'text-center line-clamp-2' : 'truncate px-0.5')}>
                {t(named ? 'shellChrome.activityBar.allPanelsCaption' : 'shellChrome.activityBar.panelsCaption')}
              </span>
              {anyOpen && (
                <span className="absolute left-0 top-0 h-1.5 w-1.5 rounded-full bg-primary ring-1 ring-background" aria-hidden />
              )}
            </PlainButton>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="left">
          {label}
          <span className="block text-muted-foreground">
            {t(waiting.length > 0 ? 'shellChrome.activityBar.panelsDirectoryWaitingHint' : 'shellChrome.activityBar.panelsDirectoryHint')}
          </span>
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        side="left"
        align="start"
        collisionPadding={12}
        className={useTwoColumns ? 'w-112 max-w-full p-1.5' : 'w-60'}
      >
        {useTwoColumns ? (
          <div className="grid grid-cols-2 items-start gap-x-2">
            {columns.map((columnRuns, colIndex) => (
              <Fragment key={colIndex}>{renderGroupColumn(columnRuns)}</Fragment>
            ))}
          </div>
        ) : (
          renderGroupColumn(runs)
        )}
        {onCustomize && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onCustomize} className="h-7 gap-2 px-2 py-1 text-xs">
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span>{t('shellChrome.activityBar.customizePanelsMenuItem')}</span>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
