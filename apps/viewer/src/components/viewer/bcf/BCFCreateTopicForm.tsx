/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * BCFCreateTopicForm - Topic create/edit form for the BCF panel.
 *
 * Exposes the full BCF topic field set (type, status, priority, assignee, due
 * date, labels) plus an optional viewpoint snapshot preview. The snapshot
 * section only appears when the parent wires snapshot capture (`onCaptureSnapshot`),
 * since the image comes from the live WebGPU canvas the parent owns.
 *
 * Reused for editing: pass `initialTopic` to seed every field from an existing
 * topic and set `heading`/`submitLabel` to relabel the form (#1461).
 */

import React, { useCallback, useState } from 'react';
import { X, Camera, RefreshCw, ImageOff } from 'lucide-react';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import type { BCFExtensions, BCFTopic } from '@ifc-lite/bcf';
import { useTranslation } from '@/i18n';
import { TOPIC_TYPES, TOPIC_STATUSES, PRIORITIES } from './bcfHelpers';

// ============================================================================
// Types
// ============================================================================

export interface BCFCreateTopicFormProps {
  extensions?: BCFExtensions;
  onSubmit: (topic: Partial<BCFTopic>, options?: { includeSnapshot: boolean }) => void;
  onCancel: () => void;
  author: string;
  /** Pre-fill the title (e.g. when raising a topic from a detected change). */
  initialTitle?: string;
  /** Pre-fill the description. */
  initialDescription?: string;
  /**
   * Seed every field from an existing topic to edit it in place (#1461). Takes
   * precedence over `initialTitle`/`initialDescription`. Pair with `heading`
   * and `submitLabel` to relabel the form for editing.
   */
  initialTopic?: BCFTopic | null;
  /** Heading shown at the top of the form (default "New issue"). */
  heading?: string;
  /** Submit button label (default "Create issue"). */
  submitLabel?: string;
  /**
   * Snapshot preview as a data URL. When this OR `onCaptureSnapshot` is provided
   * the form shows a viewpoint-snapshot section with an "attach" toggle.
   */
  snapshot?: string | null;
  /** (Re)capture the viewpoint snapshot from the current view. */
  onCaptureSnapshot?: () => void;
  /** True while a snapshot capture is in flight (shows a spinner, disables recapture). */
  capturingSnapshot?: boolean;
  /** True while the parent is still handling a submit; the submit button is disabled (C-2). */
  submitting?: boolean;
}

// ============================================================================
// Component
// ============================================================================

export function BCFCreateTopicForm({
  onSubmit,
  onCancel,
  author: _author,
  extensions,
  initialTitle = '',
  initialDescription = '',
  initialTopic = null,
  heading,
  submitLabel,
  snapshot,
  onCaptureSnapshot,
  capturingSnapshot = false,
  submitting = false,
}: BCFCreateTopicFormProps) {
  const { t } = useTranslation();
  // Callers (BCFPanel) may pass a translated override for editing; the
  // create-form default is resolved here rather than baked into the prop
  // default so it re-translates on a live locale switch too.
  const effectiveHeading = heading ?? t('bcf.createForm.newTopicHeading');
  const effectiveSubmitLabel = submitLabel ?? t('bcf.createForm.createTopicSubmitLabel');
  // Keep the original ISO due date so an edit that doesn't touch the date can
  // round-trip it intact (the date input only sees YYYY-MM-DD). (#1461)
  const initialDueDate = initialTopic?.dueDate;
  const [title, setTitle] = useState(initialTopic?.title ?? initialTitle);
  const [description, setDescription] = useState(initialTopic?.description ?? initialDescription);
  const types = extensions?.topicTypes?.length ? extensions.topicTypes : TOPIC_TYPES;
  const statuses = extensions?.topicStatuses?.length ? extensions.topicStatuses : TOPIC_STATUSES;
  const priorities = extensions?.priorities?.length ? extensions.priorities : PRIORITIES;
  // Never assign a different status or priority as a side effect of editing the title.
  const [topicType, setTopicType] = useState(initialTopic?.topicType ?? (initialTopic && extensions ? '' : types[0]));
  const initialStatus = statuses.find(status => /^(active|open)$/i.test(status)) ?? statuses[0];
  const [topicStatus, setTopicStatus] = useState(initialTopic?.topicStatus ?? (initialTopic && extensions ? '' : initialStatus));
  const [priority, setPriority] = useState(initialTopic?.priority ?? (extensions ? '' : 'Medium'));
  const [assignedTo, setAssignedTo] = useState(initialTopic?.assignedTo ?? '');
  // `<input type="date">` wants a bare YYYY-MM-DD; topics may carry a full ISO timestamp.
  const [dueDate, setDueDate] = useState((initialDueDate ?? '').split('T')[0]);
  const [labels, setLabels] = useState((initialTopic?.labels ?? []).join(', '));
  const [includeSnapshot, setIncludeSnapshot] = useState(true);

  // Snapshot is offered only when the parent can capture it from the canvas.
  const snapshotCapable = Boolean(onCaptureSnapshot);

  const handleSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      if (!title.trim()) return;
      // A field the user left alone goes back exactly as it came: its label may
      // contain a comma, and trimming it would publish an edit nobody made.
      const initialLabels = initialTopic?.labels ?? [];
      const parsedLabels = labels === initialLabels.join(', ')
        ? initialLabels
        : labels.split(',').map((l) => l.trim()).filter(Boolean);
      const kept = (value: string, initial: string | undefined) =>
        value === initial ? value : value.trim() || undefined;
      onSubmit(
        {
          title: kept(title, initialTopic?.title),
          description: kept(description, initialTopic?.description),
          topicType: topicType || undefined,
          topicStatus: topicStatus || undefined,
          priority: priority || undefined,
          assignedTo: kept(assignedTo, initialTopic?.assignedTo),
          // Round-trip the original ISO timestamp when the date is unchanged, so
          // editing another field doesn't drop an imported topic's time/offset.
          dueDate:
            dueDate && initialDueDate && dueDate === initialDueDate.split('T')[0]
              ? initialDueDate
              : dueDate || undefined,
          labels: parsedLabels.length ? parsedLabels : undefined,
        },
        { includeSnapshot: snapshotCapable && includeSnapshot },
      );
    },
    [title, description, topicType, topicStatus, priority, assignedTo, dueDate, labels, includeSnapshot, snapshotCapable, initialDueDate, initialTopic, onSubmit],
  );

  return (
    <form onSubmit={handleSubmit} className="p-3 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-medium">{effectiveHeading}</h3>
        <Button variant="ghost" size="sm" type="button" aria-label={t('common.close')} onClick={onCancel}>
          <X className="h-4 w-4" />
        </Button>
      </div>

      <div className="space-y-2">
        <Label htmlFor="title">{t('bcf.createForm.titleLabel')}</Label>
        <Input
          id="title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t('bcf.createForm.titlePlaceholder')}
          required
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="description">{t('bcf.createForm.descriptionLabel')}</Label>
        <Textarea
          id="description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t('bcf.createForm.descriptionPlaceholder')}
          className="min-h-20"
        />
      </div>

      {/* Viewpoint snapshot — only when the parent provides canvas capture. */}
      {snapshotCapable && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label className="flex items-center gap-1.5 cursor-pointer select-none">
              <Checkbox
                checked={includeSnapshot}
                onCheckedChange={setIncludeSnapshot}
              />
              <Camera className="h-3.5 w-3.5" />
              {t('bcf.createForm.attachSnapshot')}
            </Label>
            {includeSnapshot && (
              <Button
                variant="ghost"
                size="sm"
                type="button"
                className="h-7 px-2 text-xs gap-1.5"
                onClick={onCaptureSnapshot}
                disabled={capturingSnapshot}
              >
                {capturingSnapshot ? <Spinner size="sm" /> : <RefreshCw className="h-3.5 w-3.5" />}
                {t('bcf.createForm.recapture')}
              </Button>
            )}
          </div>
          {includeSnapshot && (
            <div className="rounded-md border border-border overflow-hidden bg-muted/40 aspect-video flex items-center justify-center">
              {capturingSnapshot && !snapshot ? (
                <Spinner size="lg" className="text-muted-foreground" />
              ) : snapshot ? (
                <img src={snapshot} alt={t('bcf.createForm.snapshotAlt')} className="w-full h-full object-contain" />
              ) : (
                <div className="flex flex-col items-center gap-1 text-muted-foreground text-xs">
                  <ImageOff className="h-5 w-5" />
                  {t('bcf.createForm.noSnapshot')}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label>{t('bcf.createForm.typeLabel')}</Label>
          <Select value={topicType} onValueChange={setTopicType}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {types.filter(Boolean).map((type) => (
                <SelectItem key={type} value={type}>
                  {type}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <Label>{t('bcf.createForm.statusLabel')}</Label>
          <Select value={topicStatus} onValueChange={setTopicStatus}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {statuses.filter(Boolean).map((s) => (
                <SelectItem key={s} value={s}>
                  {s}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <Label>{t('bcf.createForm.priorityLabel')}</Label>
          <Select value={priority} onValueChange={setPriority}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {priorities.filter(Boolean).map((p) => (
                <SelectItem key={p} value={p}>
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <Label htmlFor="dueDate">{t('bcf.createForm.dueDateLabel')}</Label>
          <Input id="dueDate" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="assignedTo">{t('bcf.createForm.assigneeLabel')}</Label>
        <Input
          id="assignedTo"
          value={assignedTo}
          onChange={(e) => setAssignedTo(e.target.value)}
          placeholder={t('bcf.createForm.assigneePlaceholder')}
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="labels">{t('bcf.createForm.labelsLabel')}</Label>
        <Input
          id="labels"
          value={labels}
          onChange={(e) => setLabels(e.target.value)}
          placeholder={t('bcf.createForm.labelsPlaceholder')}
        />
      </div>

      {/* The form is longer than the panel; its actions stay in sight while the fields scroll. */}
      <div className="sticky bottom-0 -mx-3 -mb-3 flex justify-end gap-2 border-t border-border bg-background px-3 py-2.5">
        <Button variant="outline" type="button" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" disabled={submitting || !title.trim()}>
          {effectiveSubmitLabel}
        </Button>
      </div>
    </form>
  );
}
