/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The warnings of the last Export modified IFC (#14871). Outside the button that started it: the Changes panel, which
 * holds one, can be closed before the export is finished. `ExportChangesWarningsHost` shows them.
 */

import { create } from 'zustand';
import type { ExportWarning } from '@/lib/export/shown-warning';

/** One written file and why it is not a plain success. */
export interface WarnedFile { modelId: string; filename: string; warnings: readonly ExportWarning[] }

export const useExportChangesWarnings = create<{ files: readonly WarnedFile[] }>(() => ({ files: [] }));
