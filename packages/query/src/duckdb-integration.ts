/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * DuckDB-WASM integration for SQL queries
 * Lazy-loaded to avoid adding ~4MB to bundle unless needed
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import {
  type DuckDBConnection,
  registerEntitiesTable,
  registerPropertiesTable,
  registerQuantitiesTable,
  registerRelationshipsTable,
  writeDuckDbLog,
} from './duckdb-tables.js';

export { escapeSQL, resolveDuckDBStringLiteral } from './duckdb-tables.js';

export interface SQLResult {
  columns: string[];
  rows: unknown[][];
  toArray(): unknown[];
  toJSON(): unknown[];
}

/** Minimal typed surface for the dynamically-loaded @duckdb/duckdb-wasm module. */
interface DuckDBModule {
  selectBundle(bundles: unknown): Promise<{ mainWorker: string; mainModule: string; pthreadWorker: string | null }>;
  getJsDelivrBundles(): unknown;
  AsyncDuckDB: new (logger: unknown, worker: Worker) => DuckDBInstance;
  ConsoleLogger: new () => unknown;
}

interface DuckDBInstance {
  instantiate(mainModule: string, pthreadWorker: string | null): Promise<void>;
  connect(): Promise<DuckDBConnection>;
  registerFileBuffer(name: string, buf: Uint8Array): Promise<void>;
  terminate(): Promise<void>;
}

export class DuckDBIntegration {
  private db: DuckDBInstance | null = null;
  private conn: DuckDBConnection | null = null;
  private initPromise: Promise<void> | null = null;
  private initialized = false;

