/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useTranslation } from '@/i18n';

const SHOWN = 10;

/** Messages in the words of the source: each one once, and after ten only how many are left. */
export function IssueList({ summary, messages }: { summary: string; messages: readonly string[] }) {
  const { t } = useTranslation();
  const unique = [...new Set(messages)];
  if (!unique.length) return null;
  return (
    <details className="text-2xs text-muted-foreground break-words">
      <summary>{summary} ({unique.length})</summary>
      {unique.slice(0, SHOWN).map(message => <p key={message}>{message}</p>)}
      {unique.length > SHOWN && <p>{t('siteContext.card.issuesMore', { count: unique.length - SHOWN })}</p>}
    </details>
  );
}
