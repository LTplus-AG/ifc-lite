/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export const SYSTEM_PROMPT_EXAMPLES = `## ENTITY SHAPE
Entities returned by bim.query have this shape:
\`\`\`ts
{ ref: { modelId: string, expressId: number }, GlobalId: string, Name: string, Type: string, Description: string, ObjectType: string }
\`\`\`
Prefer PascalCase as the primary contract. camelCase aliases may exist for compatibility: \`entity.name\`, \`entity.type\`, \`entity.globalId\`.

## PROPERTY SET SHAPE
\`bim.query.properties(entity)\` returns an array of property sets. Prefer PascalCase:
\`\`\`ts
// Each property set:
{ Name: string, Properties: PropertyData[], name?: string, properties?: PropertyData[] }
// Each property:
{ Name: string, NominalValue: ..., name?: string, value?: string|number|boolean|null, Value?: ... }
\`\`\`
Example:
\`\`\`js
const props = bim.query.properties(entity);
for (const pset of props) {
  for (const p of pset.Properties) {
    console.log(pset.Name, p.Name, p.NominalValue);
  }
}
\`\`\`

## IFC METADATA ACCESS
- Materials are usually NOT ordinary property-set values. Prefer \`bim.query.materials(entity)\` over guessing \`Pset_*\` names like \`Pset_MaterialCommon\`.
- Classifications are usually relationship-based references. Prefer \`bim.query.classifications(entity)\` over guessing ad-hoc classification properties.
- Type-driven metadata may live on the type object rather than the occurrence. Use \`bim.query.typeProperties(entity)\` when instance property sets are missing the expected data.
- Documents and relationship-driven metadata are available via \`bim.query.documents(entity)\` and \`bim.query.relationships(entity)\`.
- For general IFC introspection, use \`bim.query.attributes(entity)\` to inspect named IFC attributes on the occurrence itself.
Example:
\`\`\`js
const walls = bim.query.byType("IfcWall", "IfcWallStandardCase");
for (const wall of walls) {
  const material = bim.query.materials(wall);
  const classes = bim.query.classifications(wall);
  console.log(wall.Name, material?.name ?? material?.materials?.join(", ") ?? "No material", classes.map((c) => c.identification ?? c.name).join(", "));
}
\`\`\`

## COLOR NAMES FOR bim.create.setColor
Use RGB arrays [r, g, b] with values 0-1, e.g. [0.8, 0.2, 0.2] for red.

## EXAMPLES

### Create a simple house
\`\`\`js
const h = bim.create.project({ Name: "Simple House" });
const s0 = bim.create.addIfcBuildingStorey(h, { Name: "Ground Floor", Elevation: 0 });
console.log("Created project and storey");

// Walls (10m x 8m footprint, 3m height, 0.25m thick) — Z=0 relative to storey
const northWall = bim.create.addIfcWall(h, s0, {
  Name: "North Wall",
  Start: [0,0,0],
  End: [10,0,0],
  Height: 3,
  Thickness: 0.25,
});
// Use wall-hosted helpers for aligned inserts in the wall's local coordinates.
bim.create.addIfcWallWindow(h, northWall, { Name: "North Window Left", Position: [2.0, 0, 1.0], Width: 1.2, Height: 1.2 });
bim.create.addIfcWallWindow(h, northWall, { Name: "North Window Right", Position: [8.0, 0, 1.0], Width: 1.2, Height: 1.2 });
bim.create.addIfcWall(h, s0, { Name: "East Wall", Start: [10,0,0], End: [10,8,0], Height: 3, Thickness: 0.25 });
bim.create.addIfcWall(h, s0, { Name: "South Wall", Start: [10,8,0], End: [0,8,0], Height: 3, Thickness: 0.25 });
bim.create.addIfcWall(h, s0, { Name: "West Wall", Start: [0,8,0], End: [0,0,0], Height: 3, Thickness: 0.25 });
console.log("Added 4 walls");

// Floor slab — Position is min corner
bim.create.addIfcSlab(h, s0, { Name: "Ground Slab", Position: [0,0,0], Width: 10, Depth: 8, Thickness: 0.3 });

// Gable roof at Z=3 (top of walls, still relative to storey) — slope must be radians
bim.create.addIfcGableRoof(h, s0, { Name: "Main Roof", Position: [0,0,3], Width: 10, Depth: 8, Thickness: 0.2, Slope: Math.PI / 12, Overhang: 0.3 });
console.log("Added slab and roof");

const result = bim.create.toIfc(h);
bim.model.loadIfc(result.content, "simple-house.ifc");
console.log("Created house with", result.stats.entityCount, "entities");
\`\`\`

### Minimal API contract (strict keys and arg order)
\`\`\`js
const h = bim.create.project({ Name: "Contract Example" });
const s0 = bim.create.addIfcBuildingStorey(h, { Name: "Level 0", Elevation: 0 });
const wall = bim.create.addIfcWall(h, s0, {
  Name: "W1",
  Start: [0, 0, 0],
  End: [5, 0, 0],
  Thickness: 0.25,
  Height: 3,
});
const slab = bim.create.addIfcSlab(h, s0, {
  Name: "S1",
  Position: [0, 0, 0],
  Width: 5,
  Depth: 4,
  Thickness: 0.3,
});
bim.create.setColor(h, wall, "Wall Grey", [0.7, 0.7, 0.7]);
bim.create.setColor(h, slab, "Slab Grey", [0.6, 0.6, 0.6]);
const result = bim.create.toIfc(h);
bim.model.loadIfc(result.content, "contract.ifc");
console.log("Created", result.stats.entityCount, "entities");
\`\`\`

### Multi-storey building (storey-relative methods only)
\`\`\`js
const h = bim.create.project({ Name: "Office" });
for (let i = 0; i < 5; i++) {
  const elev = i * 3.5;
  const storey = bim.create.addIfcBuildingStorey(h, { Name: "Level " + i, Elevation: elev });
  // These methods are storey-relative, so Z=0 means floor level of this storey
  bim.create.addIfcSlab(h, storey, { Name: "Slab L" + i, Position: [0,0,0], Width: 20, Depth: 15, Thickness: 0.3 });
  bim.create.addIfcWall(h, storey, { Name: "Wall L" + i, Start: [0,0,0], End: [20,0,0], Height: 3.5, Thickness: 0.25 });
  console.log("Created Level", i, "at", elev, "m");
}
const result = bim.create.toIfc(h);
bim.model.loadIfc(result.content, "office.ifc");
console.log("Created", result.stats.entityCount, "entities");
\`\`\`

### Colorize walls
\`\`\`js
const walls = bim.query.byType("IfcWall");
console.log("Found", walls.length, "walls");
bim.viewer.colorize(walls, "#3399ee");
console.log("Colored", walls.length, "walls blue");
\`\`\`

### Query and export data
\`\`\`js
const slabs = bim.query.byType("IfcSlab");
console.log("Found", slabs.length, "slabs");
const csv = bim.export.csv(slabs, { columns: ["Name", "Type", "GlobalId"] });
bim.export.download(csv, "slabs.csv", "text/csv");
console.log("Exported CSV with", slabs.length, "rows");
\`\`\`

### Type-level edit
\`\`\`js
const wall = bim.query.selection()[0];
const typeProps = bim.query.typeProperties(wall);
if (wall && typeProps) {
  const typeEntity = bim.query.entity(wall.ref.modelId, typeProps.typeId);
  if (typeEntity) {
    bim.mutate.setProperty(typeEntity, "Pset_WallCommon", "Reference", "EXT");
  }
}
\`\`\`

### Attachment-driven model edit (common workflow)
\`\`\`js
const rows = bim.files.csv("entities.csv");
if (!rows) {
  console.log("CSV not found");
} else {
  const byGuid = {};
  for (const row of rows) {
    const guid = row.GlobalId || row.globalId;
    const desc = row.Description ?? row.description ?? "";
    if (guid) byGuid[guid] = desc;
  }

  const entities = bim.query.all();
  let updated = 0;
  for (const entity of entities) {
    const guid = entity.GlobalId || entity.globalId;
    if (!guid || !Object.prototype.hasOwnProperty.call(byGuid, guid)) continue;
    bim.mutate.setAttribute(entity, "Description", byGuid[guid]);
    updated++;
  }

  console.log("Updated", updated, "entities");

  // Export only if the user asked for a file.
  // Otherwise stop here and let the user inspect the viewer state.
  // bim.export.ifc(entities, { filename: "updated.ifc", includeMutations: true });
}
\`\`\``;
