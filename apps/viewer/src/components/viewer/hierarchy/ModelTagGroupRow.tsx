/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A `model-tag-group` header row in the Models section's "By tag" view
 * (#4215): the tag's name, how many DISTINCT models carry it, and one eye
 * that shows or hides all of them in a single store write.
 *
 * Rendered by `HierarchyNode` for that node type; everything the row needs
 * beyond the node is read from the store here, so the (size-capped)
 * `HierarchyNode` gains one line.
 */

import { Eye, EyeOff, Tag } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useViewerStore } from '@/store';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { UNTAGGED_GROUP_ID } from './modelTagView';
import type { TreeNode } from './types';
import type { HierarchyNodeAriaProps } from './HierarchyNode';

export interface ModelTagGroupRowProps extends HierarchyNodeAriaProps {
  node: TreeNode;
  virtualRow: { size: number; start: number };
}

export function ModelTagGroupRow({
  node,
  virtualRow,
  ariaLevel = 1,
  ariaSetSize = 1,
  ariaPosInSet = 1,
  tabIndex = -1,
  rowRef,
  onRowFocus,
}: ModelTagGroupRowProps) {
  const { t, locale } = useTranslation();
  const { models, setModelsVisibility, tag } = useViewerStore(
    useShallow((s) => ({
      models: s.models,
      setModelsVisibility: s.setModelsVisibility,
      tag: s.modelTags.get(node.id.slice('model-tag-group:'.length)),
    })),
  );
  const members = node.modelIds;
  const visibleCount = members.filter((id) => models.get(id)?.visible).length;
  const allVisible = members.length > 0 && visibleCount === members.length;
  const isUntagged = node.id === `model-tag-group:${UNTAGGED_GROUP_ID}`;

  return (
    <div
      style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: `${virtualRow.size}px`, transform: `translateY(${virtualRow.start}px)` }}
    >
      <div
        ref={rowRef}
        role="treeitem"
        aria-level={ariaLevel}
        aria-setsize={ariaSetSize}
        aria-posinset={ariaPosInSet}
        data-node-id={node.id}
        tabIndex={tabIndex}
        onFocus={onRowFocus}
        className={cn(
          'flex items-center gap-1.5 px-2 py-1.5 border-l-4 border-transparent group',
          'bg-muted text-foreground',
          'focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary focus-visible:-outline-offset-2',
          members.length > 0 && visibleCount === 0 && 'opacity-50',
        )}
        data-model-tag-group={isUntagged ? UNTAGGED_GROUP_ID : tag?.id ?? ''}
      >
        <Tag className="h-3.5 w-3.5 shrink-0 text-muted-foreground" style={tag?.color ? { color: tag.color } : undefined} />
        <span className={cn('flex-1 truncate text-xs font-semibold', isUntagged && 'italic')}>{node.name}</span>
        <span
          className="text-2xs font-mono bg-background border border-border px-1.5 py-0.5 text-muted-foreground"
          title={t('hierarchy.modelTagGroup.memberCount', { count: members.length, formatted: formatLocaleNumber(locale, members.length) })}
        >
          {formatLocaleNumber(locale, members.length)}
        </span>
        {members.length > 0 && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                type="button"
                onClick={(e) => { e.stopPropagation(); setModelsVisibility(members, !allVisible); }}
                aria-label={
                  allVisible
                    ? t('hierarchy.modelTagGroup.hideAriaLabel', { name: node.name })
                    : t('hierarchy.modelTagGroup.showAriaLabel', { name: node.name })
                }
                className="h-auto rounded-none p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-transparent hover:text-foreground group-hover:opacity-100 focus:opacity-100 [&_svg]:size-3.5"
              >
                {allVisible ? (
                  <Eye className="h-3.5 w-3.5" />
                ) : (
                  <EyeOff className="h-3.5 w-3.5" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <p className="text-xs">
                {allVisible ? t('hierarchy.modelTagGroup.hideTooltip') : t('hierarchy.modelTagGroup.showTooltip')}
              </p>
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  );
}
