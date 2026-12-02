/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createContext, useContext } from 'react';

/**
 * True only inside a host that always renders the panel's title and Close
 * itself: the bottom dock (its tab names the panel and closes it, and its
 * tab panel is labelled by that tab) and the phone sheet. A panel shown
 * there must not repeat either, so `PanelHeader` drops its title and Close
 * and keeps only its actions; a floating or docked-side panel still owns
 * its whole header.
 *
 * Wherever it is drawn, the panel's Close carries `data-panel-close`: the
 * header's own, or the host's in its place, so one hook closes any panel.
 */
export const PanelHostHeaderContext = createContext(false);

/** Whether the surrounding host already shows this panel's title and Close. */
export function useHostShowsPanelTitle(): boolean {
  return useContext(PanelHostHeaderContext);
}
