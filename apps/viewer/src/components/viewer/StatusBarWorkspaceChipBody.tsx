/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PenLine } from 'lucide-react';
import { Separator } from '@/components/ui/separator';
import { modelStoreys } from '@/lib/commands/modeling/workspace-storeys';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';

export function StatusBarWorkspaceChipBody() {
  const { t } = useTranslation();
  const storeyName = useViewerStore((s) => {
    const session = s.session;
    if (!session || session.storeyId === null) return null;
    return modelStoreys(s, session.modelId).find(level => level.expressId === session.storeyId)?.name ?? null;
  });

  const label = storeyName
    ? t('shellChrome.statusBar.modelWorkspaceStorey', { storey: storeyName })
    : t('common.model');
  return (
    <>
      <span
        data-workspace-chip
        className="flex items-center gap-1.5 text-foreground"
      >
        <PenLine className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
        <span>{label}</span>
      </span>
      <Separator orientation="vertical" className="h-3.5" />
    </>
  );
}
