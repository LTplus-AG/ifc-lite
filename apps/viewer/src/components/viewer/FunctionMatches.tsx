/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** "Functions: Section, Cut openings": what the command search would list for the words in the search box. Its own chunk, loaded with the first words. */

import { useMemo } from 'react';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { EXPORT_SURFACE_COMMANDS } from './commandPaletteExports';
import { namedCommands } from './commandPaletteSearch';
import { commandRowFromDefinition, SURFACE_COMMANDS } from './surface-command-registry';
import { isSurfaceCommandAvailable } from './surface-command-features';

const SHOWN = 3;

export function FunctionMatches({ query, loose }: { query: string; loose: boolean }) {
  const { t } = useTranslation();
  const cesiumAvailable = useViewerStore((s) => s.cesiumAvailable);
  const names = useMemo(() => {
    const rows = [...SURFACE_COMMANDS, ...EXPORT_SURFACE_COMMANDS]
      .filter((command) => command.surfaces.some((surface) => surface === 'palette')
        && isSurfaceCommandAvailable(command) && command.enabled({ canEditInSession: true, cesiumAvailable }))
      .map((command) => commandRowFromDefinition(command, { surface: 'palette' }));
    const label = (row: (typeof rows)[number]) => (row.labelKey ? t(row.labelKey) : row.label);
    return [...new Set(namedCommands(rows, query, loose, label).map(label))].slice(0, SHOWN);
  }, [query, loose, cesiumAvailable, t]);
  return names.length > 0
    ? t('searchModal.inline.functionsFound', { names: names.join(', ') })
    : t('searchModal.inline.functionsFor', { query });
}
