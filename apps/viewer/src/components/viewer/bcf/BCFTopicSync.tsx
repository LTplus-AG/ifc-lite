/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The visible half of the BCF server sync state (#16003): the mark on each
 * topic and the "publish all changes" bar above the list.
 */

import { CheckCircle2, CircleMinus, CloudUpload, UploadCloud, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation, type TranslationKey } from '@/i18n';
import type { PanelBatchOutcome, PanelBatchStop } from '@/lib/bcf-publication/panel-batch';
import type { PanelSyncStatus } from '@/lib/bcf-publication/panel-sync-status';
import type { BcfPanelSync } from './useBcfPanelSync';

/** Red, green and gray as #16003 asks for. Each state also has its own icon and words. */
const MARK: Record<PanelSyncStatus, { icon: LucideIcon; tone: string; label: TranslationKey }> = {
  unpublished: { icon: UploadCloud, tone: 'text-status-danger', label: 'bcf.topicSync.unpublished' },
  published: { icon: CheckCircle2, tone: 'text-status-ok', label: 'bcf.topicSync.published' },
  unchanged: { icon: CircleMinus, tone: 'text-muted-foreground', label: 'bcf.topicSync.unchanged' },
};

export function TopicSyncMark({ status }: { status: PanelSyncStatus | undefined }) {
  const { t } = useTranslation();
  if (!status) return null;
  const { icon: Icon, tone, label } = MARK[status];
  return (
    <span title={t(label)} data-sync-status={status} className={`shrink-0 ${tone}`}>
      <Icon className="h-4 w-4" aria-hidden />
      <span className="sr-only">{t(label)}</span>
    </span>
  );
}

const STOPPED = {
  target: 'bcf.topicPublish.reconnect', storage: 'bcf.topicSync.stoppedStorage', connection: 'bcf.topicSync.stoppedConnection',
} as const satisfies Record<PanelBatchStop, TranslationKey>;

export function PublishAllBar({ sync }: { sync: BcfPanelSync }) {
  const { t } = useTranslation();
  const { unpublished, connected, busy, progress, outcome } = sync;
  return (
    <div className="space-y-1 border-b border-border px-3 py-2 text-xs">
      <Button size="sm" variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={!connected || busy || unpublished === 0} onClick={sync.publishAll}>
        <CloudUpload className="h-4 w-4" aria-hidden />
        {t('bcf.topicSync.publishAll', { count: unpublished })}
      </Button>
      {/* Always mounted, so progress and result are announced. */}
      <output className="block space-y-1 empty:hidden">
        {progress && <span className="block tabular-nums">{t('bcf.topicSync.progress', { current: progress.current, total: progress.total })}</span>}
        {!connected && !outcome?.stopped && <span className="block">{t('bcf.topicPublish.reconnect')}</span>}
        {outcome && <Summary outcome={outcome} />}
      </output>
      {outcome && outcome.problems.length > 0 && <Problems problems={outcome.problems} />}
    </div>
  );
}

function Summary({ outcome }: { outcome: PanelBatchOutcome }) {
  const { t } = useTranslation();
  const { published, problems, local, changed, remaining, stopped } = outcome;
  const refused = problems.filter(problem => problem.kind === 'refused').length;
  return (
    <>
      <span className="block tabular-nums">{t('bcf.topicSync.outcome', {
        published, refused, decision: problems.length - refused, unsent: local + changed + remaining,
      })}</span>
      {stopped && <span className="block">{t(STOPPED[stopped])}</span>}
      {changed > 0 && <span className="block">{t('bcf.topicSync.changed')}</span>}
      {local > 0 && <span className="block">{t('bcf.topicSync.local')}</span>}
    </>
  );
}

function Problems({ problems }: Pick<PanelBatchOutcome, 'problems'>) {
  const { t } = useTranslation();
  return (
    <ul className="max-h-40 list-disc space-y-1 overflow-y-auto pl-4">
      {problems.map(({ guid, title, kind, issues }) => (
        <li key={guid} className="break-words">
          {t(kind === 'refused' ? 'bcf.topicSync.refused' : 'bcf.topicSync.decision', { topic: title })}
          {issues.map((issue, index) => (
            <span key={index} className="block">{t(`bcfDrafts.preflight.${issue.kind}`, {
              field: issue.field ?? '', value: issue.value ?? '', type: issue.topicType ?? '',
              topic: title, allowed: issue.allowed?.join(', ') || t('bcfDrafts.preflight.none'),
            })}</span>
          ))}
        </li>
      ))}
    </ul>
  );
}
