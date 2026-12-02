/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One status vocabulary for results, artifacts and jobs (U02, #6925).
 *
 * Proposal/artifact states (Draft, Ready to review, Applying, Applied,
 * Partial, Stale, Failed) and run outcomes (Complete, Running, Cancelled,
 * Interrupted, ...) share one chip so the same word always looks the same.
 * Every chip carries an icon AND its label; colour is never the only signal.
 * There is deliberately no score: a chip states an outcome, not a grade.
 */

import type { ComponentType } from 'react';
import {
  AlertTriangle, Ban, CheckCircle2, CircleDashed, CircleMinus, Clock, FilePen, HelpCircle, PauseCircle,
  CircleDot, ShieldAlert, XCircle,
} from 'lucide-react';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { useTranslation, type TranslationKey } from '@/i18n';

export type ResultStatus =
  | 'complete' | 'partial' | 'failed' | 'running' | 'stale' | 'cancelled' | 'interrupted'
  | 'queued' | 'uncertain' | 'blocked' | 'unsupported'
  | 'draft' | 'ready' | 'applying' | 'applied';

type Tone = 'neutral' | 'progress' | 'ready' | 'good' | 'warn' | 'bad';

/** `null`: the shared spinner (running work). */
const STATUS: Record<ResultStatus, { labelKey: TranslationKey; icon: ComponentType<{ className?: string }> | null; tone: Tone }> = {
  complete: { labelKey: 'resultStatus.complete', icon: CheckCircle2, tone: 'good' },
  partial: { labelKey: 'resultStatus.partial', icon: AlertTriangle, tone: 'warn' },
  failed: { labelKey: 'resultStatus.failed', icon: XCircle, tone: 'bad' },
  running: { labelKey: 'resultStatus.running', icon: null, tone: 'progress' },
  stale: { labelKey: 'resultStatus.stale', icon: Clock, tone: 'warn' },
  cancelled: { labelKey: 'resultStatus.cancelled', icon: CircleMinus, tone: 'neutral' },
  interrupted: { labelKey: 'resultStatus.interrupted', icon: PauseCircle, tone: 'warn' },
  queued: { labelKey: 'resultStatus.queued', icon: CircleDashed, tone: 'neutral' },
  uncertain: { labelKey: 'resultStatus.uncertain', icon: HelpCircle, tone: 'warn' },
  blocked: { labelKey: 'resultStatus.blocked', icon: ShieldAlert, tone: 'bad' },
  unsupported: { labelKey: 'resultStatus.unsupported', icon: Ban, tone: 'neutral' },
  draft: { labelKey: 'resultStatus.draft', icon: FilePen, tone: 'neutral' },
  ready: { labelKey: 'resultStatus.ready', icon: CircleDot, tone: 'ready' },
  applying: { labelKey: 'resultStatus.applying', icon: null, tone: 'progress' },
  applied: { labelKey: 'resultStatus.applied', icon: CheckCircle2, tone: 'good' },
};

/** IFClite chips: status reads from fill, pattern and the word, never hue.
 *  Failed is solid ink, passed an outline, in progress hatched, ready (to
 *  apply) a dashed ink outline, a warning a solid ink outline; neutral states
 *  (queued, cancelled, a draft) have no frame at all, only the muted word.
 *  Every tone differs from every other in its frame, fill or pattern, not
 *  only in the colour of its word. */
const TONE: Record<Tone, string> = {
  neutral: 'border-transparent text-muted-foreground',
  progress: 'status-hatch border-line-strong bg-background text-foreground',
  ready: 'border-dashed border-foreground text-foreground',
  good: 'border-line-strong text-foreground',
  warn: 'border-foreground text-foreground',
  bad: 'border-foreground bg-foreground text-background',
};

export function StatusChip({ status, className }: { status: ResultStatus; className?: string }) {
  const { t } = useTranslation();
  const { labelKey, icon: Icon, tone } = STATUS[status];
  return (
    <span
      data-status={status}
      className={cn('inline-flex shrink-0 items-center gap-1 border px-1.5 py-px font-mono text-2xs', TONE[tone], className)}
    >
      {Icon ? <Icon className="h-3 w-3" aria-hidden="true" /> : <Spinner size="xs" />}
      {t(labelKey)}
    </span>
  );
}
