/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One outbox entry with its state, receipt and the only actions its state
 * allows (#6896): an unknown outcome can be checked against the server, a
 * checked candidate chosen, or — after a check found nothing — sent again.
 * For a panel topic every candidate can also be ruled out, which closes the entry,
 * unless the server may hold matches that are not listed.
 * There is no "retry" for an unknown outcome.
 */

import { useState } from 'react';
import { useAsyncRun } from '@/hooks/useAsyncRun';
import { Button } from '@/components/ui/button';
import { useTranslation, type TranslationKey } from '@/i18n';
import { checkEntry, rejectCandidates, requeueAfterCheck, resolveWithCandidate, settleRemoteConflict } from '@/lib/bcf-publication/outbox-check';
import { bcfTopicNumber } from '@/lib/bcf-topic-number';
import { failureRefusal, noteRefusal } from '@/lib/bcf-publication/outbox-text';
import { refusal, RefusalError, shownRefusal, type Refusal } from '@/lib/refusal';
import { startupRefusal } from '@/lib/startup-refusals';
import type { PublicationConnection } from '@/lib/bcf-publication/outbox-dispatch';
import type { BcfPublication, OutboxEntry } from '@/lib/bcf-publication/outbox-types';

const STATE_KEYS = {
  queued: 'bcfDrafts.state.queued', sending: 'bcfDrafts.state.sending', done: 'bcfDrafts.state.done',
  failed: 'bcfDrafts.state.failed', uncertain: 'bcfDrafts.state.uncertain', blocked: 'bcfDrafts.state.blocked',
} as const satisfies Record<OutboxEntry['state'], TranslationKey>;
const OPERATION_KEYS = {
  createTopic: 'bcfDrafts.operation.createTopic', updateTopic: 'bcfDrafts.operation.updateTopic',
  createComment: 'bcfDrafts.operation.createComment', createViewpoint: 'bcfDrafts.operation.createViewpoint',
} as const satisfies Record<OutboxEntry['operation'], TranslationKey>;
const STATE_TONE: Record<OutboxEntry['state'], string> = {
  queued: 'text-muted-foreground', sending: 'text-muted-foreground', done: 'text-ok',
  failed: 'text-danger', uncertain: 'text-warn', blocked: 'text-warn',
};

export interface BCFOutboxEntryProps {
  record: BcfPublication;
  entry: OutboxEntry;
  label: string;
  /** Null when not connected to this record's server and account. */
  connection: PublicationConnection | null;
  /** False when rendered outside a live panel destination (for example OutboxAttention after reload). */
  allowOverwrite?: boolean;
}

function serverHostOf(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.host ? parsed.host : undefined;
  } catch { /* swallow-ok: non-absolute serverUrl uses neutral fallback */ return undefined; }
}

/** Summarize an outbox entry action failure by status and host without surfacing raw server URLs or bodies. */
function entryActionRefusal(cause: unknown, serverUrl: string): Refusal {
  if (cause instanceof RefusalError) return cause.refusal;
  const host = serverHostOf(serverUrl);
  const status = cause instanceof Error ? Reflect.get(cause, 'status') : undefined;
  if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) {
    return host
      ? startupRefusal('bcf.serverStatus', { host, status })
      : startupRefusal('bcf.serverStatusNoHost', { status });
  }
  return host
    ? startupRefusal('bcf.serverUnreachable', { host })
    : startupRefusal('bcf.serverUnreachableNoHost');
}

