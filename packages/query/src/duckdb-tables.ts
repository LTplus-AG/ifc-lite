/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * DuckDB SQL table registration and string-literal helpers.
 *
 * Extracted from `duckdb-integration.ts`; package-internal helpers except
 * `escapeSQL` and `resolveDuckDBStringLiteral`, which are re-exported there for
 * unit tests.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { IfcTypeEnumToString, PropertyValueType, QuantityType, flattenRelationshipEdges, relationshipTypeName } from '@ifc-lite/data';

export interface DuckDBConnection {
  query(sql: string): Promise<{ toArray(): unknown[]; numCols: number; schema: { fields: { name: string }[] } }>;
  close(): Promise<void>;
}

type NodeProcessLike = {
  versions?: { node?: unknown };
  release?: { name?: unknown };
  env?: Record<string, string | undefined>;
  stderr?: { write?: unknown };
  stdout?: { write?: unknown };
};

function nodeProcess(): NodeProcessLike | undefined {
  if (typeof window !== 'undefined') return undefined;
  const g = globalThis as {
    importScripts?: unknown;
    WorkerGlobalScope?: unknown;
    process?: NodeProcessLike;
  };
  if (typeof g.importScripts === 'function' || typeof g.WorkerGlobalScope === 'function') return undefined;
  const proc = g.process;
  if (
    typeof proc?.versions?.node === 'string' &&
    proc.release?.name === 'node' &&
    typeof proc.stderr?.write === 'function' &&
    typeof proc.stdout?.write === 'function'
  ) {
    return proc;
  }
  return undefined;
}

/** Package-internal diagnostic log: quiet in Node unless IFC_DEBUG=true (then stderr), console.log in browsers. */
export function writeDuckDbLog(...args: unknown[]): void {
  const proc = nodeProcess();
  if (!proc) console.log(...args);
  else if (proc.env?.IFC_DEBUG === 'true') console.error(...args);
}

/**
 * Create and populate entities table
 */
export async function registerEntitiesTable(conn: DuckDBConnection, store: IfcDataStore): Promise<void> {
  // Create table
  await conn.query(`
    CREATE TABLE entities (
      express_id INTEGER PRIMARY KEY,
      global_id VARCHAR,
      name VARCHAR,
      description VARCHAR,
      type VARCHAR,
      object_type VARCHAR,
      has_geometry BOOLEAN,
      is_type BOOLEAN,
      contained_in_storey INTEGER,
      defined_by_type INTEGER
    )
  `);

  const { entities, strings } = store;
  const batchSize = 1000;

  // Insert in batches for performance
  // @raw-entity-enumeration-ok the SQL entities table copies the parsed EntityTable rows, not the live overlay
  for (let i = 0; i < entities.count; i += batchSize) {
    // @raw-entity-enumeration-ok cap each parsed-table batch at its source row count
    const end = Math.min(i + batchSize, entities.count);
    const values: string[] = [];

    for (let j = i; j < end; j++) {
      const expressId = entities.expressId[j];
      const globalId = escapeSQL(strings.get(entities.globalId[j]));
      const name = escapeSQL(strings.get(entities.name[j]));
      const description = escapeSQL(strings.get(entities.description[j]));
      const type = escapeSQL(IfcTypeEnumToString(entities.typeEnum[j]));
      const objectType = escapeSQL(strings.get(entities.objectType[j]));
      const hasGeometry = (entities.flags[j] & 1) !== 0;
      const isType = (entities.flags[j] & 2) !== 0;
      // -1 is the EntityTable 'no value' sentinel; valid express ids are >= 1.
      // Emit SQL NULL for the sentinel so `IS NULL` matches orphans and FK
      // joins to entities.express_id don't carry a bogus -1.
      const containedInStorey = entities.containedInStorey[j] > 0 ? entities.containedInStorey[j] : 'NULL';
      const definedByType = entities.definedByType[j] > 0 ? entities.definedByType[j] : 'NULL';

      values.push(`(${expressId}, '${globalId}', '${name}', '${description}', '${type}', '${objectType}', ${hasGeometry}, ${isType}, ${containedInStorey}, ${definedByType})`);
    }

    if (values.length > 0) {
      await conn.query(`INSERT INTO entities VALUES ${values.join(', ')}`);
    }
  }

  // @raw-entity-enumeration-ok report the number of parsed rows just registered in DuckDB
  writeDuckDbLog(`[DuckDB] Registered entities table with ${entities.count} rows`);
}

