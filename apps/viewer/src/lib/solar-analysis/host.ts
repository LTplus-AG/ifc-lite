/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { create } from 'zustand';
import type { Site } from './types';

export type ResolvedSite = Site & { assumed: boolean; projected: boolean; sourceModelId?: string };
export const useAnalysisHost = create<{ requested: boolean; showing: boolean; site: ResolvedSite | null }>(() => ({
  requested: false, showing: false, site: null,
}));

export function publishSite(site: ResolvedSite | null) {
  if (JSON.stringify(useAnalysisHost.getState().site) !== JSON.stringify(site)) useAnalysisHost.setState({ site });
}
