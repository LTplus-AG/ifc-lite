# @ifc-lite/query

Install this package to filter an `IfcDataStore` you already hold. In scripts and apps use `bim.query()` from [`@ifc-lite/sdk`](https://www.npmjs.com/package/@ifc-lite/sdk). `IfcQuery` is the store-only API. Query system for IFClite. Fluent type-safe filtering of an `IfcDataStore`, plus full SQL via DuckDB-WASM. Filters by IFC type, property values, and relationships across multi-model federations.

## Installation

```bash
npm install @ifc-lite/query
```

## Which package for reading and querying?

| Package | Entry point | Job |
|---|---|---|
| [`@ifc-lite/sdk`](https://www.npmjs.com/package/@ifc-lite/sdk) | `openModel` (`@ifc-lite/sdk/headless`) + `bim.query()` | Open a file in a script, read values, change it, check or export in one session |
| [`@ifc-lite/parser`](https://www.npmjs.com/package/@ifc-lite/parser) | `parseModel` | Open STEP or IFCZIP in your own pipeline. Check `report.completeness` before using the store. |
| [`@ifc-lite/query`](https://www.npmjs.com/package/@ifc-lite/query) | `new IfcQuery(store)` | Run fluent or browser SQL queries when you already have an `IfcDataStore` |
| [`@ifc-lite/ifcx`](https://www.npmjs.com/package/@ifc-lite/ifcx) | `parseIfcx` for one file, `parseFederatedIfcx` for several | Read one IFCX file or compose an ordered layer stack. |

## Fluent queries

Start with the checked `store` from the parser example and reuse one `IfcQuery` for that store.

```typescript
import { IfcQuery } from '@ifc-lite/query';

const query = new IfcQuery(store); // checked store from parseModel()

// All external load-bearing walls
const walls = query
  .ofType('IfcWall', 'IfcWallStandardCase')
  .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
  .whereProperty('Pset_WallCommon', 'LoadBearing', '=', true)
  .execute();

console.log(`${walls.length} external load-bearing walls`);

for (const wall of walls) {
  console.log(wall.name, wall.globalId);
  console.log(wall.properties); // lazily-loaded psets
}
```

Convenience methods for the common building elements. `walls()` means `IfcWall` and `IfcWallStandardCase`. `ofType('IfcWall')` alone leaves the second one out:

```typescript
query.walls().execute();
query.doors().execute();
query.windows().execute();
query.slabs().execute();
query.columns().execute();
query.beams().execute();
query.spaces().execute();
```

## Comparison operators

```typescript
query
  .walls()
  .whereProperty('Qto_WallBaseQuantities', 'NetVolume', '>', 5.0)
  .whereProperty('Pset_WallCommon', 'FireRating', 'startsWith', 'REI')
  .execute();
```

Supported: `=`, `!=`, `>`, `<`, `>=`, `<=`, `contains`, `startsWith`. The first
argument names either a property set (`Pset_*`) or a quantity set (`Qto_*`).

Comparisons are same-type only — `'60'` does not match `60` — and a `null` on
either side never matches, including with `!=`. A filter matches when *any*
property of that name, in *any* set of that name, satisfies it.

On a STEP (`.ifc`) model the property sets are resolved lazily from the source
buffer rather than from a pre-built index, so `whereProperty` does work per
*candidate* entity. Narrow with `ofType(...)` / `onStorey(...)` before filtering:
`query.all().whereProperty(...)` resolves every entity in the model and on a
large one costs many times the type-scoped form. A cache-restored `.ifc` model
behaves the same way: the cache stores the property table as it was built, and a
STEP parse leaves it empty. What decides the path is the store rather than the
file format — a query answers from the property index whenever the store carries
table rows. Both paths return the same entities.

## Graph traversal

```typescript
const wall = query.entity(12345);

// Walk the spatial structure
console.log(wall.storey()?.name);    // 'Ground Floor'
console.log(wall.building()?.name);  // 'Office Tower'

// Containment + composition
const openings = wall.voids();      // openings cut into the wall (IfcRelVoidsElement)
const contents = wall.storey()?.contains() ?? []; // elements in the wall's storey (IfcRelContainedInSpatialStructure)
const aggregates = wall.decomposes();
```

## Spatial queries

`query.onStorey(storeyId)` returns an `EntityQuery` over the elements contained
in that storey (it throws when the store has no spatial hierarchy).
`query.inBounds(aabb)` and `query.raycast(origin, direction)` use the store's
`spatialIndex` and throw `Spatial index not available` until geometry has been
processed. `query.hierarchy`, `query.project` and `query.storeys` expose the
spatial structure.

`IfcQuery` reads the parsed store as a snapshot: it does not see live mutation
edits. Use the SDK query for edited models.

## Selector syntax

`parseSelector(text)` parses the IfcOpenShell selector syntax into an AST
(`{ ok: true, query }` or `{ ok: false, error }`).
`selectorToQueryDescriptor(text)` turns one selector group into
`{ types, filters }`. It throws `SelectorUnsupportedError`, naming each
construct, when part of the selector has no lossless translation (a `+`
union, `!` negation, `parent=…`, a regex set name), instead of running a
partial or empty filter.

```typescript
import { selectorToQueryDescriptor } from '@ifc-lite/query';

const { types, filters } = selectorToQueryDescriptor(
  'IfcWall, IfcSlab, Pset_WallCommon.FireRating=2HR, Qto_WallBaseQuantities.NetVolume>1',
);
// types   → ['IfcWall', 'IfcSlab']
// filters → [{ psetName: 'Pset_WallCommon', propName: 'FireRating', operator: '=', value: '2HR' }, …]
```

## SQL via DuckDB-WASM

Browser SQL needs `@duckdb/duckdb-wasm` resolvable at runtime. `query.sql()` starts the DuckDB worker from jsDelivr, and no option changes that address. Browsers normally refuse to start a worker from another site. `IfcQuery` has no public disposal method. For explicit cleanup use `DuckDBIntegration` and await its `dispose()` in `finally`.

DuckDB is loaded lazily on the first `sql()` call and is not bundled; its WASM bundle is fetched from jsDelivr (`getJsDelivrBundles`) at that point. To use the SQL API, install it alongside:

```bash
npm install @duckdb/duckdb-wasm
```

The fluent query API works without it.

In a browser, put the SQL below in a string named `sql`, then run `const result = await query.sql(sql);` and `console.table(result.rows);`.

```sql
SELECT type, COUNT(*) AS count
FROM entities
GROUP BY type
ORDER BY count DESC
LIMIT 10
```

Tables exposed: `entities`, `properties`, `quantities`, `relationships`, plus the views `walls`, `doors`, `windows`, `slabs`, `columns`, `beams`, `spaces`, `entity_properties` and `entity_quantities`. Useful when you'd rather write SQL than chain method calls.

The `properties` and `quantities` tables are copied from the store's property and quantity tables. A STEP store from `parseModel()` or `parseColumnar()` leaves those empty and extracts property sets on demand, so on such a store the two tables are empty. For a materialized quantity table, start with `FROM entities e JOIN quantities q ON q.entity_id = e.express_id`, filter on `q.quantity_name = 'NetVolume'` and group by `e.type` to compute `AVG(q.value)`. A STEP store has no such rows; a left join from `entities` (as `entity_properties` and `entity_quantities` use) still returns the entities, with `NULL` for the missing values. Use the fluent `whereProperty` filter, the `properties` and `quantities` of a query result, or `properties()` and `quantities()` of `query.entity(id)` to read the on-demand values. IFCX stores fill both tables.

## Migrating from 2.x

Query 3.0 replaces two public `any` types with real ones (#14301). Runtime
behaviour is unchanged. Only TypeScript consumers are affected, and only where
the compiler can now see a mistake.

### `EntityQuery.whereProperty` takes a `PropertyValue`

The comparison value is now `PropertyValue` from `@ifc-lite/data`:
`string | number | boolean | null | PropertyValue[]`. Literals and typed
values compile unchanged, and so does a value typed `any`. A value typed
`unknown`, `undefined` or an object fails with
`TS2345: Argument of type 'unknown' is not assignable to parameter of type 'PropertyValue'`.

Narrow the value before passing it:

```typescript
import type { PropertyValue } from '@ifc-lite/data';

declare const input: unknown; // for example a value read from JSON or a form

function isPropertyValue(v: unknown): v is PropertyValue {
  if (v === null) return true;
  if (Array.isArray(v)) return v.every(isPropertyValue);
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
}

if (isPropertyValue(input)) {
  const walls = query
    .walls()
    .whereProperty('Pset_WallCommon', 'FireRating', '=', input)
    .execute();
}
```

The type also admits `null` and arrays, but a filter with either as its
value never matches anything, not even with `!=`.

If your package does not depend on `@ifc-lite/data`, name the type through
the method instead: `Parameters<EntityQuery['whereProperty']>[3]`.

A 2.x call that passed `undefined` matched nothing. Drop the filter instead
of passing `undefined`.

### `QueryInterface.getProperties` returns `Map<string, PropertySet>`

The map values are now `PropertySet` from `@ifc-lite/parser`, not `any`.
Under `strictNullChecks` (part of `strict`), `Map.get` returns
`PropertySet | undefined`. Unchecked lookups compiled in 2.x and fail in 3.0.
The error code depends on how the lookup is written:

- Stored in a variable first, `const pset = iface.getProperties(id).get('Pset_WallCommon'); pset.name`
  fails with `TS18048: 'pset' is possibly 'undefined'`.
- Chained, `iface.getProperties(id).get('Pset_WallCommon').name` fails with
  `TS2532: Object is possibly 'undefined'`.

Check the lookup:

```typescript
import type { QueryInterface } from '@ifc-lite/query';

declare const iface: QueryInterface;
declare const id: number;

const pset = iface.getProperties(id).get('Pset_WallCommon');
if (pset) {
  const fireRating = pset.properties.get('FireRating')?.value;
}
```

Reading a member that `PropertySet` does not have now fails with `TS2339`.
Consumers without `strictNullChecks` only see that error.

## API

See the [Querying Guide](https://ifclite.dev/docs/guide/querying/) and [API Reference](https://ifclite.dev/docs/api/typescript/#ifc-litequery).

## License

[MPL-2.0](https://github.com/LTplus-AG/ifc-lite/blob/main/LICENSE)
