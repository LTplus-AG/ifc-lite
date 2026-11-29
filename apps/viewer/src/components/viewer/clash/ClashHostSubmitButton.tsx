/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Submit to host": shown only while the embedding host listens for submitted
 * clash runs (`onClashRunComplete` with `delivery: 'on-submit'`). It hands the
 * run on screen to the host as a run document.
 */
import { useState, useSyncExternalStore } from 'react';
import { Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { clashRunSubmitAvailable, subscribeClashRunSubmit } from '@/lib/clash/host-run-listeners';
import { submitClashRunToHost } from '@/lib/clash/host-run-submit';

export function ClashHostSubmitButton() {
  const { t } = useTranslation();
  const available = useSyncExternalStore(subscribeClashRunSubmit, clashRunSubmitAvailable, clashRunSubmitAvailable);
  const hasResult = useViewerStore((s) => s.clashResult !== null);
  const [submitting, setSubmitting] = useState(false);
  if (!available) return null;
  const submit = async (): Promise<void> => {
    setSubmitting(true);
    try {
      const outcome = await submitClashRunToHost();
      if (outcome === 'submitted') toast.success(t('clashTools.host.submitted'));
      else if (outcome === 'failed') toast.error(t('clashTools.host.failed'));
      else toast.info(t('clashTools.host.noRun'));
    } catch (err) {
      console.error('[clash] the run could not be submitted', err);
      toast.error(t('clashTools.host.failed'));
    } finally {
      setSubmitting(false);
    }
  };
  return (
    <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" disabled={!hasResult || submitting}
      title={t('clashTools.host.submitTooltip')} onClick={() => void submit()}>
      <Send className="h-3.5 w-3.5 mr-1" />
      {t('clashTools.host.submitButton')}
    </Button>
  );
}
