/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Annotation popover — appears next to a pin when the user clicks
 * an existing annotation. Read mode shows the note + relative time
 * + entity context; edit mode swaps in a textarea with Enter-to-save
 * / Shift+Enter-newline / Esc-cancel semantics.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useChanged } from '@/hooks/useChanged';
import { Pencil, Trash2, X, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { useTranslation } from '@/i18n';
import type { TranslationKey, TranslationParameters } from '@/i18n';
import type { Annotation } from '@/store/slices/annotationsSlice';
import { AnnotationAnchoredPopover, AnnotationNoteField, MAX_NOTE_LEN } from './AnnotationAnchoredShell';

export interface AnnotationPopoverProps {
  annotation: Annotation;
  /** Anchor in canvas-relative pixel coordinates. */
  anchorX: number;
  anchorY: number;
  /** `AnnotationLayer`'s own canvas-sized layer element, passed as Radix's
   *  `collisionBoundary` so the popover clamps to the canvas rather than
   *  the whole window. */
  boundaryEl: HTMLElement | null;
  /** Resolved entity type, when the pin is anchored to a known IfcRoot. */
  entityType?: string | null;
  onSave: (note: string) => void;
  onDelete: () => void;
  onClose: () => void;
}

function formatRelativeTime(timestamp: number, t: (key: TranslationKey, params?: TranslationParameters) => string): string {
  const diff = Date.now() - timestamp;
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const week = 7 * day;
  if (diff < minute) return t('annotations.popover.relativeJustNow');
  if (diff < hour) return t('annotations.popover.relativeMinutesAgo', { count: Math.floor(diff / minute) });
  if (diff < day) return t('annotations.popover.relativeHoursAgo', { count: Math.floor(diff / hour) });
  if (diff < week) return t('annotations.popover.relativeDaysAgo', { count: Math.floor(diff / day) });
  return new Date(timestamp).toLocaleDateString();
}

export function AnnotationPopover({
  annotation,
  anchorX,
  anchorY,
  boundaryEl,
  entityType,
  onSave,
  onDelete,
  onClose,
}: AnnotationPopoverProps) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(annotation.note.length === 0);
  const [draft, setDraft] = useState(annotation.note);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Reset editor state when the popover is reused for a different annotation.
  if (useChanged([annotation.id, annotation.note])) {
    setEditing(annotation.note.length === 0);
    setDraft(annotation.note);
  }

  useEffect(() => {
    if (editing && textareaRef.current) {
      textareaRef.current.focus();
      textareaRef.current.select();
    }
  }, [editing]);

  const handleSave = useCallback(() => {
    onSave(draft);
    setEditing(false);
  }, [draft, onSave]);

  const handleCancel = useCallback(() => {
    setDraft(annotation.note);
    setEditing(false);
    if (annotation.note.length === 0) onClose();
  }, [annotation.note, onClose]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSave();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        handleCancel();
      }
    },
    [handleSave, handleCancel],
  );

  const overHardLimit = draft.length > MAX_NOTE_LEN;

  return (
    <AnnotationAnchoredPopover
      anchorX={anchorX}
      anchorY={anchorY}
      boundaryEl={boundaryEl}
      ariaLabel={t('annotations.popover.ariaLabel')}
      onDismiss={onClose}
      // Editing keeps the textarea's own Escape (cancel-the-edit, not close) in charge.
      onEscapeKeyDown={(e) => {
        if (editing) {
          e.preventDefault();
          handleCancel();
        }
      }}
      // The pin's own onClick toggles selection — ignore pointerdown on the same pin.
      onPointerDownOutside={(e) => {
        const realTarget = e.detail.originalEvent.target as HTMLElement | null;
        const closestPin = realTarget?.closest?.('[data-annotation-pin-id]');
        if (closestPin?.getAttribute('data-annotation-pin-id') === annotation.id) e.preventDefault();
      }}
      onOpenAutoFocus={(e) => {
        if (!editing) e.preventDefault();
      }}
    >
      {/* Header — entity context + close. */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border">
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-2 w-2 rounded-full bg-overlay-ink shrink-0" aria-hidden />
          <span className="font-mono text-xs uppercase tracking-wider text-popover-foreground truncate">
            {entityType ? entityType : t('annotations.popover.headerFallbackLabel')}
            {annotation.entityExpressId !== null && (
              <span className="ml-1 text-muted-foreground">#{annotation.entityExpressId}</span>
            )}
          </span>
        </div>
        <IconButton
          label={t('annotations.popover.closeButtonTitle')}
          className="h-5 w-5 p-0 text-muted-foreground hover:text-foreground"
          onClick={onClose}
        >
          <X className="h-3 w-3" />
        </IconButton>
      </div>

      {/* Body */}
      <div className="px-3 py-2.5">
        {editing ? (
          <>
            <AnnotationNoteField
              textareaRef={textareaRef}
              value={draft}
              onChange={setDraft}
              onKeyDown={handleKeyDown}
              ariaLabel={t('annotations.popover.placeholder')}
              placeholder={t('annotations.popover.placeholder')}
              keyHints={t('annotations.popover.keyHints')}
              rows={4}
            />
            <div className="mt-2 flex items-center justify-end gap-1">
              <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={handleCancel}>
                {t('annotations.popover.cancelButton')}
              </Button>
              <Button
                size="sm"
                className="h-7 px-2 text-xs border border-overlay-accent bg-overlay-accent-soft text-popover-foreground hover:bg-overlay-accent/25"
                onClick={handleSave}
                disabled={overHardLimit}
              >
                <Check className="h-3 w-3 mr-1" />
                {t('annotations.popover.saveButton')}
              </Button>
            </div>
          </>
        ) : (
          <>
            {annotation.note ? (
              <p className="font-mono text-xs leading-relaxed text-foreground whitespace-pre-wrap break-words max-h-48 overflow-y-auto">
                {annotation.note}
              </p>
            ) : (
              <p className="font-mono text-xs italic text-muted-foreground">
                {t('annotations.popover.emptyNoteHint')}
              </p>
            )}
            <div className="mt-2 pt-2 border-t border-border/60 flex items-center justify-between gap-2">
              <span className="text-xs font-mono uppercase tracking-wider text-muted-foreground">
                {formatRelativeTime(annotation.updatedAt, t)}
                {annotation.updatedAt !== annotation.createdAt && (
                  <span className="ml-1">{t('annotations.popover.editedSuffix')}</span>
                )}
              </span>
              <div className="flex items-center gap-0.5">
                <IconButton
                  label={t('annotations.popover.editButtonTitle')}
                  className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
                  onClick={() => setEditing(true)}
                >
                  <Pencil className="h-3 w-3" />
                </IconButton>
                <IconButton
                  label={t('annotations.popover.deleteButtonTitle')}
                  className="h-6 w-6 p-0 text-muted-foreground hover:text-danger hover:bg-danger-surface"
                  onClick={onDelete}
                >
                  <Trash2 className="h-3 w-3" />
                </IconButton>
              </div>
            </div>
          </>
        )}
      </div>
    </AnnotationAnchoredPopover>
  );
}