/**
 * Create and populate properties table
 */
export async function registerPropertiesTable(conn: DuckDBConnection, store: IfcDataStore): Promise<void> {
  await conn.query(`
    CREATE TABLE properties (
      entity_id INTEGER,
      pset_name VARCHAR,
      pset_global_id VARCHAR,
      prop_name VARCHAR,
      prop_type VARCHAR,
      value_string VARCHAR,
      value_real DOUBLE,
      value_int INTEGER,
      value_bool BOOLEAN
    )
  `);

  const { properties, strings } = store;
  const batchSize = 1000;

  const propTypeNames: Record<number, string> = {
    [PropertyValueType.String]: 'String',
    [PropertyValueType.Real]: 'Real',
    [PropertyValueType.Integer]: 'Integer',
    [PropertyValueType.Boolean]: 'Boolean',
    [PropertyValueType.Logical]: 'Logical',
    [PropertyValueType.Label]: 'Label',
    [PropertyValueType.Identifier]: 'Identifier',
    [PropertyValueType.Text]: 'Text',
    [PropertyValueType.Enum]: 'Enum',
    [PropertyValueType.Reference]: 'Reference',
    [PropertyValueType.List]: 'List',
  };

  for (let i = 0; i < properties.count; i += batchSize) {
    const end = Math.min(i + batchSize, properties.count);
    const values: string[] = [];

    for (let j = i; j < end; j++) {
      const entityId = properties.entityId[j];
      const psetName = escapeSQL(strings.get(properties.psetName[j]));
      const psetGlobalId = escapeSQL(strings.get(properties.psetGlobalId[j]));
      const propName = escapeSQL(strings.get(properties.propName[j]));
      const propType = propTypeNames[properties.propType[j]] || 'Unknown';

      const valueStringLiteral = resolveDuckDBStringLiteral(properties.valueString[j], strings);
      const valueReal = isNaN(properties.valueReal[j]) ? 'NULL' : properties.valueReal[j];
      const valueInt = properties.valueInt[j];
      const valueBoolRaw = properties.valueBool[j];
      const valueBool = valueBoolRaw === 255 ? 'NULL' : valueBoolRaw === 1 ? 'true' : 'false';

      values.push(`(${entityId}, '${psetName}', '${psetGlobalId}', '${propName}', '${propType}', ${valueStringLiteral}, ${valueReal}, ${valueInt}, ${valueBool})`);
    }

    if (values.length > 0) {
      await conn.query(`INSERT INTO properties VALUES ${values.join(', ')}`);
    }
  }

  writeDuckDbLog(`[DuckDB] Registered properties table with ${properties.count} rows`);
}

/**
 * Create and populate quantities table
 */
