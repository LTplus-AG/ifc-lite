/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** README text about the meshes a server sends, for both server starters. */

/** What the "Meshes" number of the example programs counts. */
export const MESH_COUNT_NOTE = `The example programs print how many meshes the server sent. That number also
counts rooms, zones, openings and virtual elements, which are not built parts.`;

/** How to draw the meshes: only what is built, each part in its place. */
export const DRAW_MESHES = `To draw them in a browser, also run \`npm install @ifc-lite/geometry @ifc-lite/renderer\`.
\`renderer\` is a ready \`Renderer\` from \`@ifc-lite/renderer\`.

\`\`\`typescript
import { isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';
import type { MeshData as ServerMeshData } from '@ifc-lite/server-client';

// Server meshes use snake_case fields; map them to the renderer's MeshData.
// Keep \`origin\`: positions are relative to it (position in the mesh frame = origin + position).
const toRendererMesh = (m: ServerMeshData) => ({
  expressId: m.express_id,
  ifcType: m.ifc_type,
  positions: m.positions,
  normals: m.normals,
  indices: m.indices,
  color: m.color,
  origin: m.origin,
  geometryClass: m.geometry_class,
  geometryItemId: m.geometry_item_id,
  materialId: m.material_id,
  material: { metallic: m.metallic, roughness: m.roughness },
});

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors.
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
// Leaves these out, and type geometry: shapes of IFC type objects that have no place in the building.
const isBuilt = (m: ServerMeshData) =>
  isPlacedGeometryClass(m.geometry_class ?? 0) && !notBuilt.includes(m.ifc_type);

await client.parseParquetStream(ifcBuffer, (batch) => {
  // Draw each batch as it arrives
  renderer.addMeshes(batch.meshes.filter(isBuilt).map(toRendererMesh));
});
\`\`\``;
