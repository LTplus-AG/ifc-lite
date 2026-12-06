/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Lightweight DXF filename sniffing kept separate from `@ifc-lite/drawing-2d`. */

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
