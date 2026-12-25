/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the user sees while the shapes of a reopened model are read into memory (#14787): a job with
 * progress in the activity tray from the start, and a notice with Cancel once the read is a noticeable wait.
 */

import { toast } from '@/components/ui/toast-store';
import { resolve as t } from '@/i18n/registry';
import { beginActivity, finishActivity, updateActivity } from '@/lib/activity/activity-journal';

const NOTICE_AFTER_MS = 400;

export interface StoredReadNotice {
  progress(share: number): void;
  end(outcome: 'completed' | 'cancelled' | 'failed', detail?: string): void;
}

export function showStoredRead(model: string, cancel: () => void): StoredReadNotice {
  const job = beginActivity({ kind: 'load', title: 'modelLoad.storedReadingJob', subject: model, cancel });
  let dismiss: (() => void) | undefined;
  const timer = setTimeout(() => {
    dismiss = toast.progress(t('modelLoad.storedReading', { model }), { label: t('modelLoad.storedReadingCancel'), onClick: cancel });
  }, NOTICE_AFTER_MS);
  return {
    progress: (share) => updateActivity(job, { progress: { done: Math.round(share * 100), total: 100 } }),
    end(outcome, detail) {
      clearTimeout(timer);
      dismiss?.();
      finishActivity(job, outcome, detail ? { detail } : {});
    },
  };
}
