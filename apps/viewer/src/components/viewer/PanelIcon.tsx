/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { WorkspacePanelId } from '@/lib/panels/registry';
import { panelIcon } from './house-icons';

/** A panel's symbol from the shared list, for menus that map over panels. */
export function PanelIcon({ id, className }: { id: WorkspacePanelId; className?: string }) {
  const Icon = panelIcon(id);
  return Icon ? <Icon className={className} aria-hidden="true" /> : null;
}
