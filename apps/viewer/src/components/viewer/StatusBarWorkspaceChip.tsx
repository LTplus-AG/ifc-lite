/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Passive status-bar readout for the active Model workspace (#6232, WP2):
 * names the storey new geometry lands on ONLY while Model mode is open.
 * Entering/leaving Model mode lives solely in the persistent top-strip
 * Model toggle (#9296) and the `M` shortcut, so the status bar stays
 * strictly passive telemetry with zero duplicate mode launchers.
 */

import { isFeatureEnabled } from '@/lib/features';
import { PenLine } from 'lucide-react';
import { Separator } from '@/components/ui/separator';
import { modelStoreys } from '@/lib/commands/modeling/workspace-storeys';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';

export function StatusBarWorkspaceChip() {
  const { t } = useTranslation();
  const hasModel = useViewerStore((s) => s.models.size > 0);
  const canEdit = useViewerStore((s) => s.canCollabEdit());
  const active = useViewerStore((s) => s.workspaceMode === 'model');
  const storeyName = useViewerStore((s) => {
    const session = s.session;
    if (!session || session.storeyId === null) return null;
    return modelStoreys(s, session.modelId).find(level => level.expressId === session.storeyId)?.name ?? null;
  });
  if (!active || !hasModel || !canEdit || !isFeatureEnabled('edit.model')) return null;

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
