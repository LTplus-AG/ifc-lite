# Querying Data

Guide to querying IFC data with IFClite.

## Overview

Choose the query surface that fits where your code runs:

| Where you are | Use | Guide |
|---|---|---|
| Scripts and apps (`openModel` from `@ifc-lite/sdk/headless`, or viewer SDK) | `bim.query()` (tracks live mutations too) | [Scripting SDK](scripting-sdk.md) |
| Viewer QuickJS sandbox | `bim.query.byType(...)` (plain object, not a function call) | [Scripting SDK](scripting-sdk.md) |
| Your own pipeline with an `IfcDataStore` | `new IfcQuery(store)` fluent API | This page |
| One-line filters (CLI `query --select`, MCP `query_entities.selector`, viewer Filter) | Selector syntax (`parseSelector`). The CLI and MCP accept class terms and exact-name property or quantity comparisons. Unsupported terms are rejected. | [Selector Syntax](selector-syntax.md) |
| Browser-only SQL over columnar tables | `query.sql(...)` (DuckDB-WASM; STEP property/quantity tables are empty) | [SQL Queries](#sql-queries) |

`IfcQuery`'s fluent and SQL bulk queries read the parsed `IfcDataStore` passed
to its constructor. They do not include entities created or deleted in a
session's mutation view. Use `bim.query()` from the SDK for live edited models.

```mermaid
flowchart TB
    subgraph Sources["Data Sources"]
        Entities["Entity Table"]
        Props["Property Table"]
        Graph["Relationship Graph"]
    end

    subgraph Query["Query Interfaces"]
        Fluent["Fluent API"]
        SQL["SQL (DuckDB)"]
        Direct["Direct Access"]
    end

    subgraph Output["Output"]
        Arrays["Entity Arrays"]
        Values["Property Values"]
        Trees["Hierarchy Trees"]
    end

    Sources --> Query
    Query --> Output
```

## Fluent Query API

### Basic Queries

Start with the bytes of an IFC file in an `ArrayBuffer` named `buffer`
(see [Parsing](parsing.md)). This example counts the walls and prints up to
five rows so you can check the model before applying any property filters.

```typescript
import { parseModel } from '@ifc-lite/parser';
import { IfcQuery } from '@ifc-lite/query';

const { store, report } = await parseModel(buffer);
if (report.completeness !== 'complete') {
  throw new Error(`Incomplete parse: ${report.completeness}`);
}
const query = new IfcQuery(store);
const wallQuery = query.walls().limit(5);
console.log('Total walls', await wallQuery.count());
console.table(wallQuery.execute().map(w => ({
  expressId: w.expressId, type: w.type, name: w.name,
})));
```

`count()` counts all matches even when the page is smaller. The builder keeps
its limit, so start a fresh chain with `query.walls()` for the full set.
If the total is zero, sample the first 20 entity types with
`query.all().limit(20).execute().map(e => e.type)` or try another class.

```typescript
// Get all walls
const walls = query.walls().execute();

// Get all doors
const doors = query.doors().execute();

// Get all windows
const windows = query.windows().execute();

// Get specific entity types
const beams = query.ofType('IFCBEAM').execute();
const columns = query.ofType('IFCCOLUMN').execute();
```

### Type Shortcuts

| Method | Entity Type |
|--------|-------------|
| `.walls()` | IFCWALL, IFCWALLSTANDARDCASE, IFCWALLELEMENTEDCASE |
| `.doors()` | IFCDOOR |
| `.windows()` | IFCWINDOW |
| `.slabs()` | IFCSLAB, IFCSLABELEMENTEDCASE |
| `.columns()` | IFCCOLUMN |
| `.beams()` | IFCBEAM |
| `.spaces()` | IFCSPACE |

### Property Filters

```typescript
// Filter by property value
const externalWalls = query
  .walls()
  .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
  .execute();

// Filter by numeric comparison
const wellInsulated = query
  .walls()
  .whereProperty('Pset_WallCommon', 'ThermalTransmittance', '<=', 0.25)
  .execute();

// Filter by boolean
const loadBearing = query
  .walls()
  .whereProperty('Pset_WallCommon', 'LoadBearing', '=', true)
  .execute();

// Filter by string pattern
const fireRated = query
  .walls()
  .whereProperty('Pset_WallCommon', 'FireRating', 'startsWith', 'REI')
  .execute();

// Quantity sets work through the same call — name the Qto_ set as the
// first argument
const largeWalls = query
  .walls()
  .whereProperty('Qto_WallBaseQuantities', 'NetSideArea', '>', 10)
  .execute();
```

Comparisons are same-type only: `'60'` (a string `FireRating`) does not match
the number `60`, and a `null` on either side never matches — not even with `!=`.
`contains` and `startsWith` are string-only. A filter matches when *any*
property of that name, in *any* set of that name, satisfies it — which can
differ from `EntityNode.property()`, a single-value getter that returns the
first match, for an entity that carries the same property twice.

!!! note "Scope the query before filtering on a property"

    On a STEP (`.ifc`) model the property sets are read lazily from the source
    buffer rather than from a pre-built index, so `whereProperty` resolves each
    *candidate* entity and the cost grows with how many entities reach the
    filter. Call `.walls()` / `.ofType(...)` / `.onStorey(...)` first:
    `query.all().whereProperty(...)` resolves every entity in the model, which on
    a large model can cost many times the type-scoped form.

    This applies to a **cache-restored** `.ifc` model too: the cache stores the
    property table as it was built, and a STEP parse leaves it empty, so a
    restored model resolves per candidate exactly like a fresh parse.

    The rule is the store, not the file format: a query answers from the
    property index whenever the store carries table rows, and resolves per
    candidate when it does not. An indexed store's cost scales with the number
    of rows carrying the name rather than with the candidate count. Both paths
    return the same entities.

### Chained Queries

```mermaid
flowchart LR
    Start["query"]
    Type["walls()"]
    Filter1["whereProperty()"]
    Filter2["whereProperty()"]
    Output["execute()"]

    Start --> Type --> Filter1 --> Filter2 --> Output
```

```typescript
// Complex query chain
const walls = query
  .walls()
  .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
  .whereProperty('Pset_WallCommon', 'FireRating', '=', 'REI60')
  .whereProperty('Qto_WallBaseQuantities', 'NetSideArea', '>', 10)
  .execute();

// execute() returns QueryResultEntity[]; project the fields you need
const results = walls.map(w => ({ expressId: w.expressId, name: w.name, type: w.type }));

console.log(results);
// [
//   { expressId: 123, name: 'Wall-001', type: 'IfcWall' },
//   { expressId: 456, name: 'Wall-002', type: 'IfcWallStandardCase' },
//   ...
// ]
```

### Paging, Counting and Other Entry Points

```typescript
// Page through results; offset() is applied before limit()
const page = query.walls().offset(20).limit(10).execute();

// ids(), count() and first() are async
const ids = await query.doors().ids();
const doorCount = await query.doors().count(); // ignores limit() and offset()
const firstSlab = await query.slabs().first(); // QueryResultEntity | null

// Start from one entity, or from the whole model
const one = query.byId(123).execute();
const everything = query.all().limit(100).execute();

// Load property and quantity sets with the results
const withData = query.spaces().includeProperties().includeQuantities().execute();
```

`includeGeometry()` and `includeAll()` exist, but `QueryResultEntity.geometry`
is always `null` today. `query.project` returns the `IfcProject` node and
`query.hierarchy` the raw `SpatialHierarchy` (both `null` without one).
`inBounds(aabb)` and `raycast(origin, direction)` need `store.spatialIndex`
and throw when it is missing; `onStorey()` throws without a spatial hierarchy.

## Spatial Queries

### Hierarchy Navigation

```mermaid
graph TD
    Project["IfcProject"]
    Site["IfcSite"]
    Building["IfcBuilding"]
    Storey1["Storey: Ground Floor"]
    Storey2["Storey: First Floor"]
    Wall1["Wall-001"]
    Wall2["Wall-002"]
    Door["Door-001"]

    Project --> Site
    Site --> Building
    Building --> Storey1
    Building --> Storey2
    Storey1 --> Wall1
    Storey1 --> Wall2
    Wall1 --> Door
```

```typescript
// Get all storeys (getter, returns EntityNode[])
const storeys = query.storeys;

// Different buildings can have storeys with the same name.
console.table(storeys.map(s => ({ expressId: s.expressId, name: s.name })));
const groundFloors = storeys.filter(s => s.name === 'Ground Floor');
for (const floor of groundFloors) {
  const elements = query.onStorey(floor.expressId).execute();
  console.log(floor.expressId, elements.length);
}

// Direct containment only. Each contains() call follows one hop.
const buildingElements = storeys.flatMap(storey => storey.contains());

// Navigate up from a wall that exists in this model.
const firstWall = await query.walls().first();
if (firstWall) {
  const wall = query.entity(firstWall.expressId);
  console.log(wall.containedIn()?.name, wall.building()?.name);
}
```

If the loop prints nothing, check the names in the table. To target one
storey, pass its express ID to `query.onStorey()`. An empty `query.storeys`
can also mean the spatial hierarchy is missing. Check `query.hierarchy`
before calling `onStorey()`, which throws in that case.

### Spatial Relationships

```typescript
// Get entities contained by a spatial container (returns EntityNode[])
const contained = query.entity(storeyId).contains();

// Get the container of an element (EntityNode | null)
const container = query.entity(wallId).containedIn();
```

## Relationship Queries

### Finding Related Entities

```typescript
// Get property sets for an entity (returns PropertySet[])
const psets = query.entity(wallId).properties();

// Get quantity sets for an entity (returns QuantitySet[])
const qtos = query.entity(wallId).quantities();

// Get openings in a wall (VoidsElement, returns EntityNode[])
const openings = query.entity(wallId).voids();

// Get filling elements (doors/windows in openings; FillsElement)
const fillings = query.entity(openingId).filledBy();
```

### Relationship Types

`related(ref, relationshipType, direction)` accepts the exact EXPRESS name of
every schema-resolvable concrete `IfcRelationship` subtype available in the
model's IFC schema. IFC2X3 `IfcRelAssociates` is excluded because it has no
`Relating*` attribute. Names are never shortened aliases. For example, use `IfcRelContainedInSpatialStructure`,
`IfcRelAggregates`, `IfcRelNests`, `IfcRelDefinesByObject`,
`IfcRelAssociatesMaterial`, `IfcRelConnectsPorts`, `IfcRelSequence`, or
`IfcRelPositions` (IFC4X3). `forward` follows the EXPRESS relating-to-related
slots; `inverse` walks them in reverse.

In scripts and apps using `@ifc-lite/sdk` (for example via `openModel` from `@ifc-lite/sdk/headless`), `bim.relationships(ref)` returns `relations` alongside the convenience `voids`, `fills`, `groups`, and `connections` arrays. Each entry identifies one relationship record and its opposite endpoint:

```typescript
const wallRef = bim.query().byType('IfcWall').refs()[0];
if (!wallRef) throw new Error('This example needs an IfcWall');
const { relations = [] } = bim.relationships(wallRef);
for (const edge of relations) {
  console.log(
    edge.relationshipId,   // express id of the IfcRel* record
    edge.relationshipType, // exact name, such as IfcRelVoidsElement
    edge.direction,        // forward or inverse relative to wallRef
    edge.entity,           // { id, type, name? } at the other end
  );
}
```

`relationshipId` distinguishes separate IFC relationship records even when
they connect the same pair of entities. It is `0` only for payloads from an
older server that did not provide relationship record ids.

## SQL Queries

For complex browser analytics, use SQL via DuckDB. SQL support is **browser-only** and optional: install `@duckdb/duckdb-wasm` in your app (it is lazy-loaded on the first `sql()` call, so it adds nothing to your bundle until used; `sql()` throws if the package is not installed). Use the browser SQL examples only where the runtime can resolve `@duckdb/duckdb-wasm` and start the selected worker. Run each `SELECT` separately with `await query.sql(...)`.

!!! note "The `properties` and `quantities` tables need a materialised store"
    `sql()` copies the store's columnar tables into DuckDB. A STEP parse leaves the
    property and quantity tables empty (see [Direct Data Access](#direct-data-access)),
    so on a `.ifc` model the `properties` and `quantities` tables have no rows: joins
    against them return nothing, and a `NOT EXISTS` check against them matches every
    entity. `entities` is copied from the entity table; `relationships` is copied
    from the store's relationship graph, so it is empty when the model has none.
    A STEP parse also leaves the entity table's `description` and `object_type`
    empty (except on `IfcGroup` entities) and its `contained_in_storey` and
    `defined_by_type` columns `NULL`; use the `relationships` table (as in the
    storey example below) for containment. The `type` column holds the entity
    table's type enum name, so a class the enum does not list (for example
    `IfcChiller`) reads `'Unknown'`.

    `sql()` also creates views: `walls` (`IfcWall` and `IfcWallStandardCase`),
    `doors`, `windows`, `slabs`, `columns`, `beams`, `spaces`, plus
    `entity_properties` and `entity_quantities`, which left-join each entity
    to its property or quantity rows.

```typescript
import { IfcQuery } from '@ifc-lite/query';

const query = new IfcQuery(store); // store from parseModel()

// sql() lazily initializes DuckDB-WASM on first call
// This query reads only entities and returns one row per matching wall class
const result = await query.sql(`
  SELECT
    e.type,
    COUNT(*) as count,
    COUNT(*) FILTER (WHERE e.has_geometry) as with_geometry
  FROM entities e
  WHERE e.type IN ('IfcWall', 'IfcWallStandardCase')
  GROUP BY e.type
  ORDER BY count DESC
`);

console.table(result.toJSON()); // SQLResult: { columns, rows, toArray(), toJSON() }
// ┌──────────────────────┬───────┬───────────────┐
// │ type                 │ count │ with_geometry │
// ├──────────────────────┼───────┼───────────────┤
// │ IfcWallStandardCase  │ 42    │ 42            │
// │ IfcWall              │ 18    │ 18            │
// └──────────────────────┴───────┴───────────────┘
```

### SQL Table Schema

```typescript
// Entities table
interface EntitiesTable {
  express_id: number;
  global_id: string;
  name: string | null;
  description: string | null;
  type: string;
  object_type: string | null;
  has_geometry: boolean;
  is_type: boolean;
  contained_in_storey: number | null;
  defined_by_type: number | null;
}

// Properties table
interface PropertiesTable {
  entity_id: number;
  pset_name: string;
  pset_global_id: string;
  prop_name: string;
  prop_type: string;
  value_string: string | null;
  value_real: number | null;
  value_int: number | null;
  value_bool: boolean | null;
}

// Quantities table
interface QuantitiesTable {
  entity_id: number;
  qset_name: string;
  quantity_name: string;
  quantity_type: string;
  value: number;
  formula: string; // '' when the quantity has no formula
}

// Relationships table
interface RelationshipsTable {
  source_id: number;
  target_id: number;
  rel_type: string;
  rel_id: number;
}
```

### Complex SQL Examples

The two queries below read `entities` and `relationships`, so they work on STEP `.ifc` files as well as IFCX models (run each `SELECT` separately with `await query.sql(...)`; a model without direct storey containment returns no rows):

```sql
-- Find walls with their storey names
-- IfcRelContainedInSpatialStructure edges run storey (source_id) -> element (target_id)
SELECT
  e.express_id,
  e.name as wall_name,
  s.name as storey_name
FROM entities e
JOIN relationships r ON e.express_id = r.target_id
JOIN entities s ON r.source_id = s.express_id
WHERE e.type IN ('IfcWall', 'IfcWallStandardCase')
  AND r.rel_type = 'IfcRelContainedInSpatialStructure'
  AND s.type = 'IfcBuildingStorey';

-- Count distinct elements per storey ID and class
SELECT s.express_id AS storey_id, s.name AS storey_name, e.type,
       COUNT(DISTINCT e.express_id) AS element_count
FROM entities e
JOIN relationships r ON e.express_id = r.target_id
JOIN entities s ON r.source_id = s.express_id
WHERE r.rel_type = 'IfcRelContainedInSpatialStructure'
  AND s.type = 'IfcBuildingStorey'
GROUP BY s.express_id, s.name, e.type
ORDER BY storey_id, element_count DESC;
```

For a materialised quantity table, group `NetArea` by type only after checking units (on a STEP `.ifc` parse, DuckDB's `properties` and `quantities` tables are empty, so `JOIN quantities` returns zero rows and `NOT EXISTS (... FROM properties ...)` falsely matches every entity):

```sql
-- Materialised stores only (empty on STEP .ifc parses): check units first
SELECT
  e.type,
  SUM(q.value) as total_area
FROM entities e
JOIN quantities q ON e.express_id = q.entity_id
WHERE q.quantity_name = 'NetArea'
GROUP BY e.type
ORDER BY total_area DESC;
```

On STEP `.ifc` files, use `IfcQuery` with `.includeProperties()` / `.includeQuantities()` instead of SQL for properties and quantities:

```typescript
// Find walls with a missing or null occurrence FireRating
const wallsMissingFireRating = query
  .walls()
  .includeProperties()
  .execute()
  .filter(wall => wall.getProperty('Pset_WallCommon', 'FireRating') == null);

// List the reported NetSideArea values. Check quantity units and project area
// units before adding them. An empty list means no matching quantity was found.
const wallAreas = query.walls().includeQuantities().execute().map(wall => ({
  expressId: wall.expressId,
  areas: wall.quantities
    .filter(set => ['Qto_WallBaseQuantities', 'BaseQuantities'].includes(set.name))
    .flatMap(set => set.quantities.filter(q => q.name === 'NetSideArea')),
}));
```

## Direct Data Access

When fetching candidate sets for `findQuantityInSets`, use `legacyQuantitySetName(setName)` to include the alternate set, if one exists. The lookup checks exact matches first and then checks `BaseQuantities` for standard `Qto_*BaseQuantities` names. This keeps quantity reads compatible with IFC2X3 files.

For performance-critical operations, access columnar data directly:

```typescript
import { extractPropertiesOnDemand } from '@ifc-lite/parser';
import { IfcQuery } from '@ifc-lite/query';

// store is the IfcDataStore from parseModel()
const query = new IfcQuery(store);

// Access the entity table
console.log(`Total entities: ${store.entities.count}`);

// Iterate efficiently over the columnar express-id array
for (let i = 0; i < store.entities.count; i++) {
  const expressId = store.entities.expressId[i];
  const name = store.entities.getName(expressId);
  const type = store.entities.getTypeName(expressId);
}

// Find external IfcWall, IfcWallStandardCase, and IfcWallElementedCase occurrences (works on STEP .ifc files)
const wallIds = query.walls().execute().map(wall => wall.expressId);
const externalWallIds = wallIds.filter(id => {
  const psets = extractPropertiesOnDemand(store, id);
  const common = psets.find(p => p.name === 'Pset_WallCommon');
  return common?.properties.find(p => p.name === 'IsExternal')?.value === true;
});
```

Do not call `store.properties.findByProperty(...)` on a STEP `.ifc` file (or a cache restored from one): a STEP parse leaves `store.properties` empty on purpose (`store.properties.count === 0`), so `findByProperty` always returns `[]`. Use `query.walls().whereProperty(...)` or `extractPropertiesOnDemand(store, id)` instead.

## Query Performance

```mermaid
graph LR
    subgraph Performance["Query Performance"]
        Fluent["Fluent API<br/>fast, type-indexed"]
        Direct["Direct Access<br/>fastest, no wrappers"]
        SQL["SQL Query<br/>heavier: tables are loaded into DuckDB first"]
    end

    Simple["Simple Queries"] --> Fluent
    Bulk["Bulk Operations"] --> Direct
    Complex["Complex Analytics"] --> SQL
```

### Performance Tips

1. **Use type shortcuts** for common entity types
2. **Filter early** to reduce result set size
3. **Use direct access** for performance-critical loops
4. **Use SQL** for complex aggregations
5. **Cache query results** when reusing

```typescript
// Efficient: filter by type first
const externalWalls = query
  .walls()
  .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
  .execute();

// Inefficient: scan all entities, then narrow by type in JS
const alsoExternalWalls = query
  .all()
  .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
  .execute()
  .filter(e => e.type === 'IfcWall' || e.type === 'IfcWallStandardCase' || e.type === 'IfcWallElementedCase');
```

## Captured populations

A capture supports up to 20,000 members across 1,024 source files. Larger or malformed saved populations refuse explicitly; capture a smaller population instead.

For a pinned selected or visible Rules population, persist a `CapturedEntityScope` and resolve it with `resolveCapturedEntityScope(scope, models)` (both from `@ifc-lite/rules`). Models supply their `filterIdentity`, full-content `sourceContentHash`, parsed store, and live mutation view. The resulting per-model candidate map includes explicit empty sets for all other loaded models; pass it as `candidateExpressIdsByModel` to the federated filter evaluator. Scope resolution refuses missing, ambiguous, replaced, or deleted members before a run. Source identity must cover every source byte, not a sampled hash or filename. Authored members additionally store their original `CREATE_ENTITY` mutation ID and refuse recovery that loses that provenance.

## Next Steps

- [Selector Syntax](selector-syntax.md) - the IfcOpenShell one-line filter syntax, and what each construct maps to here
- [Export Guide](exporting.md) - Export query results
- [API Reference](../api/typescript.md) - Complete API docs
