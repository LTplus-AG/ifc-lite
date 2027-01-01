/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The formats a drop on the viewport opens: the families in one line, and on
 * opening it one row per family with its extensions. Rows come
 * from `DROP_FORMAT_GROUPS`, the same definition the pickers and the drop
 * guard are built from, so the card cannot name a format that does not load
 * or leave out one that does.
 */

import { ChevronDown } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { DROP_FORMAT_GROUPS, type FileFormatGroup } from '@/services/supported-model-files';

/** `.las .laz`, or `LandXML (.xml)` where the extension does not name the format. */
function formatsText({ extensions, formatName }: FileFormatGroup): string {
  const list = extensions.join(' ');
  return formatName ? `${formatName} (${list})` : list;
}

export function WelcomeFormats() {
  const { t } = useTranslation();
  return (
    <details data-welcome-formats="" className="group mt-1 text-xs leading-relaxed text-muted-foreground">
      <summary className="flex min-h-6 cursor-pointer list-none items-start gap-1 rounded-sm text-foreground hover:underline [&::-webkit-details-marker]:hidden">
        <span>{DROP_FORMAT_GROUPS.map((group) => t(group.labelKey)).join(' · ')}</span>
        <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground group-open:rotate-180" aria-hidden="true" />
      </summary>
      <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
        {DROP_FORMAT_GROUPS.map((group) => (
          <div key={group.labelKey} className="contents">
            <dt className="font-medium text-foreground">{t(group.labelKey)}</dt>
            <dd>{formatsText(group)}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
