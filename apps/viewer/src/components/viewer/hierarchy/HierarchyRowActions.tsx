/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TreeNode } from './types';
import { isClassificationRow } from './isClassificationRow';
import { isLayerSubgroup } from './nodeVisibility';
import { StoreyShowOnlyMenu, type ShowOnlyHandlers } from './StoreyShowOnlyMenu';
import { Eye, Layers, ListFilter, Minus, MoreHorizontal, Plus, SquareStack } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

export type HierarchyRowAction = 'isolate' | 'filter' | 'solo' | 'soloSelected' | 'addToSolo' | 'removeFromSolo';

interface HierarchyRowActionsProps {
  name: string;
  actions: readonly HierarchyRowAction[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAction: (action: HierarchyRowAction) => void;
  /** Storey rows: the funnel asks what to show in 3D; "Filter by this" (a search rule) stays in the menu. */
  showOnly?: ShowOnlyHandlers;
}

const ICONS = { isolate: Eye, filter: ListFilter, solo: SquareStack, soloSelected: Layers, addToSolo: Plus, removeFromSolo: Minus } as const;

/** Row actions are explicit; a row click or Enter only selects entities. */
export function HierarchyRowActions({ name, actions, open, onOpenChange, onAction, showOnly }: HierarchyRowActionsProps) {
  const { t } = useTranslation();
  if (actions.length === 0) return null;
  const label = (action: HierarchyRowAction) => t(`hierarchy.node.action.${action}`);

  return (
    <div className="absolute right-1 top-1/2 z-10 flex -translate-y-1/2 items-center bg-card/95 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto [@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto">
      {actions.filter((action) => !showOnly || action !== 'filter').map((action) => {
        const Icon = ICONS[action];
        return (
          <Button
            key={action}
            variant="ghost"
            type="button"
            aria-label={t('hierarchy.node.actionAriaLabel', { action: label(action), name })}
            title={label(action)}
            className="flex size-6 rounded-none p-0 hover:bg-muted [&_svg]:size-3.5"
            onClick={() => onAction(action)}
          >
            <Icon className="size-3.5" aria-hidden="true" />
          </Button>
        );
      })}
      {showOnly && <StoreyShowOnlyMenu name={name} {...showOnly} />}
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            type="button"
            aria-label={t('hierarchy.node.actionsAriaLabel', { name })}
            className="flex size-6 rounded-none p-0 hover:bg-muted [&_svg]:size-3.5"
          >
            <MoreHorizontal className="size-3.5" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-36">
          {actions.map((action) => (
            <DropdownMenuItem key={action} onSelect={() => onAction(action)}>
              {label(action)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Layer subgroups offer the same bounded actions as their layer (#9272). A classification
 *  row offers no Filter: the group rule reads IfcGroup membership (#14504). */
// Shared arrays: a row's actions compare by identity, so a memoized row does not re-render for an equal list (#10535).
const STOREY_ACTIONS: readonly HierarchyRowAction[] = ['solo', 'filter'];
/** Indexed by (has elements ? 1 : 0) + (filterable ? 2 : 0). */
const ROW_ACTIONS: readonly (readonly HierarchyRowAction[])[] = [[], ['isolate'], ['filter'], ['isolate', 'filter']];

export function isStoreyNode(node: TreeNode): boolean {
  return node.type === 'unified-storey' || node.type === 'IfcBuildingStorey';
}

export function hierarchyRowActions(node: TreeNode, hasElements: boolean): readonly HierarchyRowAction[] {
  if (node.type === 'model-header' || node.type === 'model-tag-group') return ROW_ACTIONS[0];
  if (isStoreyNode(node)) return STOREY_ACTIONS;
  const filter = (node.type === 'type-group' && !isLayerSubgroup(node)) || node.type === 'ifc-type' ||
    node.type === 'material-group' || (node.type === 'group' && !isClassificationRow(node));
  return ROW_ACTIONS[(hasElements ? 1 : 0) + (filter ? 2 : 0)];
}
