/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The app-wide "a new version is available, reload" notice (#5609), and its
 * counterpart for a file the live version lacks too, where a reload cannot help (#14702).
 *
 * `ChunkErrorBoundary` covers a stale lazy chunk inside the panel that failed.
 * A stale geometry worker or engine binary has no panel to fall back in: the
 * load itself dies. This is that case's surface, raised through
 * `reportStaleDeployment` in ../lib/stale-deployment.ts. Persistent on purpose:
 * what failed cannot succeed until the tab reloads, so a toast that times out
 * would leave the user with no next step. The missing-file notice can be closed;
 * the next failure shows it again.
 *
 * Mount once per route, next to `Toaster`.
 */

import { useSyncExternalStore, type ReactNode } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { useTranslation } from '@/i18n';
import { setOpenWorkSource } from '@/lib/missing-file';
import { hasOpenWork, hasUnsavedDrafts, pageWasUsed } from '@/lib/open-work';
import { reloadKeepingOpenModels } from '@/lib/reload-resume';
import { dismissMissingFile, getDeploymentNotice, subscribeStaleDeployment } from '@/lib/stale-deployment';
import { totalChangeCount } from '@/lib/export/model-changes';
import { useChangedModels } from '@/hooks/useUnexportedChanges';
import { useViewerStore } from '@/store';

// Whoever shows this notice has the store: a missing file reloads the page only when nothing is open.
setOpenWorkSource(() => hasOpenWork(useViewerStore.getState()));

export function StaleDeploymentNotice(): ReactNode {
  const notice = useSyncExternalStore(subscribeStaleDeployment, getDeploymentNotice, getDeploymentNotice);
  if (!notice) return null;
  return notice === 'missing' ? <MissingFileNotice /> : <ReloadNotice notice={notice} />;
}

const FRAME = 'fixed left-1/2 top-4 z-9999 flex max-w-screen -translate-x-1/2 items-center gap-3 rounded-md border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-lg';
const BUTTON = 'inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors hover:bg-accent';

function MissingFileNotice(): ReactNode {
  const { t } = useTranslation();
  return (
    <div role="alert" className={FRAME}>
      <span>{t('viewerShell.missingFile.message')}</span>
      <PlainButton onClick={dismissMissingFile} className={BUTTON}>
        <X className="h-3 w-3" aria-hidden />
        {t('viewportLighting.container.loadErrorCard.dismiss')}
      </PlainButton>
    </div>
  );
}

/** Anything that can begin an entry. In the capture phase, because menus and fields stop their events. */
function subscribeToUse(changed: () => void): () => void {
  const events = ['input', 'click', 'keydown'];
  for (const event of events) window.addEventListener(event, changed, true);
  return () => { for (const event of events) window.removeEventListener(event, changed, true); };
}

function ReloadNotice({ notice }: { notice: 'offline' | 'stale' | 'reconnected' }): ReactNode {
  const { t } = useTranslation();
  const drafts = useViewerStore(hasUnsavedDrafts);
  const unsaved = totalChangeCount(useChangedModels()) > 0 || drafts;
  // Nobody can say what is half entered in a form, only that the page was used (../lib/open-work.ts).
  const used = useSyncExternalStore(subscribeToUse, pageWasUsed, pageWasUsed);
  return (
    <div
      role="alert"
      className={FRAME}
    >
      <span>{t(notice === 'offline' ? 'viewerShell.staleDeployment.offline'
        : notice === 'reconnected' ? 'viewerShell.staleDeployment.reconnected'
          : 'viewerShell.staleDeployment.notice')}
        {(unsaved || used) && notice !== 'offline' && <> {t(unsaved ? 'viewerShell.staleDeployment.unsaved' : 'viewerShell.staleDeployment.unsavedEntries')}</>}</span>
      {notice !== 'offline' && <PlainButton
        onClick={() => reloadKeepingOpenModels('user')}
        className={BUTTON}
      >
        <RefreshCw className="h-3 w-3" aria-hidden />
        {t('viewerShell.chunkError.reload')}
      </PlainButton>}
    </div>
  );
}
