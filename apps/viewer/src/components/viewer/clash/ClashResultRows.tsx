/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState } from 'react';
import { Ban, ChevronDown, ChevronRight, Focus, MessageSquare } from 'lucide-react';
import { isTouching, type Clash, type ClashElementRef } from '@ifc-lite/clash';
import { PlainButton } from '@/components/ui/plain-button';
import { Textarea } from '@/components/ui/textarea';
import type { ClashFocusMode } from '@/hooks/useClash';
import { useChanged } from '@/hooks/useChanged';
import { cn } from '@/lib/utils';
import { CLASH_REVIEW_CHOICES, type ClashReviewChoice } from '@/lib/clash/review-choice';
import { describeNativeClash as describeClash } from '@/lib/clash/clash-native-topic';
import type { ClashDisplayRow } from '@/lib/clash/display-rows';
import { useTranslation, type TranslationKey } from '@/i18n';
import { ModelBadge } from '../ModelBadge';
import { ClashGroupingCheckbox, RemoveFromClashGroupButton } from '../ClashManualGroupControls';
import { SEVERITY } from './severity';

export const clashRowKey = (r: ClashDisplayRow): string =>
  r.kind === 'group' ? `g:${r.key}` : r.kind === 'detail' ? `d:${r.clash.id}` : `c:${r.clash.id}`;

export const clashRowEstimateSize = (r: ClashDisplayRow): number =>
  r.kind === 'group' ? 32 : r.kind === 'detail' ? 214 : 52;

/** Side A / B dots: the `clash-a` / `clash-b` tokens the 3D view tints the
 *  focused pair with (#1277, #5490), so each row reads as its element. */
const SIDE_DOT_CLASS = ['bg-clash-a', 'bg-clash-b'] as const;

/** Review-status presentation (#1468). Colours are orthogonal to severity: ok
 *  = resolved, info = accepted, accent = still open (the attention default), muted = ignored. */
export const REVIEW_STATUS: Record<ClashReviewChoice, { labelKey: TranslationKey; color: string }> = {
  open: { labelKey: 'clashPanel.reviewStatus.open', color: 'var(--color-overlay-accent)' },
  resolved: { labelKey: 'clashPanel.reviewStatus.resolved', color: 'var(--color-status-ok)' },
  accepted: { labelKey: 'clashPanel.reviewStatus.accepted', color: 'var(--color-status-info)' },
  ignored: { labelKey: 'clashPanel.reviewStatus.ignored', color: 'var(--color-overlay-ink-muted)' },
};

/** A review status colour at `percent` strength, for the wash and edge of its chip. */
export function reviewStatusTint(status: ClashReviewChoice, percent: number): string {
  return `color-mix(in srgb, ${REVIEW_STATUS[status].color} ${percent}%, transparent)`;
}

function shortName(key: string): string {
  return key.length > 10 ? `${key.slice(0, 8)}…` : key;
}

function formatDistance(distance: number): string {
  return distance < 0 ? `−${Math.abs(distance).toFixed(3)}m` : `${distance.toFixed(3)}m`;
}

/**
 * Per-clash review controls shown in an expanded row (#1468): a 3-way status
 * toggle plus an optional comment. Module-level (not nested in ClashPanel) so it
 * keeps its local comment draft across the parent's re-renders; the draft commits
 * to the store on blur. Resetting to Open with an empty comment drops the review.
 */
