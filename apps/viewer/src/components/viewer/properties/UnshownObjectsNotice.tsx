/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { FederatedModel } from '@/store/types';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';

/** Says how many objects of a streamed model can't be shown, or that some may be missing, and why (#14800). Renders nothing otherwise. */
export function UnshownObjectsNotice({ model }: { model: Pick<FederatedModel, 'isUnboundedStreaming' | 'streamingUnshown'> }) {
  const { t, locale } = useTranslation();
  const { undrawable = 0, unplaced = 0, uncertain = false } = (model.isUnboundedStreaming && model.streamingUnshown) || {};
  if (!undrawable && !unplaced && !uncertain) return null;
  const params = (count: number) => ({ count, countDisplay: formatLocaleNumber(locale, count) });
  return (
    <section data-unshown-objects className="space-y-1 border-b border-warn-border bg-warn-surface p-3 text-xs">
      <h3 className="font-semibold">{t('unboundedStreaming.unshown.heading')}</h3>
      {undrawable > 0 && <p>{t('unboundedStreaming.unshown.undrawable', params(undrawable))}</p>}
      {unplaced > 0 && <p>{t('unboundedStreaming.unshown.unplaced', params(unplaced))}</p>}
      {uncertain && <p>{t('unboundedStreaming.unshown.uncertain')}</p>}
    </section>
  );
}
