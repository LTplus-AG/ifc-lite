/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One model tag as a compact chip (#4215) — the same drawing on a hierarchy
 * model row, in the tag editor, and in a `modelTag` filter rule, so a tag
 * looks like itself wherever it appears.
 */

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import type { ModelTag } from '@ifc-lite/rules';

export interface ModelTagChipProps {
  /** Undefined when the id has no definition any more (a deleted tag). */
  tag: ModelTag | undefined;
  /** Draw as a broken reference. Implied by `tag === undefined`. */
  unresolved?: boolean;
  onRemove?: () => void;
  className?: string;
}

export function ModelTagChip({ tag, unresolved, onRemove, className }: ModelTagChipProps) {
  const { t } = useTranslation();
  const broken = unresolved || !tag;
  const label = tag?.name ?? t('hierarchy.modelTagChip.unknownTag');
  return (
    <span
      data-model-tag-chip={tag?.id ?? ''}
      data-unresolved={broken ? 'true' : undefined}
      title={broken ? t('hierarchy.modelTagChip.unresolvedTitle') : label}
      className={cn(
        'inline-flex max-w-36 items-center gap-1 rounded px-1.5 py-0.5 text-2xs leading-tight',
        broken
          ? 'border border-dashed border-foreground text-foreground'
          : 'bg-muted text-foreground',
        className,
      )}
      style={!broken && tag?.color ? { borderLeft: `3px solid ${tag.color}` } : undefined}
    >
      <span className="truncate">{label}</span>
      {onRemove && (
        <Button
          variant="ghost"
          type="button"
          aria-label={t('hierarchy.modelTagChip.removeAriaLabel', { name: label })}
          onClick={(e) => { e.stopPropagation(); onRemove(); }}
          className="h-auto rounded-none p-0 text-2xs font-normal leading-tight text-muted-foreground hover:bg-transparent hover:text-foreground"
        >
          ×
        </Button>
      )}
    </span>
  );
}
