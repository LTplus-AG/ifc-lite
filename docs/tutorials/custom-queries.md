# Custom Queries

Learn to query IFC models with IFClite.

In scripts and apps, start with `bim.query()` (from `openModel` in `@ifc-lite/sdk/headless`; `bim.query.byType()` is only inside the viewer sandbox). Use `IfcQuery` (this tutorial) when you already hold an `IfcDataStore` from `parseModel()`, and `@ifc-lite/rules` when you want reusable `.rules.json` checks.

## Query Basics

```mermaid
flowchart LR
    Start["Query Builder"]
    Filter1["Type Filter"]
    Filter2["Property Filter"]
    Filter3["Spatial Filter"]
    Output["Results"]

    Start --> Filter1 --> Filter2 --> Filter3 --> Output
```

## Fluent API Examples

### Basic Type Queries

```typescript
import { IfcQuery } from '@ifc-lite/query';

const query = new IfcQuery(store); // store from parseModel()

// Get all walls
const walls = query.walls().execute();

// Get all doors and windows
const openings = query
  .ofType('IfcDoor', 'IfcWindow')
  .execute();

// Get only standard walls
const standardWalls = query
  .ofType('IfcWallStandardCase')
  .execute();
```

### Property Filters

```typescript
// External walls only
const externalWalls = query
  .walls()
  .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
  .execute();

// Fire-rated walls. `Pset_WallCommon.FireRating` is an IfcLabel, so compare it
// as a string: comparisons are same-type only, and `'>=', 60` against 'REI60'
// matches nothing.
const fireRatedWalls = query
  .walls()
  .whereProperty('Pset_WallCommon', 'FireRating', 'startsWith', 'REI')
  .execute();

// Numeric comparison on a genuinely numeric property
const wellInsulated = query
  .walls()
  .whereProperty('Pset_WallCommon', 'ThermalTransmittance', '<=', 0.25)
  .execute();

// Load-bearing walls
const loadBearing = query
  .walls()
  .whereProperty('Pset_WallCommon', 'LoadBearing', '=', true)
  .execute();

// Combine multiple filters
const criticalWalls = query
  .walls()
  .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
  .whereProperty('Pset_WallCommon', 'FireRating', '=', 'REI90')
  .whereProperty('Pset_WallCommon', 'LoadBearing', '=', true)
  .execute();
```

### Quantity Filters

Quantity sets go through the same call: name the `Qto_` set where a property
set would go.

```typescript
const largeWalls = query
  .walls()
  .whereProperty('Qto_WallBaseQuantities', 'NetSideArea', '>', 10)
  .execute();
```

For anything the operators do not cover (summing, ratios between two
quantities), read quantities per entity via the graph API
(`EntityNode.quantities()`) and filter in JavaScript.

```typescript
function quantityValue(q: IfcQuery, expressId: number, name: string): number | null {
  for (const qset of q.entity(expressId).quantities()) {
    const found = qset.quantities.find(x => x.name === name);
    if (found) return found.value;
  }
  return null;
}

// Large walls by area (> 20 m2)
const largeWalls = query
  .walls()
  .execute()
  .filter(w => (quantityValue(query, w.expressId, 'NetSideArea') ?? 0) > 20);

// Thick slabs (>= 300 mm in a model authored in metres: quantity values are in
// the file's own length unit). `Qto_SlabBaseQuantities.Width` is the thickness.
const thickSlabs = query
  .slabs()
  .execute()
  .filter(s => (quantityValue(query, s.expressId, 'Width') ?? 0) >= 0.3);
```

### Spatial Queries

Spatial queries are keyed by numeric express id. `query.storeys` returns the
storey nodes (sorted by elevation), `onStorey(storeyId)` returns the elements
contained on that storey, and `inBounds(aabb)` queries by a bounding box.

