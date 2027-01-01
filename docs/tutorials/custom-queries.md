# Custom Queries

Learn to build powerful queries with IFClite.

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

const query = new IfcQuery(store); // store from parseColumnar()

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
import { selectModelMeshes } from '@ifc-lite/geometry/geometry-class';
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
// selectModelMeshes leaves out type geometry: shapes of IFC type objects that
// have no place in the building.
store.spatialIndex = buildSpatialIndex(selectModelMeshes(geometryResult.meshes));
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

For complex analytics, use SQL:

!!! warning "Where `sql()` can start"

    `sql()` imports the bare specifier `@duckdb/duckdb-wasm` at runtime, which
    bundlers do not rewrite, and needs a global `Worker`. In a plain Vite app it
    throws "DuckDB-WASM is not available" even with the package installed (the
    browser needs to resolve the specifier, for example through an import map),
    and in Node it fails with `Worker is not defined`.

!!! warning "`properties` and `quantities` are empty for `.ifc` input"

    A STEP parse deliberately leaves those two tables at zero rows and routes
    reads through the on-demand maps instead (issue #577, and
    `packages/query/src/entity-query.ts` says so at the `findByProperty`
    docstring). Any SQL that joins them returns nothing for a `.ifc` file.

    They carry rows for an **IFCX** store, which builds them through
    `PropertyTableBuilder`, and for a cache written from one. For STEP, read
    properties through `IfcQuery`'s `whereProperty` / `store.getProperties()`,
    which go through the on-demand maps.

```typescript
// sql() lazily initializes DuckDB on the first call - no enable step needed,
// but @duckdb/duckdb-wasm must be installed or sql() throws.
// Simple aggregation
const wallCounts = await query.sql(`
  SELECT type, COUNT(*) as count
  FROM entities
  WHERE type LIKE 'IfcWall%'
  GROUP BY type
`);

// Join with properties. FireRating is an IfcLabel, so its value sits in
// value_string (value_real holds only numeric property values).
const wallsWithFireRating = await query.sql(`
  SELECT
    e.express_id,
    e.name,
    p.value_string as fire_rating
  FROM entities e
  JOIN properties p ON e.express_id = p.entity_id
  WHERE e.type LIKE 'IfcWall%'
    AND p.pset_name = 'Pset_WallCommon'
    AND p.prop_name = 'FireRating'
`);

// Complex analysis
const floorAreaByStorey = await query.sql(`
  WITH storey_spaces AS (
    SELECT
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
    ss.storey_name,
    SUM(q.value) as total_area
  FROM storey_spaces ss
  JOIN quantities q ON ss.space_id = q.entity_id
  WHERE q.quantity_name = 'NetFloorArea'
  GROUP BY ss.storey_name
  ORDER BY total_area DESC
`);
```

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
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { IfcQuery, findPropertyInSets } from '@ifc-lite/query';

// First, parse the IFC file to get store and buffer
const parser = new IfcParser();
const response = await fetch('model.ifc');
const buffer = new Uint8Array(await response.arrayBuffer());
const store = await parser.parseColumnar(buffer.buffer);

// Create query from parsed store
const query = new IfcQuery(store);

// Get walls and their fire ratings
const walls = query.walls().execute();

// Create color map based on fire rating
const colorMap = new Map<number, string>();

for (const wall of walls) {
  // Extract properties on-demand from the parsed store (returns an array of psets)
  const psets = extractPropertiesOnDemand(store, wall.expressId);
  // More than one Pset_WallCommon can exist. Use the first one with FireRating.
  const fireRatingProp = findPropertyInSets(psets, 'Pset_WallCommon', 'FireRating');
  // `FireRating` is an IfcLabel, so the value is a string such as 'REI90'.
  // Reading it as a number leaves every wall at 0 and colours nothing; pull the
  // digits out instead.
  const fireRating = Number(String(fireRatingProp?.value ?? '').match(/\d+/)?.[0] ?? 0);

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
