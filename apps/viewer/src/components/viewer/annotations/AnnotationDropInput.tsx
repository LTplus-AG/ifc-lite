/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The inline note input that appears at the click site when the user
 * drops a fresh pin with the Annotate tool.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { AnnotationAnchoredPopover, AnnotationNoteField, MAX_NOTE_LEN } from './AnnotationAnchoredShell';

export interface AnnotationDropInputProps {
  anchorX: number;
  anchorY: number;
  /** `AnnotationLayer`'s own canvas-sized layer element, passed as Radix's
   *  `collisionBoundary` so the input clamps to the canvas rather than
   *  the whole window. */
  boundaryEl: HTMLElement | null;
  /** Resolved entity type when the drop landed on a known mesh. */
  entityType?: string | null;
  entityExpressId?: number | null;
  onSave: (note: string) => void;
  onCancel: () => void;
}

export function AnnotationDropInput({
  anchorX,
  anchorY,
  boundaryEl,
  entityType,
  entityExpressId,
  onSave,
  onCancel,
}: AnnotationDropInputProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  // Empty or over-limit draft cancels; non-empty commits on outside click.
  const commitOrCancel = useCallback(() => {
    if (draft.trim().length === 0 || draft.length > MAX_NOTE_LEN) {
      onCancel();
    } else {
      onSave(draft);
    }
  }, [draft, onSave, onCancel]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (draft.trim().length === 0 || draft.length > MAX_NOTE_LEN) {
          // Over-limit Enter does nothing — match the disabled button.
          if (draft.trim().length === 0) onCancel();
        } else {
          onSave(draft);
        }
      }
    },
    [draft, onSave, onCancel],
  );

  const overHardLimit = draft.length > MAX_NOTE_LEN;

  return (
    <AnnotationAnchoredPopover
      anchorX={anchorX}
      anchorY={anchorY}
      boundaryEl={boundaryEl}
      ariaLabel={t('annotations.dropInput.ariaLabel')}
      onDismiss={commitOrCancel}
      onOpenAutoFocus={(e) => e.preventDefault()}
      onEscapeKeyDown={(e) => { e.preventDefault(); onCancel(); }}
    >
      <div className="px-3 py-1.5 border-b border-border">
        <span className="font-mono text-xs uppercase tracking-wider text-popover-foreground">
          {t('annotations.dropInput.promptLabel')}
          {entityType && (
            <span className="ml-1.5 text-muted-foreground">
              · {entityType}
              {entityExpressId !== null && entityExpressId !== undefined && ` #${entityExpressId}`}
            </span>
          )}
        </span>
      </div>

      <div className="px-3 py-2.5">
        <AnnotationNoteField
          textareaRef={textareaRef}
          value={draft}
          onChange={setDraft}
          onKeyDown={handleKeyDown}
          ariaLabel={t('annotations.dropInput.promptLabel')}
          placeholder={t('annotations.dropInput.placeholder')}
          keyHints={t('annotations.dropInput.keyHints')}
          rows={3}
        />
        <div className="mt-2 flex items-center justify-end gap-1">
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={onCancel}>
            <X className="h-3 w-3 mr-1" />
            {t('annotations.dropInput.cancelButton')}
          </Button>
          <Button
            size="sm"
            className="h-7 px-2 text-xs border border-overlay-accent bg-overlay-accent-soft text-popover-foreground hover:bg-overlay-accent/25"
            onClick={() => {
              if (overHardLimit) return;
              if (draft.trim().length === 0) onCancel();
              else onSave(draft);
            }}
            disabled={overHardLimit}
          >
            <Check className="h-3 w-3 mr-1" />
            {t('annotations.dropInput.dropPinButton')}
          </Button>
        </div>
      </div>
    </AnnotationAnchoredPopover>
  );
}