```typescript
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';
import { buildSpatialIndex } from '@ifc-lite/spatial';

// Get all elements on ground floor (find the storey node by name first)
const groundFloor = query.storeys.find(s => s.name === 'Ground Floor');
const groundFloorElements = groundFloor
  ? query.onStorey(groundFloor.expressId).execute()
  : [];

// Get elements within a bounding box.
// `inBounds` reads `store.spatialIndex`, which processing geometry does NOT
// set on its own -- build it first from the processed meshes
// (`npm install @ifc-lite/spatial`), or this throws
// "Spatial index not available. Geometry must be processed first."
// The box is in the mesh frame: Y-up, not the IFC file's Z-up.
// isPlacedGeometryClass leaves out type geometry: shapes of IFC type objects that
// have no place in the building. For a type library, selectModelMeshes keeps unused types.
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
store.spatialIndex = buildSpatialIndex(
  geometryResult.meshes.filter(
    (m) => isPlacedGeometryClass(geometryClassOf(m)) && !notBuilt.includes(m.ifcType ?? ''),
  ),
);
const buildingElements = query
  .inBounds({ min: [0, 0, 0], max: [100, 100, 30] })
  .execute();

// Get spaces on a specific storey. Spaces are spatial structure, so
// `onStorey` does not return them: follow the storey's relationships instead
// (usually IfcRelAggregates; some exporters use containment).
const level1 = query.storeys.find(s => s.name === 'Level 1');
const storeySpaces = level1
  ? [...level1.decomposes(), ...level1.contains()].filter(e => e.type === 'IfcSpace')
  : [];
```

### Relationship Traversal

The graph API (`query.entity(id)`) returns an `EntityNode`. Traversal methods
return `EntityNode` or `EntityNode[]` directly (no terminal call).

```typescript
// Get the openings (voids) cut into a wall
const wallOpenings = query
  .entity(wallId)
  .voids();

// Get the elements contained in a space
const spaceElements = query
  .entity(spaceId)
  .contains();

// Find what contains this element (returns an EntityNode or null)
const container = query
  .entity(elementId)
  .containedIn();
```

## Building Complex Queries

### Query Composition

```typescript
import { EntityQuery } from '@ifc-lite/query';

// Create reusable query parts
function externalElements(q: EntityQuery): EntityQuery {
  return q.whereProperty('Pset_WallCommon', 'IsExternal', '=', true);
}

function fireRated(q: EntityQuery, rating: string): EntityQuery {
  return q.whereProperty('Pset_WallCommon', 'FireRating', '=', rating);
}

// Compose queries
const externalFireRatedWalls = fireRated(
  externalElements(query.walls()),
  'REI60'
).execute();
```

### Query Unions

```typescript
// Combine results from multiple queries
const structuralElements = [
  ...query.walls().whereProperty('Pset_WallCommon', 'LoadBearing', '=', true).execute(),
  ...query.columns().execute(),
  ...query.beams().execute(),
  ...query.slabs().execute()
];
```

### Exclusion Patterns

```typescript
import { getInheritanceChainAcrossSchemas } from '@ifc-lite/parser';

// `all()` also returns spatial containers, relationships, units and styles, so
// keep the IfcElement subtypes, minus openings and other features
const physicalElements = query
  .all()
  .execute()
  .filter(e => {
    const chain = getInheritanceChainAcrossSchemas(e.type);
    return chain.includes('IfcElement') && !chain.includes('IfcFeatureElement');
  });
```

## SQL Queries

For browser-side analytics, use `sql()`:

!!! warning "Where `sql()` can start"

    `sql()` runs in the browser only. It imports the bare specifier
    `@duckdb/duckdb-wasm` at runtime, which bundlers do not rewrite, and needs
    a global `Worker`. In a plain Vite app it throws "DuckDB-WASM is not
    available" even with the package installed (the browser needs to resolve
    the specifier, for example through an import map), and in Node it fails
    with `Worker is not defined`.