export function BCFOutboxEntry({ record, entry, label, connection, allowOverwrite = true }: BCFOutboxEntryProps) {
  const { t } = useTranslation();
  // One entry action at a time (C-2): a same-tick double press is refused
  // before it settles, checks or requeues the entry twice.
  const flight = useAsyncRun();
  const busy = flight.busy;
  const [error, setError] = useState<Refusal | null>(null);
  const run = (work: () => Promise<unknown>) => flight.start(async () => {
    setError(null);
    try { await work(); }
    catch (cause) {
      const safe = entryActionRefusal(cause, record.target.serverUrl);
      console.warn('[BCF outbox] Entry action failed:', safe.reason);
      setError(safe);
    }
  });
  const checkable = entry.state === 'uncertain' || entry.state === 'blocked' && entry.blocked === 'imported';
  const check = entry.check;
  const canRuleOut = checkable && record.origin === 'panel' && check?.result === 'ambiguous';
  const note = check && noteRefusal(check);
  const serverHost = serverHostOf(record.target.serverUrl);
  const name = [(entry.receipt && bcfTopicNumber(entry.receipt)) ?? bcfTopicNumber(entry), label].filter(Boolean).join(' ');
  return (
    <li className="flex flex-col gap-0.5 border-b border-border/50 py-1 last:border-0">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate" title={name}>{t(OPERATION_KEYS[entry.operation])} · {name}</span>
        <span className={STATE_TONE[entry.state]}>{t(STATE_KEYS[entry.state])}</span>
      </div>
      {entry.receipt && <span className="text-2xs text-muted-foreground">{t(`bcfDrafts.receipt.${entry.receipt.evidence}`, { guid: entry.receipt.remoteGuid })}</span>}
      {entry.failure && entry.state !== 'done' && <span className="text-2xs text-muted-foreground">{shownRefusal(failureRefusal(entry.failure), t)}</span>}
      {entry.blocked === 'imported' && <span className="text-2xs">{t('bcfDrafts.entry.imported')}</span>}
      {entry.blocked === 'remote-conflict' && (
        <div className="flex flex-wrap items-center gap-1 text-2xs">
          <span>{t('bcfDrafts.entry.remoteConflict')}</span>
          {allowOverwrite && (
            <Button size="sm" variant="outline" className="h-6 px-2 text-2xs" disabled={busy}
              onClick={() => void run(() => settleRemoteConflict(record.id, entry.id, 'overwrite'))}>{t('bcfDrafts.entry.overwrite')}</Button>
          )}
          <Button size="sm" variant="outline" className="h-6 px-2 text-2xs" disabled={busy}
            onClick={() => void run(() => settleRemoteConflict(record.id, entry.id, 'discard'))}>{t('bcfDrafts.entry.discard')}</Button>
        </div>
      )}
      {checkable && (
        <div className="flex flex-wrap items-center gap-1 text-2xs">
          <Button size="sm" variant="outline" className="h-6 px-2 text-2xs" disabled={busy || !connection}
            title={connection ? undefined : serverHost
              ? t('bcfDrafts.entry.connectFirst', { server: serverHost })
              : t('bcfDrafts.entry.connectFirstNoHost')}
            onClick={() => void run(async () => {
              if (!connection) return;
              const outcome = await checkEntry(record.id, entry.id, connection);
              if (!outcome.ok) setError(refusal('bcfDrafts.entry.actionNotSaved'));
            })}>
            {t('bcfDrafts.entry.check')}
          </Button>
          {check?.result === 'absent' && connection && (
            <Button size="sm" variant="outline" className="h-6 px-2 text-2xs" disabled={busy}
              onClick={() => void run(async () => {
                const outcome = await requeueAfterCheck(record.id, entry.id, connection);
                if (!outcome.ok) setError(refusal('bcfDrafts.entry.actionNotSaved'));
              })}>
              {record.origin === 'flow' ? t('bcfDrafts.entry.releaseFlow')
                : record.origin === 'panel' ? t('bcfDrafts.entry.releasePanel')
                : t('bcfDrafts.entry.sendAgain')}
            </Button>
          )}
        </div>
      )}
      {check && entry.state !== 'done' && (
        <output className="block text-2xs">
          <span>{t(`bcfDrafts.check.${check.result}`, { count: check.candidates.length })}</span>
          {note && <span className="ml-1 text-muted-foreground">{shownRefusal(note, t)}</span>}
          {check.result === 'ambiguous' && (
            <ul className="mt-0.5 flex flex-col gap-0.5">
              {check.candidates.map(candidate => (
                <li key={candidate.guid} className="flex items-center gap-1">
                  <span className="min-w-0 flex-1 truncate">{[bcfTopicNumber(candidate), candidate.title, candidate.author, candidate.date, candidate.guid].filter(Boolean).join(' · ')}</span>
                  <Button size="sm" variant="outline" className="h-6 px-2 text-2xs" disabled={busy}
                    onClick={() => void run(async () => {
                      const settled = await resolveWithCandidate(record.id, entry.id, candidate.guid);
                      if (!settled) setError(refusal('bcfDrafts.entry.actionNotSaved'));
                    })}>{t('bcfDrafts.entry.thisIsOurs')}</Button>
                </li>
              ))}
            </ul>
          )}
          {canRuleOut && check.noteCode === 'list-incomplete' && <p className="mt-1">{t('bcfDrafts.entry.matchesIncomplete')}</p>}
          {canRuleOut && check.noteCode !== 'list-incomplete' && (
            <div className="mt-1 flex flex-col items-start gap-0.5">
              <Button size="sm" variant="outline" className="h-6 px-2 text-2xs" disabled={busy || !connection}
                onClick={() => void run(async () => {
                  if (!connection) return;
                  const outcome = await rejectCandidates(record.id, entry.id, check, connection);
                  if (!outcome.ok) setError(refusal('bcfDrafts.entry.actionNotSaved'));
                  else if (outcome.matchesChanged) setError(refusal('bcfDrafts.entry.matchesChanged'));
                })}>{t('bcfDrafts.entry.noneOfThese')}</Button>
              <span className="text-muted-foreground">{t('bcfDrafts.entry.noneOfTheseHint')}</span>
            </div>
          )}
        </output>
      )}
      {error && <span role="alert" className="text-2xs text-danger">{shownRefusal(error, t)}</span>}
    </li>
  );
}
