/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createContext, useContext, type ReactNode } from 'react';
import type { WorkspacePanelId } from '@/lib/panels/registry';

/**
 * The hosting panel id for "Discuss with AI". Apart from `AssistantAction`
 * so every panel host can supply it without importing the assistant's
 * evidence adapters.
 */
const PanelContext = createContext<WorkspacePanelId | null>(null);

/** Supplies the hosting panel id; the adapter register decides which source it discusses. */
export function AssistantSourceContext({ panel, children }: { panel: WorkspacePanelId; children: ReactNode }) {
  return <PanelContext.Provider value={panel}>{children}</PanelContext.Provider>;
}

export function useAssistantSourcePanel(): WorkspacePanelId | null {
  return useContext(PanelContext);
}
