/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Lightweight DXF filename sniffing kept separate from `@ifc-lite/drawing-2d`. */

import { resolve as translate } from '@/i18n/registry';
import { toast } from '@/components/ui/toast';

export function isDxfFileName(name: string): boolean {
  return name.toLowerCase().endsWith('.dxf');
}

/** Partition a picked/dropped file list into DXF underlays and model files. */
export function splitDxfFiles(files: File[]): { dxfFiles: File[]; modelFiles: File[] } {
  const dxfFiles: File[] = [];
  const modelFiles: File[] = [];
  for (const file of files) {
    (isDxfFileName(file.name) ? dxfFiles : modelFiles).push(file);
  }
  return { dxfFiles, modelFiles };
}

/** Lazy-load the DXF underlay importer only when the user opens or drops `.dxf` files. */
export function ingestDxfFilesLazily(files: File[]): void {
  if (files.length === 0) return;
  void import('./dxfIngest')
    .then((m) => m.ingestDxfFiles(files))
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[dxf] Failed to load DXF importer:', error);
      toast.error(translate('notices.dxf.failed', { reason: message }));
    });
}