  /**
   * Initialize DuckDB (lazy-loaded)
   */
  async init(store: IfcDataStore): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      let worker: Worker | null = null;
      try {
        // Dynamic import using Function constructor to prevent Vite static analysis.
        // DuckDB is optional — this will fail gracefully if not installed.
        // The Function() trick is required because Vite would otherwise try to
        // bundle @duckdb/duckdb-wasm, which is a large optional dependency.
        const duckdb = await new Function('return import("@duckdb/duckdb-wasm")')() as DuckDBModule;
        const bundle = await duckdb.selectBundle(duckdb.getJsDelivrBundles());

        if (!bundle.mainWorker) {
          throw new Error('DuckDB bundle missing mainWorker');
        }
        worker = new Worker(bundle.mainWorker);
        this.db = new duckdb.AsyncDuckDB(new duckdb.ConsoleLogger(), worker);
        await this.db.instantiate(bundle.mainModule, bundle.pthreadWorker);
        this.conn = await this.db.connect();

        await this.registerTables(store);
        await this.createViews();

        this.initialized = true;
        writeDuckDbLog('[DuckDB] Initialization complete');
      } catch (error) {
        // Clean up the partial init so a transient failure does not poison
        // every future init() call (the cached initPromise would otherwise
        // stay rejected forever) and the spawned Worker thread is not leaked.
        try {
          await this.conn?.close();
        } catch (cleanupError) {
          console.warn('[DuckDB] Could not close connection after failed initialization:', cleanupError);
        }
        try {
          if (this.db) {
            // AsyncDuckDB.terminate() also terminates its worker.
            await this.db.terminate();
          } else {
            // Worker created but never attached to an AsyncDuckDB.
            worker?.terminate();
          }
        } catch (cleanupError) {
          console.warn('[DuckDB] Could not terminate worker after failed initialization:', cleanupError);
        }
        this.conn = null;
        this.db = null;
        this.initialized = false;
        this.initPromise = null;
        throw new Error(`Failed to initialize DuckDB: ${error}`);
      }
    })();

    return this.initPromise;
  }

  /**
   * Execute SQL query
   */
  async query(sql: string): Promise<SQLResult> {
    if (!this.initialized) {
      throw new Error('DuckDB not initialized. Call init() first.');
    }

    if (!this.conn) throw new Error('DuckDB connection not available');
    const result = await this.conn.query(sql);
    const rows = result.toArray();

    return {
      columns: result.schema.fields.map((f) => f.name),
      rows: rows as unknown[][],
      toArray: () => rows,
      toJSON: () => rows.map((row: unknown) => {
        const obj: Record<string, unknown> = {};
        result.schema.fields.forEach((field, i: number) => {
          // Handle DuckDB row format (could be array or object)
          obj[field.name] = Array.isArray(row) ? row[i] : (row as Record<string, unknown>)[field.name];
        });
        return obj;
      }),
    };
  }

  /**
   * Register tables from columnar store using SQL INSERT statements
   * This approach works without Arrow dependencies and is more portable
   */
  private async registerTables(store: IfcDataStore): Promise<void> {
    const conn = this.conn!;
    // @raw-entity-enumeration-ok SQL registration materializes the supplied parsed store once, without a mutation view
    writeDuckDbLog('[DuckDB] Registering tables from store with', store.entities.count, 'entities');

    // Create and populate entities table
    await registerEntitiesTable(conn, store);

    // Create and populate properties table
    await registerPropertiesTable(conn, store);

    // Create and populate quantities table
    await registerQuantitiesTable(conn, store);

    // Create and populate relationships table
    await registerRelationshipsTable(conn, store);

    writeDuckDbLog('[DuckDB] All tables registered successfully');
  }

  /**
   * Create convenience views
   */
  private async createViews(): Promise<void> {
    const conn = this.conn;
    if (!conn) return;
    try {
      await conn.query(`
        CREATE VIEW IF NOT EXISTS walls AS
        SELECT * FROM entities WHERE type IN ('IfcWall', 'IfcWallStandardCase')
      `);

      await conn.query(`
        CREATE VIEW IF NOT EXISTS doors AS
        SELECT * FROM entities WHERE type = 'IfcDoor'
      `);

      await conn.query(`
        CREATE VIEW IF NOT EXISTS windows AS
        SELECT * FROM entities WHERE type = 'IfcWindow'
      `);

      await conn.query(`
        CREATE VIEW IF NOT EXISTS slabs AS
        SELECT * FROM entities WHERE type = 'IfcSlab'
      `);

      await conn.query(`
        CREATE VIEW IF NOT EXISTS columns AS
        SELECT * FROM entities WHERE type = 'IfcColumn'
      `);

      await conn.query(`
        CREATE VIEW IF NOT EXISTS beams AS
        SELECT * FROM entities WHERE type = 'IfcBeam'
      `);

      await conn.query(`
        CREATE VIEW IF NOT EXISTS spaces AS
        SELECT * FROM entities WHERE type = 'IfcSpace'
      `);

      // Create a view joining entities with their properties
      await conn.query(`
        CREATE VIEW IF NOT EXISTS entity_properties AS
        SELECT
          e.express_id, e.name as entity_name, e.type as entity_type,
          p.pset_name, p.prop_name, p.prop_type,
          p.value_string, p.value_real, p.value_int, p.value_bool
        FROM entities e
        LEFT JOIN properties p ON e.express_id = p.entity_id
      `);

      // Create a view joining entities with their quantities
      await conn.query(`
        CREATE VIEW IF NOT EXISTS entity_quantities AS
        SELECT
          e.express_id, e.name as entity_name, e.type as entity_type,
          q.qset_name, q.quantity_name, q.quantity_type, q.value
        FROM entities e
        LEFT JOIN quantities q ON e.express_id = q.entity_id
      `);

      writeDuckDbLog('[DuckDB] Created convenience views');
    } catch (error) {
      // Views may fail if tables aren't registered yet - that's OK
      console.warn('[DuckDB] Could not create views:', error);
    }
  }

  /**
   * Check if DuckDB is available
   */
  static async isAvailable(): Promise<boolean> {
    try {
      // Dynamic import using Function constructor to prevent Vite static analysis
      await new Function('return import("@duckdb/duckdb-wasm")')() as DuckDBModule;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Dispose of DuckDB resources
   */
  async dispose(): Promise<void> {
    if (this.conn) {
      await this.conn.close();
      this.conn = null;
    }
    if (this.db) {
      await this.db.terminate();
      this.db = null;
    }
    this.initialized = false;
    this.initPromise = null;
  }
}
