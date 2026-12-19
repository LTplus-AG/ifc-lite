/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The outcome of the last check: a live summary, then every message as a
 * button that takes the editor to its place.
 */

import { Info, OctagonX } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useTranslation } from '@/i18n';
import type { DefinitionMessage } from '@/lib/param-definition/check';
import { useDefinitionSession, type DefinitionSession } from '@/lib/param-definition/session';

type Translate = ReturnType<typeof useTranslation>['t'];

/**
 * JSON problems are worded here; the evaluator's own messages are English.
 * Its field path comes first: a missing member is marked at its parent, so
 * the mark alone does not say which member the message is about.
 */
export function messageText(t: Translate, { problem, severity, message, path }: DefinitionMessage): string {
  if (problem) return t(`paramDefinition.problem.${problem}`);
  const text = severity === 'info' ? t('paramDefinition.unsupported', { detail: message }) : message;
  return path && path !== '#' ? `${path}: ${text}` : text;
}

function summary(t: Translate, { status, check, failure }: DefinitionSession): string {
  if (status === 'tooLarge') return t('paramDefinition.tooLarge');
  if (status === 'failed') return t('paramDefinition.status.failed', { reason: failure ?? '' });
  if (status === 'checking' || !check) return t('paramDefinition.status.checking');
  const listed = check.messages.filter((m) => m.severity === 'error').length;
  const errors = check.errorTotal ?? listed;
  const notes = check.messages.length - listed;
  const parts = [
    errors > 0 && t('paramDefinition.status.errors', { count: errors }),
    errors > listed && t('paramDefinition.status.listed', { count: listed }),
    notes > 0 && t('paramDefinition.status.notes', { count: notes }),
    check.pending !== undefined && t('paramDefinition.status.pending', { path: check.pending }),
  ].filter((part) => part !== false);
  return parts.length ? parts.join(' · ') : t('paramDefinition.status.clean');
}

export function DefinitionMessages({ onSelect }: { onSelect: (message: DefinitionMessage) => void }) {
  const { t } = useTranslation();
  const session = useDefinitionSession();
  const messages = session.check?.messages ?? [];
  return (
    <section aria-label={t('paramDefinition.messages')} className="shrink-0 border-t">
      <output className="block px-2 py-1 text-xs text-muted-foreground">{summary(t, session)}</output>
      {messages.length > 0 && (
        <ScrollArea className="h-28 border-t">
          <ul>
            {messages.map((message, index) => {
              const Icon = message.severity === 'error' ? OctagonX : Info;
              return (
                <li key={index}>
                  <PlainButton row className="flex items-start gap-2 px-2 py-1 text-xs hover:bg-muted/50" onClick={() => onSelect(message)}>
                    <Icon aria-hidden className={message.severity === 'error' ? 'mt-0.5 h-3.5 w-3.5 shrink-0' : 'mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground'} />
                    <span className="sr-only">{message.severity === 'error' ? t('common.error') : t('paramDefinition.severity.info')}</span>
                    <span className="min-w-0 flex-1 break-words">{messageText(t, message)}</span>
                    <span className="shrink-0 text-2xs text-muted-foreground">{t('paramDefinition.position', { line: message.line, column: message.column })}</span>
                  </PlainButton>
                </li>
              );
            })}
          </ul>
        </ScrollArea>
      )}
    </section>
  );
}
