/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** "Switched off: Spaces · Show", when nothing of the selection can appear in the model (#307). */
import { EyeOff } from 'lucide-react';
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useTranslation } from '@/i18n';
import { switchesHidingSelection } from '@/lib/visibility/selection-switched-off';
import { useViewerStore } from '@/store';
import { PlainButton } from '@/components/ui/plain-button';
import { HudChip } from './HudChip';
import { HudItem } from './HudItem';

export function SelectionSwitchedOffChip() {
  const { t } = useTranslation();
  const inputs = useViewerStore(useShallow((s) => ({
    selectedEntity: s.selectedEntity,
    selectedEntities: s.selectedEntities,
    typeVisibility: s.typeVisibility,
    models: s.models,
  })));
  const switches = useMemo(() => {
    const { selectedEntities, selectedEntity } = inputs;
    const selected = selectedEntities.length > 0 ? selectedEntities : selectedEntity ? [selectedEntity] : [];
    return switchesHidingSelection(useViewerStore.getState(), selected);
  }, [inputs]);

  if (switches.length === 0) return null;

  return (
    <HudItem region="top-left" order={0}>
      <HudChip as="output" icon={<EyeOff className="h-3.5 w-3.5 text-muted-foreground" />} className="max-w-72">
        {t('visibilityChips.selectionSwitchedOff', { classes: switches.map((key) => t(`classVisibility.${key}.label`)).join(', ') })}
        <PlainButton
          onClick={() => {
            const { typeVisibility, toggleTypeVisibility } = useViewerStore.getState();
            for (const key of switches) if (!typeVisibility[key]) toggleTypeVisibility(key);
          }}
          className="ml-2 font-medium text-foreground underline underline-offset-2 focus-visible:ring-inset"
        >
          {t('visibilityChips.selectionShow')}
        </PlainButton>
      </HudChip>
    </HudItem>
  );
}
