/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** "?" in the title bar: the one place for shortcuts, tours, news and About. */

import { Help } from '@/icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { IconButton } from '@/components/ui/icon-button';
import { useTranslation } from '@/i18n';
import { surfaceCommand } from '../surface-command-registry';
import { isSurfaceCommandAvailable } from '../surface-command-features';
import { runSurfaceCommand } from '../surface-command-run';

const HELP_COMMANDS = ['learn:shortcuts', 'learn:hub', 'learn:whatsnew', 'learn:about'] as const;

export function HelpMenu() {
  const { t } = useTranslation();
  const commands = HELP_COMMANDS.map((id) => surfaceCommand(id, 'ribbon')).filter(isSurfaceCommandAvailable);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label={t('ribbon.help')} className="h-7 w-7 shrink-0">
          <Help className="h-4 w-4" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {commands.map((command) => (
          <DropdownMenuItem
            key={command.id}
            data-command-id={command.id}
            onSelect={() => runSurfaceCommand(command, { surface: 'ribbon' })}
          >
            {t(command.ribbonLabelKey ?? command.labelKey)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
