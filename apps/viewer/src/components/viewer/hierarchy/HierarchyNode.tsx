/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState } from 'react';
import { Box, ChevronRight, Layers, Eye, EyeOff, FileBox, Layers3 } from 'lucide-react';
import { isIconFontOffered } from '@/lib/features/icon-font';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import { isNoGeometryNode, isSpatialContainer, type TreeNode } from './types';
import { HierarchyNodeBadges } from './HierarchyNodeBadges';
import { IFC_ICON_CODEPOINTS, IFC_ICON_DEFAULT } from './ifc-icons';
import { ModelTagGroupRow } from './ModelTagGroupRow';
import { ModelHeaderRow } from './ModelHeaderRow';
import { ModelBadge } from '../ModelBadge';
import { HierarchyRowActions, isStoreyNode, type HierarchyRowAction } from './HierarchyRowActions';
import type { ShowOnlyChoice } from './storeyShowOnly';
import { HierarchyNodeName } from './HierarchyNodeName';
import type { HierarchyVisibilityAction } from './nodeVisibility';

/**
 * Resolve the Material Symbols code point for a given IFC type string.
 * Falls back to the generic product icon for unmapped classes.
 */
function getIfcIconCodepoint(ifcType: string | undefined): string {
  if (!ifcType) return IFC_ICON_DEFAULT;
  return IFC_ICON_CODEPOINTS[ifcType] ?? IFC_ICON_DEFAULT;
}

/** Lucide fallback icons for non-IFC node types */
const NODE_TYPE_ICONS: Record<string, React.ElementType> = {
  'unified-storey': Layers,
  'model-header': FileBox,
  'presentation-layer': Layers3,
};

/** Indent per tree level. 10 px (was 16, then 12) still reads as a hierarchy
 *  and leaves deep element rows their name (#5394, #8802). */
const HIERARCHY_INDENT_STEP_PX = 10;

/** ARIA tree-row attributes plus the roving-tabIndex/focus wiring every row
 *  type needs to behave as a `treeitem` (#5883) — computed once per rendered
 *  list in `HierarchyPanel.tsx` (`ariaTreeAttrs.ts` + `useTreeKeyboard.ts`)
 *  and threaded through here so `ModelHeaderRow`/`ModelTagGroupRow` apply
 *  them on their own root element instead of duplicating the computation. */
export interface HierarchyNodeAriaProps {
  /** Optional so pre-existing unit tests that construct a row directly (not
   *  through `HierarchyPanel.tsx`'s `renderNode`) don't all need updating for
   *  a concern they aren't testing; `HierarchyPanel.tsx` always supplies them. */
  ariaLevel?: number;
  ariaSetSize?: number;
  ariaPosInSet?: number;
  tabIndex?: 0 | -1;
  rowRef?: (el: HTMLElement | null) => void;
  onRowFocus?: () => void;
}

export interface HierarchyNodeProps extends HierarchyNodeAriaProps {
  node: TreeNode;
  virtualRow: { size: number; start: number };
  isSelected: boolean;
  nodeHidden: boolean;
  /** Every element of the row is outside the active isolation. */
  outsideIsolation?: boolean;
  visibilityAction: HierarchyVisibilityAction | null;
  isMultiModel: boolean;
  modelsCount: number;
  searchActive?: boolean;
  modelVisible?: boolean;
  onNodeClick: (node: TreeNode, e: React.MouseEvent | React.KeyboardEvent) => void;
  onToggleExpand: (nodeId: string) => void;
  onVisibilityToggle: (node: TreeNode) => void;
  onModelVisibilityToggle: (modelId: string, e: React.MouseEvent) => void;
  onRemoveModel: (modelId: string, e: React.MouseEvent) => void;
  onSyncSourceModel?: (modelId: string, e: React.MouseEvent) => void;
  onModelHeaderClick: (modelId: string, nodeId: string, hasChildren: boolean) => void;
  actions?: readonly HierarchyRowAction[];
  onAction?: (node: TreeNode, action: HierarchyRowAction) => void;
  /** Storey rows only: what stands here, and showing just that (`storeyShowOnly.ts`). */
  showOnlyChoices?: (node: TreeNode) => ShowOnlyChoice[];
  onShowOnly?: (node: TreeNode, family: string | null, label: string) => void;
  sourceBacked?: boolean;
  sourceSyncing?: boolean;
}

