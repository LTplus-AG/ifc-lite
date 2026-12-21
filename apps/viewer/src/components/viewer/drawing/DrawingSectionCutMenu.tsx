/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Named section cuts, selectable as the Drawing panel's source (#5514,
 * charter #5478). Replaces the header's plain cut label with a menu:
 * save the live cut under a name, or apply/rename/delete a saved one.
 * Applying a cut writes `sectionPlane` (`store/savedSectionCutsStore.ts`),
 * so BCF viewpoint capture and the floor-plan command pick it up through
 * the same Section/Drawing contract every other section writer uses —
 * this component only manages the named list, not their reuse.
 */

import { useState } from 'react';
import { ChevronDown, Pencil, Save, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useDialogs } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { PlainButton } from '@/components/ui/plain-button';
import { IconButton } from '@/components/ui/icon-button';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import {
  applySavedSectionCut,
  canSaveSectionCut,
  removeSavedSectionCut,
  renameSavedSectionCut,
  saveCurrentSectionCut,
  useSavedSectionCuts,
} from '@/store/savedSectionCutsStore';

export interface DrawingSectionCutMenuProps {
  /** The live cut's label, exactly as the header already formats it. */
  cutLabel: string;
  /** Visible trigger text when it should say more than `cutLabel` ("Cut plane: …"). */
  displayLabel?: string;
}

export function DrawingSectionCutMenu({ cutLabel, displayLabel }: DrawingSectionCutMenuProps) {
  const { t } = useTranslation();
  const { promptDialog } = useDialogs();
  const cuts = useSavedSectionCuts((s) => s.cuts);
  const activeCutId = useSavedSectionCuts((s) => s.activeCutId);
  const canSave = useViewerStore((s) => canSaveSectionCut(s));
  const [open, setOpen] = useState(false);

  const handleSaveCurrent = async () => {
    const name = (await promptDialog({ description: t('section2d.savedCuts.savePrompt'), defaultValue: '' }))?.trim();
    if (name && canSaveSectionCut()) saveCurrentSectionCut(name);
  };

  const handleRename = async (id: string, currentName: string) => {
    const name = (await promptDialog({ description: t('section2d.savedCuts.renamePrompt'), defaultValue: currentName }))?.trim();
    if (name) renameSavedSectionCut(id, name);
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost" size="sm" className="h-6 min-w-0 gap-1 px-1.5 text-xs font-medium text-foreground tabular-nums"
          aria-label={t('section2d.savedCuts.menuLabel', { label: cutLabel })}
        >
          <span className="truncate">{displayLabel ?? cutLabel}</span>
          <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuItem onClick={handleSaveCurrent} disabled={!canSave} className="text-xs">
          <Save className="mr-2 h-3.5 w-3.5" />
          {t('section2d.savedCuts.saveCurrent')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs">{t('section2d.savedCuts.savedGroup')}</DropdownMenuLabel>
        {cuts.length === 0 && (
          <div className="px-2 py-1.5 text-xs text-muted-foreground">{t('section2d.savedCuts.empty')}</div>
        )}
        {cuts.map((cut) => (
          <div
            key={cut.id}
            data-testid="saved-section-cut-row"
            className="flex items-center gap-1 rounded-sm px-1 py-0.5 hover:bg-accent"
          >
            <PlainButton
              title={t('section2d.savedCuts.applyTitle')}
              aria-current={activeCutId === cut.id ? 'true' : undefined}
              onClick={() => applySavedSectionCut(cut.id)}
              className="min-w-0 flex-1 truncate rounded-sm px-1 py-1 text-left text-xs"
            >
              {cut.name}
            </PlainButton>
            <IconButton
              size="icon-2xs"
              label={t('section2d.savedCuts.renameTitle')}
              onTooltipEscapeKeyDown={() => setOpen(false)}
              onClick={() => handleRename(cut.id, cut.name)}
              className="text-muted-foreground"
            >
              <Pencil />
            </IconButton>
            <IconButton
              size="icon-2xs"
              label={t('section2d.savedCuts.deleteTitle')}
              onTooltipEscapeKeyDown={() => setOpen(false)}
              onClick={() => removeSavedSectionCut(cut.id)}
              className="text-muted-foreground"
            >
              <Trash2 />
            </IconButton>
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
