/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useEffect, type RefObject } from 'react';
import { registerKeyboardCommand } from '@/lib/commands/dispatcher';
import { emitOpenCommandPalette } from '@/lib/tours/events';
import { useViewerStore } from '@/store';

/** Hands what was typed in the search box to the command search: the box's last row, and Ctrl+K from inside the box. */
export function useFunctionSearch(inputRef: RefObject<HTMLInputElement | null>): () => void {
  const open = useCallback(() => {
    const { searchQuery, setSearchOpen, setSearchQuery } = useViewerStore.getState();
    setSearchOpen(false);
    setSearchQuery('');
    emitOpenCommandPalette(searchQuery.trim());
  }, []);
  useEffect(() => registerKeyboardCommand('ui.commandPalette', open, {
    active: () => document.activeElement === inputRef.current,
    allowInTextEntry: true,
    layer: 'popover',
  }), [inputRef, open]);
  return open;
}