!!! warning "`properties` and `quantities` are empty for `.ifc` input"

    STEP leaves both SQL tables empty (issue #577). An inner join to either
    drops all rows. Use `query.walls().whereProperty(...)` to filter,
    `store.getProperties(id)` for properties and `query.entity(id).quantities()`
    for quantities.

    An **IFCX** store, or a cache written from one, can have rows in either table,
    depending on the source data.

### STEP and IFCX stores (`entities` and `relationships`)

These queries use only `entities` and `relationships`, so they run on both STEP
and IFCX stores once DuckDB is available in the browser:

```typescript
// sql() lazily initializes DuckDB on the first call - no enable step needed,
// but @duckdb/duckdb-wasm must be installed or sql() throws.
const wallCounts = await query.sql(`
  SELECT type, COUNT(*) AS wall_count FROM entities
  WHERE type IN ('IfcWall', 'IfcWallStandardCase') GROUP BY type
`);

const spacesByStorey = await query.sql(`
  SELECT s.express_id AS storey_id, s.name AS storey_name,
         COUNT(DISTINCT e.express_id) AS space_count
  FROM entities s
  LEFT JOIN relationships r ON r.source_id = s.express_id
    AND r.rel_type IN ('IfcRelAggregates', 'IfcRelContainedInSpatialStructure')
  LEFT JOIN entities e ON e.express_id = r.target_id AND e.type = 'IfcSpace'
  WHERE s.type = 'IfcBuildingStorey'
  GROUP BY s.express_id, s.name ORDER BY space_count DESC, storey_id
`);

console.table(wallCounts.toJSON());
console.table(spacesByStorey.toJSON());
```

Only direct links count. No storeys means no rows. A storey with no directly
linked space counts as zero. Check the source relationships before interpreting
zero.

### IFCX stores with populated property and quantity tables

Use these queries when the IFCX store, or a cache written from one, has the rows
they need. `FireRating` is text, so read it from `value_string`. Real numbers are
in `value_real`, integers in `value_int`.

```typescript
// IFCX only: join with properties
const wallsWithFireRating = await query.sql(`
  SELECT
    e.express_id,
    e.name,
    p.value_string as fire_rating
  FROM entities e
  JOIN properties p ON e.express_id = p.entity_id
  WHERE e.type IN ('IfcWall', 'IfcWallStandardCase')
    AND p.pset_name = 'Pset_WallCommon'
    AND p.prop_name = 'FireRating'
`);

// IFCX only: sum recorded space areas per storey
const floorAreaByStorey = await query.sql(`
  WITH storey_spaces AS (
    SELECT DISTINCT
      s.express_id as storey_id,
      s.name as storey_name,
      e.express_id as space_id
    FROM entities s
    JOIN relationships r ON s.express_id = r.source_id
    JOIN entities e ON r.target_id = e.express_id
    WHERE s.type = 'IfcBuildingStorey'
      AND e.type = 'IfcSpace'
      AND r.rel_type IN ('IfcRelAggregates', 'IfcRelContainedInSpatialStructure')
  )
  SELECT
    ss.storey_id,
    ss.storey_name,
    SUM(q.value) as total_area
  FROM storey_spaces ss
  JOIN quantities q ON ss.space_id = q.entity_id
  WHERE q.quantity_name = 'NetFloorArea'
  GROUP BY ss.storey_id, ss.storey_name
  ORDER BY total_area DESC, ss.storey_id
`);
```

Use this sum only when each space has one recorded `NetFloorArea` and all of them
use the same area unit. SQL adds the plain numbers and doesn't convert units.
Missing quantities contribute no row.

## Visualization Integration

### Color by Query

!!! note "Applying the colours"
    This example builds the colour map. To paint it, convert each entry to an
    RGBA tuple in 0-1 and pass the map to
    `renderer.getScene().setColorOverrides(overrides, device, pipeline)`, with
    `device` from `renderer.getGPUDevice()` and `pipeline` from
    `renderer.getPipeline()`. Both getters return `null` before the renderer
    is initialised (or after its device is lost), so check both before the
    call. `clearColorOverrides()` removes the overrides.

```typescript
import { parseModel, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { IfcQuery, findPropertyInSets } from '@ifc-lite/query';

// First, parse the IFC file and check scan completeness
const response = await fetch('model.ifc');
if (!response.ok) throw new Error(response.statusText);
const buffer = new Uint8Array(await response.arrayBuffer());
const { store, report } = await parseModel(buffer);
if (report.completeness !== 'complete') {
  throw new Error(`Incomplete IFC scan: ${report.completeness}`);
}

// Create query from parsed store
const query = new IfcQuery(store);

// Narrow by type first: extractPropertiesOnDemand reads from the STEP source
// buffer per entity, so avoid calling it across every entity in the model.
const walls = query.walls().execute();

// Create color map based on fire rating
const colorMap = new Map<number, string>();

for (const wall of walls) {
  // Extract properties on-demand from the parsed store (returns an array of psets)
  const psets = extractPropertiesOnDemand(store, wall.expressId);
  // More than one Pset_WallCommon can exist. Use the first one with FireRating.
  const fireRatingProp = findPropertyInSets(psets, 'Pset_WallCommon', 'FireRating');
  // `FireRating` is an IfcLabel, so the value is a string such as 'REI90'.
  // Only match simple minute labels; skip missing or unsupported labels.
  const match = String(fireRatingProp?.value ?? '').trim().match(/^(?:REI|EI|R)?\s*(\d+)$/i);
  if (!match) continue;
  const fireRating = Number(match[1]);

  if (fireRating >= 90) {
    colorMap.set(wall.expressId, 'red');
  } else if (fireRating >= 60) {
    colorMap.set(wall.expressId, 'orange');
  } else if (fireRating >= 30) {
    colorMap.set(wall.expressId, 'yellow');
  }
}

console.log('Fire rating analysis:', colorMap);
```

Only simple minute labels are coloured. Missing, unsupported and below-30 values
stay uncoloured. An empty map is valid.

### Isolate Query Results

```typescript
// Isolate external walls (show only these)
const externalWalls = query
  .walls()
  .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
  .execute();

const isolatedIds = new Set(externalWalls.map(w => w.expressId));
renderer.render({ isolatedIds });
```

### Selection from Query

```typescript
// Select all fire-rated walls
const fireRated = query
  .walls()
  .whereProperty('Pset_WallCommon', 'FireRating', 'startsWith', 'REI')
  .execute();

const selectedIds = new Set(fireRated.map(e => e.expressId));
renderer.render({ selectedIds });
```

## Performance Tips

### 1. Filter Early

```typescript
// Good: filter by type first
const result = query
  .walls()  // Narrow down first
  .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
  .execute();

// Bad: property-filter across every entity instead of narrowing by type first
// (EntityQuery has no .ofType(); type filtering must come from IfcQuery, e.g. query.walls())
const allExternal = query
  .all()
  .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
  .execute();
```

This matters most on STEP (`.ifc`) models, where property sets are read lazily
from the source buffer rather than from a pre-built index: `whereProperty`
resolves every surviving *candidate*, so the cost is proportional to how many
entities reach the filter, and on a large model the unscoped form can cost many
times the type-scoped one. Restoring that model from cache does not change this:
the cache stores the property table as it was built, and a STEP parse leaves it
empty. What decides the path is the store rather than the file format — a query
answers from the property index whenever the store carries table rows, at a cost
that scales with the number of rows carrying the name. Both paths return the
same entities.

### 2. Use Count for Checks

<!-- docs-check: skip -->
```typescript
// Good: just check count (count() is async, so await it)
const hasExternalWalls = (await query
  .walls()
  .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
  .count()) > 0;

// Bad: get all results just to check existence
const externalWalls = query
  .walls()
  .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
  .execute();
const hasExternalWalls = externalWalls.length > 0;
```

### 3. Use SQL for Complex Analytics

```typescript
// For simple queries: Fluent API
const walls = query.walls().execute();

// For aggregations: SQL
const stats = await query.sql(`
  SELECT type, COUNT(*) AS count
  FROM entities
  GROUP BY type
  ORDER BY count DESC
`);
```

## Next Steps

- [Extending the Parser](extending-parser.md) - Custom processing
- [API Reference](../api/typescript.md) - Query API