function ClashReviewControls({
  status,
  comment,
  onStatus,
  onComment,
}: {
  status: ClashReviewChoice;
  comment: string;
  onStatus: (s: ClashReviewChoice) => void;
  onComment: (text: string) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(comment);
  // Re-sync if the stored comment changes from elsewhere (e.g. a status reset).
  if (useChanged([comment])) setDraft(comment);
  const commit = () => {
    if (draft.trim() !== comment.trim()) onComment(draft);
  };
  return (
    <div className="mt-0.5 space-y-1.5 px-7 pb-1.5">
      <div className="flex items-center gap-2">
        <span className="shrink-0 text-2xs uppercase tracking-wide text-muted-foreground">{t('clashPanel.review.label')}</span>
        <div className="inline-flex overflow-hidden rounded-md border border-border text-2xs">
          {CLASH_REVIEW_CHOICES.map((s) => (
            <PlainButton
              key={s}
              onClick={() => onStatus(s)}
              className={cn(
                'px-2 py-0.5 transition-colors',
                status === s ? 'font-medium text-background' : 'text-muted-foreground hover:bg-muted',
              )}
              style={status === s ? { background: REVIEW_STATUS[s].color } : undefined}
            >
              {t(REVIEW_STATUS[s].labelKey)}
            </PlainButton>
          ))}
        </div>
      </div>
      <Textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        placeholder={t('clashPanel.review.commentPlaceholder')}
        aria-label={t('clashPanel.review.commentLabel')}
        maxLength={2000}
        rows={2}
        className="min-h-0 resize-y rounded border-border px-2 py-1 text-2xs text-foreground shadow-none"
      />
    </div>
  );
}

/** "Everything touching this class" — one button per distinct class of the clash. */
function ExcludeAnyButton({ tag, count, onExclude }: { tag: string; count: number; onExclude: () => void }) {
  const { t } = useTranslation();
  return (
    <PlainButton
      onClick={onExclude}
      title={t('clashPanel.exclude.anyTagTooltip', { tag })}
      className="rounded border border-dashed border-border px-1.5 py-0.5 text-2xs hover:bg-muted"
    >
      {t('clashPanel.exclude.anyButton', { tag })}
      {count > 1 && <span className="ml-1 tabular-nums text-muted-foreground">({count})</span>}
    </PlainButton>
  );
}

/** The exclusion actions offered on an expanded clash, narrowest label last. */
function ClashExclusionActions({
  clash,
  typeAnyCountOf,
  typePairCount,
  onExcludeTypeAny,
  onExcludeTypePair,
  onExcludeElementPair,
}: {
  clash: Clash;
  typeAnyCountOf: (tag: string) => number;
  typePairCount: number;
  onExcludeTypeAny: (tag: string) => void;
  onExcludeTypePair: () => void;
  onExcludeElementPair: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-7 pt-1.5">
      <Ban className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
      <span className="text-2xs text-muted-foreground">{t('clashPanel.exclude.header')}</span>
      <ExcludeAnyButton tag={clash.a.tag} count={typeAnyCountOf(clash.a.tag)} onExclude={() => onExcludeTypeAny(clash.a.tag)} />
      {clash.b.tag !== clash.a.tag && (
        <ExcludeAnyButton tag={clash.b.tag} count={typeAnyCountOf(clash.b.tag)} onExclude={() => onExcludeTypeAny(clash.b.tag)} />
      )}
      <PlainButton
        onClick={onExcludeTypePair}
        title={t('clashPanel.exclude.pairTooltip', { tagA: clash.a.tag, tagB: clash.b.tag })}
        className="rounded border border-border px-1.5 py-0.5 text-2xs hover:bg-muted"
      >
        {t('clashPanel.exclude.pairButton', { tagA: clash.a.tag, tagB: clash.b.tag })}
        {typePairCount > 1 && <span className="ml-1 tabular-nums text-muted-foreground">({typePairCount})</span>}
      </PlainButton>
      <PlainButton
        onClick={onExcludeElementPair}
        title={t('clashPanel.exclude.elementTooltip')}
        className="rounded border border-border px-1.5 py-0.5 text-2xs hover:bg-muted"
      >
        {t('clashPanel.exclude.elementButton')}
      </PlainButton>
    </div>
  );
}

/** One side (A or B) of a clash inside the expanded row (#1276). */
function ClashElementRow({
  el,
  side,
  modelCount,
  focusMode,
  onSelectElement,
}: {
  el: ClashElementRef;
  side: 0 | 1;
  modelCount: number;
  focusMode: ClashFocusMode;
  onSelectElement: (el: ClashElementRef, mode: ClashFocusMode) => void;
}) {
  return (
    <PlainButton
      row
      onClick={() => onSelectElement(el, focusMode)}
      title={`${el.tag} · ${el.name ?? el.key}`}
      className="flex items-center gap-2 py-1 pl-7 pr-3 hover:bg-muted/50"
    >
      <span data-clash-side={side === 0 ? 'a' : 'b'} className={cn('h-2 w-2 rounded-full shrink-0', SIDE_DOT_CLASS[side])} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-2xs text-foreground">{el.tag}</div>
        <div className="truncate text-2xs text-muted-foreground">{el.name ?? shortName(el.key)}</div>
        {/* Federated clashes carry each side's source model (#1591); show it
            only in a federation so single-model lists stay uncluttered. */}
        {modelCount > 1 && <ModelBadge modelId={el.model} className="mt-0.5 max-w-full" />}
      </div>
      <Focus className="h-3 w-3 shrink-0 text-muted-foreground" />
    </PlainButton>
  );
}

/** Expanded detail row for a single clash: summary, A/B element buttons, exclusions, and review controls. */
export function ClashDetailRow({
  clash,
  modelCount,
  focusMode,
  typeAnyCountOf,
  typePairCount,
  status,
  comment,
  onSelectElement,
  onExcludeTypeAny,
  onExcludeTypePair,
  onExcludeElementPair,
  onStatus,
  onComment,
}: {
  clash: Clash;
  modelCount: number;
  focusMode: ClashFocusMode;
  typeAnyCountOf: (tag: string) => number;
  typePairCount: number;
  status: ClashReviewChoice;
  comment: string;
  onSelectElement: (el: ClashElementRef, mode: ClashFocusMode) => void;
  onExcludeTypeAny: (tag: string) => void;
  onExcludeTypePair: () => void;
  onExcludeElementPair: () => void;
  onStatus: (s: ClashReviewChoice) => void;
  onComment: (text: string) => void;
}) {
  return (
    <div className="border-t border-border/40 pb-1.5">
      <div className="px-7 py-1 text-2xs text-muted-foreground">{describeClash(clash)}</div>
      <ClashElementRow el={clash.a} side={0} modelCount={modelCount} focusMode={focusMode} onSelectElement={onSelectElement} />
      <ClashElementRow el={clash.b} side={1} modelCount={modelCount} focusMode={focusMode} onSelectElement={onSelectElement} />
      <ClashExclusionActions
        clash={clash}
        typeAnyCountOf={typeAnyCountOf}
        typePairCount={typePairCount}
        onExcludeTypeAny={onExcludeTypeAny}
        onExcludeTypePair={onExcludeTypePair}
        onExcludeElementPair={onExcludeElementPair}
      />
      <ClashReviewControls
        status={status}
        comment={comment}
        onStatus={onStatus}
        onComment={onComment}
      />
    </div>
  );
}

/** Compact clash list row: grouping checkbox, expand toggle, summary button, focus toggle, and optional group removal. */
export function ClashPairRow({
  clash,
  manualGroupId,
  selected,
  checked,
  expanded,
  focusMode,
  reviewStatus,
  hasComment,
  onToggleChecked,
  onToggleExpand,
  onFocus,
  onRemoveFromGroup,
}: {
  clash: Clash;
  manualGroupId: string | undefined;
  selected: boolean;
  checked: boolean;
  expanded: boolean;
  focusMode: ClashFocusMode;
  reviewStatus: ClashReviewChoice;
  hasComment: boolean;
  onToggleChecked: (checked: boolean) => void;
  onToggleExpand: () => void;
  onFocus: (mode: ClashFocusMode) => void;
  onRemoveFromGroup: (groupId: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <div className={cn('flex w-full items-stretch border-t border-border/40 text-xs', selected && 'bg-primary/10')}>
      <ClashGroupingCheckbox clash={clash} checked={checked} onChange={onToggleChecked} />
      <PlainButton
        onClick={onToggleExpand}
        aria-expanded={expanded}
        title={expanded ? t('clashPanel.rowCollapseTooltip') : t('clashPanel.rowShowBothTooltip')}
        className="flex items-center pl-2 pr-1 text-muted-foreground hover:text-foreground"
      >
        {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
      </PlainButton>
      <PlainButton
        onClick={() => onFocus(focusMode)}
        className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-1 text-left hover:bg-muted/50"
      >
        <span className="self-stretch w-0.5 rounded-full shrink-0" style={{ background: SEVERITY[clash.severity].color }} />
        <div className="min-w-0 flex-1">
          <div className="truncate">
            <span className="text-foreground">{clash.a.tag}</span>
            <span className="text-muted-foreground"> × </span>
            <span className="text-foreground">{clash.b.tag}</span>
            {isTouching(clash) && (
              <span className="ml-1.5 rounded bg-muted px-1 py-0.5 text-2xs uppercase tracking-wide text-muted-foreground">{t('clashPanel.touchBadge')}</span>
            )}
          </div>
          <div className="truncate text-2xs text-muted-foreground">
            {clash.a.name ?? shortName(clash.a.key)} ↔ {clash.b.name ?? shortName(clash.b.key)}
          </div>
        </div>
        {reviewStatus !== 'open' && (
          <span
            className="shrink-0 rounded-full px-1.5 py-0.5 text-2xs font-medium"
            style={{ background: reviewStatusTint(reviewStatus, 12), color: REVIEW_STATUS[reviewStatus].color }}
          >
            {t(REVIEW_STATUS[reviewStatus].labelKey)}
          </span>
        )}
        {hasComment && (
          <MessageSquare className="h-3 w-3 shrink-0 text-muted-foreground" aria-label={t('clashPanel.hasCommentAriaLabel')} />
        )}
        <span className="shrink-0 tabular-nums text-muted-foreground">{formatDistance(clash.distance)}</span>
      </PlainButton>
      <PlainButton
        onClick={() => onFocus(focusMode === 'highlight' ? 'isolate' : focusMode)}
        title={focusMode === 'ghost' ? t('clashPanel.focusToggleGhostTooltip') : t('clashPanel.focusToggleIsolateTooltip')}
        className="flex items-center px-2 text-muted-foreground hover:text-foreground"
      >
        <Focus className="h-3.5 w-3.5" />
      </PlainButton>
      {manualGroupId && (
        <RemoveFromClashGroupButton onClick={() => onRemoveFromGroup(manualGroupId)} />
      )}
    </div>
  );
}
