/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState } from 'react';
import { ListFilter } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { classPluralKey } from '@/lib/ifc-class-plural';
import type { ShowOnlyChoice } from './storeyShowOnly';

/** What the row's funnel needs from the panel: the choices are counted when the menu opens, not per row. */
export interface ShowOnlyHandlers {
  choices: () => ShowOnlyChoice[];
  onShowOnly: (family: string | null, label: string) => void;
}

/** The funnel on a storey row: the whole storey, or only its walls, doors, windows … in the 3D view at once. */
export function StoreyShowOnlyMenu({ name, choices, onShowOnly }: ShowOnlyHandlers & { name: string }) {
  const { t } = useTranslation();
  const [listed, setListed] = useState<ShowOnlyChoice[]>([]);
  const label = (family: string) => { const key = classPluralKey(family); return key ? t(key) : family; };
  return (
    <DropdownMenu onOpenChange={(open) => { if (open) setListed(choices()); }}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          type="button"
          aria-label={t('hierarchy.node.showOnlyAriaLabel', { name })}
          title={t('hierarchy.node.showOnly')}
          className="flex size-6 rounded-none p-0 hover:bg-muted [&_svg]:size-3.5"
        >
          <ListFilter className="size-3.5" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 min-w-44 overflow-y-auto">
        <DropdownMenuItem onSelect={() => onShowOnly(null, '')}>{t('hierarchy.node.showOnlyWhole')}</DropdownMenuItem>
        {listed.length > 0 && <DropdownMenuSeparator />}
        {listed.map(({ family, count }) => (
          <DropdownMenuItem key={family} className="justify-between gap-4" onSelect={() => onShowOnly(family, label(family))}>
            <span>{label(family)}</span>
            <span className="tabular-nums text-muted-foreground">{count}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
