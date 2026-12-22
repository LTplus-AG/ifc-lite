/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { pendingReport, recentReport, subscribeRecentReport } from '@/lib/error-reports/pending';
import { Suspense, useEffect, useSyncExternalStore } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { PlainButton } from '@/components/ui/plain-button';
import { useTranslation } from '@/i18n';
import { dismissErrorReport, getReportPrompt, offerErrorReport, subscribeReportPrompt } from '@/lib/error-reports/context';
import { openErrorReportDestination, registerErrorReportHost } from '@/lib/error-reports/destination';
const ErrorReportDialog = lazyChunk(() => import('./ErrorReportDialog').then(module => ({ default: module.ErrorReportDialog })));
/** Independent of renderer/store: remains usable when the viewport failed. */
export function ErrorReportHost() {
  const prompt = useSyncExternalStore(subscribeReportPrompt, getReportPrompt, () => null);
  const { t } = useTranslation();
  const recentId = useSyncExternalStore(subscribeRecentReport, recentReport, () => undefined);
  const reopenRecent = () => openErrorReportDestination('recent');
  useEffect(registerErrorReportHost, []);
  useEffect(() => {
    const resumeReportId = pendingReport();
    if (resumeReportId) offerErrorReport({ errorCode: 'report_resume', resumeReportId });
    const onError = () => offerErrorReport({ errorCode: 'unhandled_viewer_error' });
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onError);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onError);
    };
  }, []);
  if (!prompt) return recentId ? <PlainButton className="fixed bottom-[calc(var(--viewport-credits-height)+3rem)] right-4 z-50 rounded border bg-background px-3 py-2 text-sm shadow" onClick={reopenRecent}>{t('errorReport.viewRecent')}</PlainButton> : null;
  if (prompt.open) return <Suspense fallback={<output>{t('errorReport.loading')}</output>}>
    <ErrorReportDialog context={prompt.context} onClose={dismissErrorReport} />
  </Suspense>;
  return <aside aria-label={t('errorReport.invite')} className="fixed bottom-[calc(var(--viewport-credits-height)+3rem)] right-4 z-50 max-w-sm rounded-lg border bg-background p-4 shadow-lg">
    <p className="text-sm font-medium">{t('errorReport.invite')}</p>
    <p className="my-2 text-xs text-muted-foreground">{t('errorReport.intro')}</p>
    <PlainButton className="mr-3 rounded border px-3 py-1 text-sm" onClick={() => openErrorReportDestination()}>{t('errorReport.open')}</PlainButton>
    <PlainButton className="text-sm" onClick={dismissErrorReport}>{t('errorReport.dismiss')}</PlainButton>
    {recentId && <PlainButton className="mt-2 block text-sm underline" onClick={reopenRecent}>{t('errorReport.viewRecent')}</PlainButton>}
  </aside>;
}
