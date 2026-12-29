/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { issueText } from '@/lib/site-context/issue-messages';

const SHOWN = 10;

/** Messages of the sources, translated where they are known: each one once, and after ten how many are left, which shows them. */
export function IssueList({ summary, messages }: { summary: string; messages: readonly string[] }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const unique = [...new Set(messages.map(message => issueText(message, t)))];
  if (!unique.length) return null;
  return (
    <details className="text-2xs text-muted-foreground break-words">
      <summary>{summary} ({unique.length})</summary>
      {(all ? unique : unique.slice(0, SHOWN)).map(message => <p key={message}>{message}</p>)}
      {!all && unique.length > SHOWN && (
        <p>
          <Button type="button" variant="link" className="h-auto whitespace-normal p-0 text-left text-2xs underline" onClick={() => setAll(true)}>
            {t('siteContext.card.issuesMore', { count: unique.length - SHOWN })}
          </Button>
        </p>
      )}
    </details>
  );
}
