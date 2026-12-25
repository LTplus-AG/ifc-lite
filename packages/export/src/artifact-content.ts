/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight artifact content checks (`@ifc-lite/export/artifact-content`)
 * with zero runtime dependencies on `@ifc-lite/parser`, `@ifc-lite/geometry`,
 * or `@ifc-lite/data`.
 */

export { countGlbMeshes } from './glb-count.js';
export { countObjVertices, hasObjVertex } from './obj.js';
export {
  countJsonldNodes,
  countStepEntities,
  countUsdMeshes,
  hasStepEntity,
  hasUsdMesh,
} from './zero-content.js';
export { exportRustArtifact } from './rust-artifact.js';
