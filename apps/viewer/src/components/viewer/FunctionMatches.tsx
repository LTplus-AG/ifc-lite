/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Only load the full palette for a named function, never for an arbitrary part number. */

import { useMemo, type ReactNode } from 'react';
import { PlainButton } from '@/components/ui/plain-button';
import { useInlineCommands } from './inline-command-source';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { EXPORT_SURFACE_COMMANDS } from './commandPaletteExports';
import { namedCommands } from './commandPaletteSearch';
import { commandRowFromDefinition, SURFACE_COMMANDS } from './surface-command-registry';
import { isSurfaceCommandAvailable } from './surface-command-features';

const SHOWN = 3;

export function FunctionMatches({ query, loose, children }: {
  query: string;
  loose: boolean;
  children: (summary: string) => ReactNode;
}) {
  const { t } = useTranslation();
  const cesiumAvailable = useViewerStore((s) => s.cesiumAvailable);
  const matches = useMemo(() => {
    const rows = [...SURFACE_COMMANDS, ...EXPORT_SURFACE_COMMANDS]
      .filter((command) => command.surfaces.some((surface) => surface === 'palette')
        && isSurfaceCommandAvailable(command) && command.enabled({ canEditInSession: true, cesiumAvailable }))
      .map((command) => commandRowFromDefinition(command, { surface: 'palette' }));
    const label = (row: (typeof rows)[number]) => (row.labelKey ? t(row.labelKey) : row.label);
    const seen = new Set<string>();
    return namedCommands(rows, query, loose, label).flatMap(row => {
      const name = label(row);
      if (seen.has(name)) return [];
      seen.add(name);
      return [{ id: row.id, name }];
    }).slice(0, SHOWN);
  }, [query, loose, cesiumAvailable, t]);
  const source = useInlineCommands(matches.length > 0);
  const summary = matches.length > 0
    ? t('searchModal.inline.functionsFound', { names: matches.map(match => match.name).join(', ') })
    : t('searchModal.inline.functionsFor', { query });
  if (!source) return children(summary);

  // Static matches supply names only. Run the live palette entry with its real
  // host, current permissions and prerequisites, never the preview's action.
  const picks = matches.flatMap(({ id, name }) => {
    const command = source.commands.find(row => row.registryOwned && row.id === id);
    if (!command || command.availability?.status === 'disabled') return [];
    return (
      // Sibling listbox options. The full palette remains available for disabled commands and their reasons.
      // eslint-disable-next-line jsx-a11y/prefer-tag-over-role
      <PlainButton key={id} role="option" aria-selected={false} data-inline-command={id}
        className="min-h-7 max-w-full rounded border border-border bg-background px-2 py-1 text-left text-xs break-words hover:bg-muted"
        onMouseDown={event => event.preventDefault()} onClick={() => source.run(command)}>
        {name}
      </PlainButton>
    );
  });
  if (!picks.length) return children(summary);
  return <>
    {children(t('searchModal.inline.functionsFor', { query }))}
    <div className="flex flex-wrap gap-1 px-3 py-2">{picks}</div>
  </>;
}
