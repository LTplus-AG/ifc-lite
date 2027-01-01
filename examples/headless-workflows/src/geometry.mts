/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFile, writeFile } from 'node:fs/promises';
import { Console } from 'node:console';
import { withModelBytes } from './common.mjs';

// This standalone process reserves stdout for its machine-readable result.
globalThis.console = new Console({ stdout: process.stderr, stderr: process.stderr });
const bytes = await readFile(process.argv[2] ?? 'model.ifc');
// Finish and close the data preflight before initializing the geometry runtime.
const report = await withModelBytes(bytes, model => model.report);
const { GeometryProcessor } = await import('@ifc-lite/geometry');
const { selectModelMeshes } = await import('@ifc-lite/geometry/geometry-class');
const { renderFrameWorldMatrix } = await import('@ifc-lite/geometry/world-frame');
const processor = new GeometryProcessor({ enableInstancing: false });
try {
  await processor.init();
  const result = await processor.process(bytes);
  // Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors.
  const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
  const meshes = selectModelMeshes(result.meshes) // without type geometry
    .filter(mesh => !notBuilt.includes(mesh.ifcType ?? ''));
  // Meshes of a model far from zero arrive moved close to it. The matrix puts the GLB back in its place.
  const glb = processor.exportGlbFromMeshes(meshes, false, true, false, renderFrameWorldMatrix(result.coordinateInfo));
  if (!glb) throw new Error('The geometry runtime did not produce a GLB');
  const output = process.argv[3] ?? 'model.glb';
  await writeFile(output, glb);
  process.stdout.write(`${JSON.stringify({ output, meshes: meshes.length, report, coordinateInfo: result.coordinateInfo })}\n`);
} finally { processor.dispose(); }
