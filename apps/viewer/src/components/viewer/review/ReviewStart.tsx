/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The way from an empty Review panel to the checks it collects from. Review
 * runs nothing itself, so each button opens the panel that owns the check and
 * carries that panel's own icon.
 */

import { Button } from '@/components/ui/button';
import { useTranslation, type TranslationKey } from '@/i18n';
import { usePanelControls } from '@/hooks/usePanelControls';
import { isPanelAvailable } from '@/lib/panels/availability';
import type { WorkspacePanelId } from '@/lib/panels/registry';
import { panelIcon } from '../house-icons';

const CHECKS: readonly { panel: WorkspacePanelId; labelKey: TranslationKey }[] = [
  { panel: 'validation', labelKey: 'reviewWorkspace.start.validation' },
  { panel: 'clash', labelKey: 'reviewWorkspace.start.clash' },
  { panel: 'compare', labelKey: 'reviewWorkspace.start.compare' },
];

export function ReviewStart() {
  const { t } = useTranslation();
  const { openInHome } = usePanelControls();
  return (
    <div className="flex w-56 max-w-full flex-col gap-2">
      {CHECKS.filter(({ panel }) => isPanelAvailable(panel)).map(({ panel, labelKey }) => {
        const Icon = panelIcon(panel);
        return (
          <Button key={panel} variant="outline" size="sm" className="justify-start gap-2" onClick={() => openInHome(panel, 'context')}>
            {Icon && <Icon className="h-4 w-4" aria-hidden="true" />}
            {t(labelKey)}
          </Button>
        );
      })}
    </div>
  );
}
