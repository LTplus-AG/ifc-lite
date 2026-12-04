/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { registerKeyboardCommand } from '@/lib/commands/dispatcher';
import { EVENT_SHOW_SHORTCUTS } from '@/lib/tours/events';

export type InfoDialogTab = 'about' | 'whatsnew' | 'shortcuts' | 'learn';

export function useKeyboardShortcutsDialog() {
  // Undefined defers the chunk until first use. False retains the dialog during close.
  const [open, setOpen] = useState<boolean>();
  const [tab, setTab] = useState<InfoDialogTab | undefined>(undefined);

  const toggle = useCallback(() => {
    setTab(undefined);
    setOpen((o) => !o);
  }, []);
  const close = useCallback(() => setOpen(false), []);
  /** Deep-link open on a specific tab (e.g. the Learn hub). Always opens. */
  const openTab = useCallback((next: InfoDialogTab) => {
    setTab(next);
    setOpen(true);
  }, []);

  useEffect(() => {
    const showShortcuts = (event: Event) => {
      const tab = (event as CustomEvent<{ tab?: InfoDialogTab } | undefined>).detail?.tab;
      if (tab) openTab(tab);
      else toggle();
    };
    window.addEventListener(EVENT_SHOW_SHORTCUTS, showShortcuts);
    return () => window.removeEventListener(EVENT_SHOW_SHORTCUTS, showShortcuts);
  }, [openTab, toggle]);

  useLayoutEffect(() => {
    const toggleFromKey = () => {
      setTab('shortcuts');
      setOpen((value) => !value);
    };
    const removeGlobal = registerKeyboardCommand('help.shortcuts', toggleFromKey);
    // The same key closes its own modal; other global keys stay blocked.
    const removeModal = open
      ? registerKeyboardCommand('help.shortcuts', toggleFromKey, { layer: 'modal' })
      : () => {};
    return () => { removeGlobal(); removeModal(); };
  }, [open]);

  return { open: open === true, requested: open !== undefined, tab, toggle, close, openTab };
}
