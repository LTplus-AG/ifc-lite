/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one control row of the Script panel. `CodePanel` owns it, with the mode
 * switch in front, and each editor puts its own controls into it, so the rows
 * do not stack up and take the editor's height. Without a `CodePanel` around
 * it (a test) an editor draws the row itself.
 */

import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export const CodePanelBarSlot = createContext<HTMLElement | null>(null);

/** Wraps instead of clipping: in a narrow host the controls take more rows. */
export const CODE_PANEL_BAR_CLASS = 'flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-2 py-1';

export function CodePanelBar({ children }: { children: ReactNode }) {
  const slot = useContext(CodePanelBarSlot);
  return slot ? createPortal(children, slot) : <div className={CODE_PANEL_BAR_CLASS}>{children}</div>;
}