export async function registerQuantitiesTable(conn: DuckDBConnection, store: IfcDataStore): Promise<void> {
  await conn.query(`
    CREATE TABLE quantities (
      entity_id INTEGER,
      qset_name VARCHAR,
      quantity_name VARCHAR,
      quantity_type VARCHAR,
      value DOUBLE,
      formula VARCHAR
    )
  `);

  const { quantities, strings } = store;
  const batchSize = 1000;

  const quantTypeNames: Record<number, string> = {
    [QuantityType.Length]: 'Length',
    [QuantityType.Area]: 'Area',
    [QuantityType.Volume]: 'Volume',
    [QuantityType.Count]: 'Count',
    [QuantityType.Weight]: 'Weight',
    [QuantityType.Time]: 'Time',
  };

  for (let i = 0; i < quantities.count; i += batchSize) {
    const end = Math.min(i + batchSize, quantities.count);
    const values: string[] = [];

    for (let j = i; j < end; j++) {
      const entityId = quantities.entityId[j];
      const qsetName = escapeSQL(strings.get(quantities.qsetName[j]));
      const quantityName = escapeSQL(strings.get(quantities.quantityName[j]));
      const quantityType = quantTypeNames[quantities.quantityType[j]] || 'Unknown';
      const value = quantities.value[j];
      const formulaIdx = quantities.formula[j];
      const formula = formulaIdx > 0 ? escapeSQL(strings.get(formulaIdx)) : '';

      values.push(`(${entityId}, '${qsetName}', '${quantityName}', '${quantityType}', ${value}, '${formula}')`);
    }

    if (values.length > 0) {
      await conn.query(`INSERT INTO quantities VALUES ${values.join(', ')}`);
    }
  }

  writeDuckDbLog(`[DuckDB] Registered quantities table with ${quantities.count} rows`);
}

/**
 * Create and populate relationships table
 */
export async function registerRelationshipsTable(conn: DuckDBConnection, store: IfcDataStore): Promise<void> {
  await conn.query(`
    CREATE TABLE relationships (
      source_id INTEGER,
      target_id INTEGER,
      rel_type VARCHAR,
      rel_id INTEGER
    )
  `);

  const batchSize = 1000;

  // One row per `IfcRel*` STEP record, not one row per deduped edge; see `flattenRelationshipEdges`'s doc comment.
  const rows = flattenRelationshipEdges(store.relationships.forward).map((row) => ({
    sourceId: row.sourceId,
    targetId: row.targetId,
    relType: relationshipTypeName(row.type),
    relId: row.relationshipId,
  }));

  // Insert in batches
  for (let i = 0; i < rows.length; i += batchSize) {
    const end = Math.min(i + batchSize, rows.length);
    const values: string[] = [];

    for (let j = i; j < end; j++) {
      const row = rows[j];
      values.push(`(${row.sourceId}, ${row.targetId}, '${row.relType}', ${row.relId})`);
    }

    if (values.length > 0) {
      await conn.query(`INSERT INTO relationships VALUES ${values.join(', ')}`);
    }
  }

  writeDuckDbLog(`[DuckDB] Registered relationships table with ${rows.length} rows`);
}

/**
 * Escape a string for SQL (prevent SQL injection).
 *
 * Exported for direct unit testing: the surrounding INSERT-building logic
 * requires a live DuckDB-WASM connection, so exercising this string-escaping
 * logic through that path is impractical in a unit test.
 */
export function escapeSQL(value: string | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }
  // Replace single quotes with two single quotes (SQL escape)
  return value.replace(/'/g, "''");
}

/**
 * Resolve a `PropertyTable.valueString` cell to a SQL literal fragment
 * ready to splice into an INSERT (either `'escaped text'` or the bare
 * keyword `NULL`).
 *
 * `idx` is read from a `Uint32Array`, so the NULL sentinel written by
 * `StringTable.intern(null)` (-1) wraps to 4294967295 rather than going
 * negative — an `idx >= 0` guard is therefore always true and never
 * catches it; only an in-range check (`idx < strings.count`) does. Without
 * it, a NULL string-typed property value round-tripped through this table
 * as `''`, indistinguishable from a genuine empty-string property.
 *
 * Mirrors the entities table's `containedInStorey`/`definedByType` NULL
 * handling a few lines above (same file) and `getPropertyValue`'s String
 * branch in `@ifc-lite/data`'s `property-table.ts` / its cache-restored
 * twin in `@ifc-lite/cache`'s `properties.ts` — same column family, same
 * sentinel, now the same guard in all four places.
 */
export function resolveDuckDBStringLiteral(
  idx: number,
  strings: { get(i: number): string; readonly count: number },
): string {
  return idx < strings.count ? `'${escapeSQL(strings.get(idx))}'` : 'NULL';
}
