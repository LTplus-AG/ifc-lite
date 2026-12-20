/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Definitions embedded in the loaded IFCX models, offered as copies. Read only when the menu opens. */

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useTranslation } from '@/i18n';
import { editableCopy, pinnedDocuments, type EmbeddedDefinition } from '@/lib/param-definition/embedded-definitions';
import { ifcxStores, readEmbeddedDefinitions } from '@/lib/param-definition/read-embedded';
import { useViewerStore } from '@/store';

type Listing = { state: 'reading' } | { state: 'failed'; reason: string } | { state: 'read'; perModel: EmbeddedDefinition[][] };

export function EmbeddedDefinitionsMenu({ onOpen }: { onOpen: (name: string, text: string, documents: string[]) => void }) {
  const { t } = useTranslation();
  const available = useViewerStore((s) => ifcxStores(s).length > 0);
  const [listing, setListing] = useState<Listing>({ state: 'reading' });
  const reading = useRef<AbortController>(undefined);
  if (!available) return null;

  async function read() {
    const abort = new AbortController();
    reading.current = abort;
    setListing({ state: 'reading' });
    try {
      const perModel = await Promise.all(ifcxStores(useViewerStore.getState()).map((store) => readEmbeddedDefinitions(store, abort.signal)));
      if (!abort.signal.aborted) setListing({ state: 'read', perModel });
    } catch (error) {
      if (!abort.signal.aborted) setListing({ state: 'failed', reason: error instanceof Error ? error.message : String(error) });
    }
  }

  const note = listing.state === 'reading' ? t('paramDefinition.fromModel.reading')
    : listing.state === 'failed' ? t('paramDefinition.fromModel.failed', { reason: listing.reason })
      : listing.perModel.every((list) => list.length === 0) ? t('paramDefinition.fromModel.none') : null;

  return (
    <DropdownMenu onOpenChange={(open) => { if (open) void read(); else reading.current?.abort(); }}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline">{t('paramDefinition.fromModel')}</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {note && <DropdownMenuLabel><output>{note}</output></DropdownMenuLabel>}
        {listing.state === 'read' && listing.perModel.map((list, model) => list.map((definition) => (
          <DropdownMenuItem key={`${model} ${definition.canonical}`}
            onSelect={() => onOpen(`${definition.label}.json`, editableCopy(definition), pinnedDocuments(list, definition))}>
            {definition.label}
          </DropdownMenuItem>
        )))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
