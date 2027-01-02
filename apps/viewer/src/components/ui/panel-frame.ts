/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createContext, useContext, useLayoutEffect, useId, type PointerEvent, type ReactNode } from 'react';

/**
 * One title row per docked side panel. The frame around the panel owns the
 * row; the panel's own `PanelHeader` moves into it with its title, count and
 * actions, so the panel never shows two headers. A panel without a header
 * gets the frame's: its symbol and name.
 */
export interface PanelFrame {
  /** Where the panel's header is drawn; null until the row is mounted. */
  slot: HTMLElement | null;
  /** The header that has the row: the first one the panel mounted. */
  owner: string | null;
  /** Asks for the row; returns the release. */
  claim: (header: string) => () => void;
  /** The panel's symbol, the same one the sidebar and the menus show. */
  icon: ReactNode;
  /** Window commands in words, below the panel's own rows in its "…" menu. */
  menu: ReactNode;
  /** Closes the panel when its header brings no Close of its own. */
  onClose?: () => void;
  /** Stands in the Close's place for a panel that is never closed. */
  corner?: ReactNode;
  /** Dragging the row lifts the panel out of the dock. */
  onPointerDown?: (event: PointerEvent<HTMLElement>) => void;
}

export const PanelFrameContext = createContext<PanelFrame | null>(null);

/** The frame, if this header has its title row; null anywhere else. */
export function usePanelFrame(wanted: boolean): PanelFrame | null {
  const frame = useContext(PanelFrameContext);
  const id = useId();
  const claim = wanted ? frame?.claim : undefined;
  useLayoutEffect(() => claim?.(id), [claim, id]);
  return wanted && frame?.slot && frame.owner === id ? frame : null;
}
