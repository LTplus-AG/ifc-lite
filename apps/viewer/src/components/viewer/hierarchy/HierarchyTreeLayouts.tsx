/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Empty/loading states, group sub-filter chips, and multi-model spatial split
 * layout extracted from `HierarchyPanel.tsx`.
 */

import type { KeyboardEvent, MouseEvent, ReactNode, RefObject } from 'react';
import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual';
import { GripHorizontal, Layers, LayoutTemplate } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useTranslation } from '@/i18n';
import { TOUR_ANCHORS, tourAnchor } from '@/lib/tours/anchors';
import { cn } from '@/lib/utils';
import type { FederatedModel } from '@/store';
import type { AriaTreeAttrs } from './ariaTreeAttrs';
import { HierarchySortControl } from './HierarchySortControl';
import { ModelsSectionHeader } from './ModelsSectionHeader';
import { SectionHeader } from './SectionHeader';
import { StoreyDisplayControls, StoreyFloorplanButton } from './StoreyDisplayControls';
import type { GroupSubFilter } from './treeDataBuilder';
import type { HierarchySortMode, TreeNode } from './types';
import type { SelectionSection } from './useHierarchyActions';
import type { UseTreeKeyboardResult } from './useTreeKeyboard';

export function HierarchyEmptyView() {
  const { t } = useTranslation();
  return (
    <div {...tourAnchor(TOUR_ANCHORS.hierarchyPanel)} className="h-full flex flex-col bg-background">
      <div className="flex h-8 items-center px-3 border-b border-border">
        <h2 className="text-xs font-semibold text-foreground">{t('hierarchy.panel.title')}</h2>
      </div>
      <EmptyState
        className="flex-1 bg-background"
        icon={<LayoutTemplate className="size-8" />}
        title={t('hierarchy.panel.noModelTitle')}
        description={t('hierarchy.panel.noModelHint')}
      />
    </div>
  );
}

export function HierarchyMetadataLoadingView({ model }: { model: FederatedModel }) {
  const { t } = useTranslation();
  const metadataState = model.metadataLoadState;
  const message = metadataState === 'error'
    ? (model.loadError || 'Model details failed to load.')
    : model.loadState === 'complete' ? 'No hierarchy available for this model.'
    : 'Building the hierarchy. You can explore the geometry while model details load.';
  return (
    <div {...tourAnchor(TOUR_ANCHORS.hierarchyPanel)} className="h-full flex flex-col bg-background">
      <div className="flex h-8 items-center px-3 border-b border-border">
        <h2 className="text-xs font-semibold text-foreground">{t('hierarchy.panel.title')}</h2>
      </div>
      <div className="flex-1 flex items-center justify-center p-6 text-center">
        <div className="max-w-56 text-xs text-muted-foreground">
          {message}
        </div>
      </div>
    </div>
  );
}

/** Sub-filter chips for the Groups tab (#1622). Session-only; not persisted. */
export function HierarchyGroupFilterChips({
  groupFilter,
  onChange,
}: {
  groupFilter: GroupSubFilter;
  onChange: (next: GroupSubFilter) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="mt-1.5 flex flex-wrap gap-0.5 rounded-md bg-muted p-0.5">
      {([
        ['all', 'common.all'], ['systems', 'hierarchy.panel.groupFilter.systems'],
        ['zones', 'hierarchy.panel.groupFilter.zones'],
        ['classifications', 'hierarchy.panel.groupFilter.classifications'], ['other', 'hierarchy.panel.groupFilter.other'],
      ] as const).map(([value, labelKey]) => (
        <Button
          key={value}
          variant="toggle"
          size="sm"
          aria-pressed={groupFilter === value}
          // Same switch as the grouping modes: the shared toggle state (#8802 R4).
          className="h-5 flex-auto rounded px-1 text-2xs font-medium"
          onClick={() => onChange(value)}
        >
          {t(labelKey)}
        </Button>
      ))}
    </div>
  );
}

