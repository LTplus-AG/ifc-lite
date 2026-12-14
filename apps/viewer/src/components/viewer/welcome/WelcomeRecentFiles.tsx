/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The start screen's recent-files list: everything the browser remembers (up
 * to ten), about four rows tall and scrolling past that.
 *
 * Only the newest few files under the size cap keep their bytes in this
 * browser (`recent-files.ts`), so each row says whether it reopens instantly
 * or has to be located again instead of promising an instant reopen.
 */

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { formatFileSize, getCachedFileNames, type RecentFileEntry } from '@/lib/recent-files';
import { formatBadge, recentWhen } from './recent-when';

const MUTED = 'text-muted-foreground';

export interface WelcomeRecentFilesProps {
  files: RecentFileEntry[];
  disabled: boolean;
  onOpen: (file: RecentFileEntry) => void;
}

export function WelcomeRecentFiles({ files, disabled, onOpen }: WelcomeRecentFilesProps) {
  const { t, locale } = useTranslation();
  const [cachedNames, setCachedNames] = useState<ReadonlySet<string>>(() => new Set());
  // Read once per list: relative times only need to be right when shown.
  const [now] = useState(() => Date.now());

  useEffect(() => {
    if (files.length === 0) return;
    let live = true;
    void getCachedFileNames().then((names) => { if (live) setCachedNames(new Set(names)); });
    return () => { live = false; };
  }, [files]);

  if (files.length === 0) return null;

  return (
    <section className="mt-8">
      <h3 className={`mb-2 text-xs font-medium ${MUTED}`}>
        {t('viewportLighting.container.emptyState.recentFiles.heading')}
      </h3>
      <ul className="max-h-54 overflow-y-auto overscroll-contain rounded-lg border border-border bg-card/70 scrollbar-thin">
        {files.map((file) => {
          const cached = cachedNames.has(file.name);
          const badge = formatBadge(file.name);
          return (
            <li key={`${file.name}-${file.timestamp}`} className="border-b border-border last:border-b-0">
              <Button
                variant="ghost"
                type="button"
                onClick={() => onOpen(file)}
                disabled={disabled}
                title={cached ? undefined : t('viewportLighting.container.emptyState.recentFiles.locateHint')}
                className="group grid h-auto w-full grid-cols-[2.75rem_minmax(0,1fr)_auto] items-center justify-start gap-3 rounded-none px-3 py-2.5 text-left font-normal whitespace-normal hover:bg-muted disabled:pointer-events-auto disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span className="rounded bg-muted py-1 text-center font-mono text-2xs font-semibold text-muted-foreground">
                  {badge}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-foreground group-enabled:group-hover:text-primary">
                    {file.name}
                  </span>
                  <span className={`block text-xs tabular-nums ${MUTED}`}>
                    {formatFileSize(file.size)} · {recentWhen(locale, file.timestamp, now)}
                  </span>
                </span>
                <span
                  className={`min-w-18 rounded border px-1.5 py-0.5 text-center text-2xs ${
                    cached
                      ? 'border-line-strong text-foreground'
                      : 'border-dashed border-line-strong text-muted-foreground'
                  }`}
                >
                  {cached
                    ? t('viewportLighting.container.emptyState.recentFiles.reopen')
                    : t('viewportLighting.container.emptyState.recentFiles.locate')}
                </span>
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