export function HierarchyNode({
  node,
  virtualRow,
  isSelected,
  nodeHidden,
  outsideIsolation = false,
  visibilityAction,
  isMultiModel,
  modelsCount,
  searchActive = false,
  modelVisible,
  onNodeClick,
  onToggleExpand,
  onVisibilityToggle,
  onModelVisibilityToggle,
  onRemoveModel,
  onSyncSourceModel,
  onModelHeaderClick,
  actions = [],
  onAction,
  showOnlyChoices,
  onShowOnly,
  sourceBacked = false,
  sourceSyncing = false,
  ariaLevel = 1,
  ariaSetSize = 1,
  ariaPosInSet = 1,
  tabIndex = -1,
  rowRef,
  onRowFocus,
}: HierarchyNodeProps) {
  const { t } = useTranslation();
  const [actionsOpen, setActionsOpen] = useState(false);
  const resolvedType = node.ifcType || node.type;
  // Use Lucide icon for non-IFC structural nodes, Material Symbols for IFC classes
  // The IFC class glyphs come from a hosted icon font; a page without it gives every node the generic icon.
  const LucideIcon = NODE_TYPE_ICONS[node.type] ?? (isIconFontOffered() ? undefined : Box);
  const iconCodepoint = getIfcIconCodepoint(resolvedType);

  const noGeometry = isNoGeometryNode(node);
  if (node.type === 'model-tag-group') {
    return (
      <ModelTagGroupRow
        node={node}
        virtualRow={virtualRow}
        ariaLevel={ariaLevel}
        ariaSetSize={ariaSetSize}
        ariaPosInSet={ariaPosInSet}
        tabIndex={tabIndex}
        rowRef={rowRef}
        onRowFocus={onRowFocus}
      />
    );
  }
  // Model header nodes (for visibility control and expansion)
  if (node.type === 'model-header' && node.id.startsWith('model-')) {
    return (
      <ModelHeaderRow
        node={node}
        virtualRow={virtualRow}
        modelsCount={modelsCount}
        modelVisible={modelVisible}
        onModelVisibilityToggle={onModelVisibilityToggle}
        onRemoveModel={onRemoveModel}
        onSyncSourceModel={onSyncSourceModel}
        onModelHeaderClick={onModelHeaderClick}
        sourceBacked={sourceBacked}
        sourceSyncing={sourceSyncing}
        ariaLevel={ariaLevel}
        ariaSetSize={ariaSetSize}
        ariaPosInSet={ariaPosInSet}
        tabIndex={tabIndex}
        rowRef={rowRef}
        onRowFocus={onRowFocus}
      />
    );
  }

  // The visibility toggle shares the type icon's slot (#5394).
  const hasToggle = visibilityAction !== null;
  const iconClass = cn(
    'text-muted-foreground transition-opacity',
    hasToggle && 'group-hover:opacity-0',
    hasToggle && nodeHidden && 'opacity-0',
  );

  // Regular node rendering (spatial hierarchy nodes and elements)
  return (
    <div
      // Query container for the badges below (#5394): its width is the tree
      // panel's, whatever the row's depth.
      className="@container"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: `${virtualRow.size}px`,
        transform: `translateY(${virtualRow.start}px)`,
      }}
    >
      <div
        ref={rowRef}
        role="treeitem"
        aria-level={ariaLevel}
        aria-setsize={ariaSetSize}
        aria-posinset={ariaPosInSet}
        data-hierarchy-node-type={node.type}
        aria-selected={isSelected}
        aria-expanded={node.hasChildren ? node.isExpanded : undefined}
        data-node-id={node.id}
        tabIndex={tabIndex}
        onFocus={onRowFocus}
        className={cn(
          'relative flex h-full items-center gap-1 pr-2 border-l-2 transition-colors group hierarchy-item',
          'focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary focus-visible:-outline-offset-2',
          // No selection styling for spatial containers in multi-model mode
          isMultiModel && isSpatialContainer(node.type)
            ? 'border-transparent cursor-default'
            : cn(
                'cursor-pointer',
                isSelected ? 'border-l-primary font-medium text-foreground selected' : 'border-transparent'
              ),
          (nodeHidden || noGeometry) && 'opacity-50 grayscale',
          outsideIsolation && !nodeHidden && 'opacity-50'
        )}
        // Selected tint: `.hierarchy-item.selected` in index.css (#8802).
        style={{ paddingLeft: `${node.depth * HIERARCHY_INDENT_STEP_PX + 6}px` }}
        onClick={(e) => {
          // React bubbles through portals even when the menu item is outside
          // this row in the DOM. Only a physical row click selects entities.
          if (e.currentTarget.contains(e.target as Node) &&
              (e.target as HTMLElement).closest('button') === null) {
            onNodeClick(node, e);
          }
        }}
        // No row-level Enter/Space handler: the tree container's onKeyDown
        // (useTreeKeyboard) already handles it for every row uniformly —
        // one here too would double-activate (#5823 part 1 added one, this
        // #6139 review round removed it).
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
            e.preventDefault();
            setActionsOpen(true);
          }
        }}
        onMouseDown={(e) => {
          if (e.currentTarget.contains(e.target as Node) &&
              (e.target as HTMLElement).closest('button') === null) {
            e.preventDefault();
          }
        }}
        onContextMenu={(e) => {
          if (actions.length === 0 || !e.currentTarget.contains(e.target as Node)) return;
          e.preventDefault();
          setActionsOpen(true);
        }}
      >
        {/* Expand/Collapse */}
        {node.hasChildren ? (
          <Button
            variant="ghost"
            type="button"
            disabled={searchActive}
            // Not in the tab order: the treeitem itself is (roving tabIndex).
            tabIndex={-1}
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand(node.id);
            }}
            aria-label={
              node.isExpanded
                ? t('hierarchy.node.collapseAriaLabel', { name: node.name })
                : t('hierarchy.node.expandAriaLabel', { name: node.name })
            }
            aria-expanded={node.isExpanded}
            // 14px icon, `p-1.25` (5px) a side: 14 + 2*5 = 24, the WCAG 2.2 2.5.8
            // minimum with no headroom to spare (#5826 review round) — grown
            // via padding (part of the button's own box) rather than a
            // pseudo-element slop, so normal flex flow keeps it from
            // overlapping the type-icon slot that follows.
            className="mr-1 h-auto rounded-sm p-1.25 hover:bg-muted disabled:pointer-events-auto disabled:opacity-100 [&_svg]:size-3.5"
          >
            <ChevronRight
              className={cn(
                'h-3.5 w-3.5 transition-transform duration-200',
                node.isExpanded && 'rotate-90'
              )}
            />
          </Button>
        ) : (
          // Chevron width (24 px + 4 px gap): leaves share the icon grid.
          <div className="w-7 shrink-0" />
        )}

        {/* Type icon, with the visibility toggle overlaid in the same 14 px slot
            (#5394). The toggle used to reserve its own slot while invisible;
            now it replaces the icon on row hover, and stays shown while the node
            is hidden. */}
        <span className="relative flex h-3.5 w-3.5 shrink-0 items-center justify-center">
          <Tooltip>
            <TooltipTrigger asChild>
              {LucideIcon ? (
                <LucideIcon data-hierarchy-type-icon className={cn('h-3.5 w-3.5 shrink-0', iconClass)} />
              ) : (
                <span
                  data-hierarchy-type-icon
                  className={cn('material-symbols-outlined shrink-0 leading-none', iconClass)}
                  style={{ fontSize: '14px' }}
                  aria-hidden="true"
                >
                  {iconCodepoint}
                </span>
              )}
            </TooltipTrigger>
            <TooltipContent>
              <p className="text-xs">{resolvedType}</p>
            </TooltipContent>
          </Tooltip>
          {hasToggle && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onVisibilityToggle(node);
                  }}
                  aria-label={
                    visibilityAction === 'hide'
                      ? t('hierarchy.node.hideAriaLabel', { name: node.name })
                      : t('hierarchy.node.showAriaLabel', { name: node.name })
                  }
                  className={cn(
                    // The 14px slot itself is `inset-0`; `-inset-1.25` (-5px)
                    // grows the button's own box to 14 + 2*5 = 24, the WCAG
                    // 2.2 2.5.8 minimum (#5826). The type-icon slot's
                    // neighbours (the chevron before, the name after) sit
                    // >=8px away in normal flow, so this clears them.
                    'absolute -inset-1.25 h-auto rounded-none p-0 text-muted-foreground opacity-0 transition-opacity hover:bg-transparent hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100 [&_svg]:size-3',
                    nodeHidden && 'opacity-100'
                  )}
                >
                  {visibilityAction === 'hide' ? (
                    <Eye className="h-3 w-3" />
                  ) : (
                    <EyeOff className="h-3 w-3" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p className="text-xs">
                  {visibilityAction === 'hide' ? t('common.hide') : t('common.show')}
                </p>
              </TooltipContent>
            </Tooltip>
          )}
        </span>

        <HierarchyNodeName node={node} nodeHidden={nodeHidden} />

        {isMultiModel && node.type !== 'model-header' && node.modelIds.length === 1 && (
          <ModelBadge modelId={node.modelId ?? node.modelIds[0]} className="max-w-24 shrink-0" />
        )}

        <HierarchyNodeBadges node={node} />
        {onAction && (
          <HierarchyRowActions
            name={node.name}
            actions={actions}
            open={actionsOpen}
            onOpenChange={setActionsOpen}
            onAction={(action) => onAction(node, action)}
            showOnly={showOnlyChoices && onShowOnly && isStoreyNode(node)
              ? { choices: () => showOnlyChoices(node), onShowOnly: (family, label) => onShowOnly(node, family, label) } : undefined}
          />
        )}
      </div>
    </div>
  );
}