interface HierarchySplitContentProps {
  splitRatio: number;
  isDragging: boolean;
  onResizeStart: (e: MouseEvent<HTMLDivElement>) => void;
  onResizeKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void;
  sortMode: HierarchySortMode;
  onSortModeChange: (mode: HierarchySortMode) => void;
  storeysRef: RefObject<HTMLDivElement | null>;
  modelsRef: RefObject<HTMLDivElement | null>;
  storeysNodes: TreeNode[];
  modelsNodes: TreeNode[];
  modelsCount: number;
  storeysVirtualizer: Virtualizer<HTMLDivElement, Element>;
  modelsVirtualizer: Virtualizer<HTMLDivElement, Element>;
  storeysTreeKeyboard: UseTreeKeyboardResult;
  modelsTreeKeyboard: UseTreeKeyboardResult;
  storeysAriaAttrs: AriaTreeAttrs[];
  modelsAriaAttrs: AriaTreeAttrs[];
  renderNode: (
    node: TreeNode,
    virtualRow: VirtualItem,
    section: SelectionSection,
    keyboard: UseTreeKeyboardResult,
    ariaAttrs: AriaTreeAttrs[],
  ) => ReactNode;
}

/**
 * Resizable storeys + models split content rendered inside HierarchyPanel's
 * shared shell so switching modes or model counts keeps header controls mounted.
 */
export function HierarchySplitContent({
  splitRatio,
  isDragging,
  onResizeStart,
  onResizeKeyDown,
  sortMode,
  onSortModeChange,
  storeysRef,
  modelsRef,
  storeysNodes,
  modelsNodes,
  modelsCount,
  storeysVirtualizer,
  modelsVirtualizer,
  storeysTreeKeyboard,
  modelsTreeKeyboard,
  storeysAriaAttrs,
  modelsAriaAttrs,
  renderNode,
}: HierarchySplitContentProps) {
  const { t } = useTranslation();

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Storeys Section */}
      <div style={{ height: `${splitRatio * 100}%` }} className="flex flex-col min-h-0">
        <SectionHeader icon={Layers} title={t('hierarchy.panel.buildingStoreysTitle')} count={storeysNodes.length}
          actions={<><HierarchySortControl value={sortMode} onChange={onSortModeChange} /><StoreyFloorplanButton /></>} />
        <StoreyDisplayControls />
        <div ref={storeysRef} role="tree" tabIndex={storeysTreeKeyboard.containerTabIndex} aria-label={t('hierarchy.panel.buildingStoreysTitle')} onKeyDown={storeysTreeKeyboard.onKeyDown} className="flex-1 overflow-auto scrollbar-thin bg-background">
          <div
            style={{
              height: `${storeysVirtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {storeysVirtualizer.getVirtualItems().map((virtualRow) => {
              const node = storeysNodes[virtualRow.index];
              return renderNode(node, virtualRow, 'storeys', storeysTreeKeyboard, storeysAriaAttrs);
            })}
          </div>
        </div>
      </div>

      {/* Resizable Divider */}
      {/* The focusable resize widget contains a grip icon; hr cannot contain children. */}
      {/* eslint-disable-next-line jsx-a11y/prefer-tag-over-role */}
      <div role="separator"
        aria-orientation="horizontal"
        aria-label={t('shellChrome.sidebarPanelHost.resizeSplitAriaLabel')}
        aria-valuenow={Math.round(splitRatio * 100)}
        aria-valuemin={15}
        aria-valuemax={85}
        tabIndex={0}
        className={cn(
          'flex items-center justify-center h-2 cursor-ns-resize border-y border-border bg-muted hover:bg-accent transition-colors',
          isDragging && 'bg-primary/20'
        )}
        onMouseDown={onResizeStart}
        onKeyDown={onResizeKeyDown}
      >
        <GripHorizontal className="h-3 w-3 text-muted-foreground" />
      </div>

      {/* Models Section */}
      <div style={{ height: `${(1 - splitRatio) * 100}%` }} className="flex flex-col min-h-0">
        <ModelsSectionHeader count={modelsCount} />
        <div ref={modelsRef} role="tree" tabIndex={modelsTreeKeyboard.containerTabIndex} aria-label={t('common.models')} onKeyDown={modelsTreeKeyboard.onKeyDown} className="flex-1 overflow-auto scrollbar-thin bg-background">
          <div
            style={{
              height: `${modelsVirtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {modelsVirtualizer.getVirtualItems().map((virtualRow) => {
              const node = modelsNodes[virtualRow.index];
              return renderNode(node, virtualRow, 'models', modelsTreeKeyboard, modelsAriaAttrs);
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
