// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `decodeDataModel` bounds-checking contract.
 *
 * Every length-prefixed section in the wire format (the five top-level
 * required sections, the five nested spatial-hierarchy sub-sections, and the
 * three optional appended tables) is `[u32 len][len bytes]`. Only the
 * optional-section reader used to validate that prefix; a truncated
 * *required* section instead surfaced a raw `RangeError` from
 * `DataView.getUint32` / the `Uint8Array` constructor, deep inside
 * `decodeDataModel` / `parseLookupTable`, instead of this module's own
 * `Malformed data model: ...` error. These tests pin the fix: every
 * length-prefixed read now throws the same clear, message-bearing error on
 * truncation, and a well-formed buffer — including one with legitimately
 * empty (zero-row) required tables — still decodes real content end-to-end.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { decodeDataModel } from './data-model-decoder.js';

// Record every file the decoder opens through `ParquetFile`, in order, with
// the row groups of each read.
const parquetSpy = vi.hoisted(() => ({
  files: [] as { byteLength: number; reads: (number[] | undefined)[] }[],
}));
vi.mock('parquet-wasm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('parquet-wasm')>();
  return {
    ...actual,
    ParquetFile: {
      fromFile: async (blob: Blob) => {
        const file = await actual.ParquetFile.fromFile(blob);
        const opened = { byteLength: blob.size, reads: [] as (number[] | undefined)[] };
        parquetSpy.files.push(opened);
        return {
          metadata: () => file.metadata(),
          free: () => file.free(),
          read: (options?: { rowGroups?: number[] }) => {
            opened.reads.push(options?.rowGroups);
            return file.read(options);
          },
        };
      },
    },
  };
});

// apache-arrow's browser export map hides the `.d.ts` from TS5's strict
// resolver, same as data-model-decoder.ts itself.
let arrow: any;
let parquet: any;

beforeAll(async () => {
  // Same import `ensureParquetInit()` makes: the bare package entry, whose
  // export map picks the self-initializing Node build under `vitest run`.
  // (This used to deep-import `parquet-wasm/esm/arrow2.js` and hand-run
  // `initSync` on the .wasm bytes, because that build initializes by
  // FETCHING its asset, which has no server here. The deep path was dropped
  // in parquet-wasm 0.6, see #3845 and `parquet-decoder.entry.test.ts`.)
  parquet = await import('parquet-wasm');

  arrow = await import('apache-arrow');
});

/**
 * Re-stamp every field of a table as nullable.
 *
 * `new arrow.Table({ col: vector })` always marks its fields NON-nullable,
 * even for a vector that carries nulls. parquet-wasm 0.7's writer rejects
 * that mismatch outright (`Column 'name' is declared as non-nullable but
 * contains null values`), where 0.5 accepted it and silently wrote the nulls
 * away. Only tables with genuinely nullable columns need this.
 */
function nullableTable(columns: Record<string, unknown>) {
  const table = new arrow.Table(columns);
  const schema = new arrow.Schema(
    table.schema.fields.map((f: any) => arrow.Field.new(f.name, f.type, true))
  );
  return new arrow.Table(
    schema,
    table.batches.map((b: any) => new arrow.RecordBatch(schema, b.data))
  );
}

/** Serialize an Arrow-JS Table to Parquet bytes via parquet-wasm, mirroring
 *  the server's writer path (packages/export/src/parquet-exporter.ts). */
function toParquetBytes(table: unknown, maxRowGroupSize?: number): Uint8Array {
  const ipc = arrow.tableToIPC(table, 'stream');
  const wasmTable = parquet.Table.fromIPCStream(ipc);
  const props = maxRowGroupSize
    ? new parquet.WriterPropertiesBuilder().setMaxRowGroupSize(maxRowGroupSize).build()
    : undefined;
  return new Uint8Array(parquet.writeParquet(wasmTable, props));
}

function u32le(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}

function concat(chunks: Uint8Array[]): ArrayBuffer {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out.buffer;
}

/** Wrap Parquet bytes with their u32-LE length prefix, as the wire format
 *  requires for every section. */
function section(bytes: Uint8Array): Uint8Array[] {
  return [u32le(bytes.length), bytes];
}

function entitiesTable(
  rows: { id: number; type: string; globalId: string; name: string; hasGeometry?: boolean }[],
) {
  return new arrow.Table({
    entity_id: arrow.vectorFromArray(rows.map((r) => r.id), new arrow.Uint32()),
    type_name: arrow.vectorFromArray(rows.map((r) => r.type), new arrow.Utf8()),
    global_id: arrow.vectorFromArray(rows.map((r) => r.globalId), new arrow.Utf8()),
    name: arrow.vectorFromArray(rows.map((r) => r.name), new arrow.Utf8()),
    has_geometry: arrow.vectorFromArray(
      rows.map((r) => r.hasGeometry ?? true),
      new arrow.Bool()
    ),
  });
}

function emptyPropertiesTable() {
  return new arrow.Table({
    pset_id: arrow.vectorFromArray([], new arrow.Uint32()),
    pset_name: arrow.vectorFromArray([], new arrow.Utf8()),
    property_name: arrow.vectorFromArray([], new arrow.Utf8()),
    property_value: arrow.vectorFromArray([], new arrow.Utf8()),
    property_type: arrow.vectorFromArray([], new arrow.Utf8()),
  });
}

function emptyQuantitiesTable() {
  return new arrow.Table({
    qset_id: arrow.vectorFromArray([], new arrow.Uint32()),
    qset_name: arrow.vectorFromArray([], new arrow.Utf8()),
    method_of_measurement: arrow.vectorFromArray([], new arrow.Utf8()),
    quantity_name: arrow.vectorFromArray([], new arrow.Utf8()),
    quantity_value: arrow.vectorFromArray([], new arrow.Float64()),
    quantity_type: arrow.vectorFromArray([], new arrow.Utf8()),
  });
}

/** `relId` is the data-model v6 column (issue #3860). Omitting it reproduces an
 *  older server's payload, which the decoder must still accept. */
function relationshipsTable(
  rows: { relType: string; relatingId: number; relatedId: number; relId?: number }[],
  opts: { withRelId?: boolean } = {}
) {
  const columns = {
    rel_type: arrow.vectorFromArray(rows.map((r) => r.relType), new arrow.Utf8()),
    relating_id: arrow.vectorFromArray(rows.map((r) => r.relatingId), new arrow.Uint32()),
    related_id: arrow.vectorFromArray(rows.map((r) => r.relatedId), new arrow.Uint32()),
  };
  if (!opts.withRelId) return new arrow.Table(columns);
  return new arrow.Table({
    ...columns,
    rel_id: arrow.vectorFromArray(rows.map((r) => r.relId ?? 0), new arrow.Uint32()),
  });
}

function spatialNodesTable(
  rows: { id: number; parentId: number; level: number; path: string; type: string; elevation?: number }[]
) {
  const listType = new arrow.List(arrow.Field.new('item', new arrow.Uint32(), true));
  return nullableTable({
    entity_id: arrow.vectorFromArray(rows.map((r) => r.id), new arrow.Uint32()),
    parent_id: arrow.vectorFromArray(rows.map((r) => r.parentId), new arrow.Uint32()),
    level: arrow.vectorFromArray(rows.map((r) => r.level), new arrow.Uint16()),
    path: arrow.vectorFromArray(rows.map((r) => r.path), new arrow.Utf8()),
    type_name: arrow.vectorFromArray(rows.map((r) => r.type), new arrow.Utf8()),
    name: arrow.vectorFromArray(
      rows.map(() => null),
      new arrow.Utf8()
    ),
    elevation: arrow.vectorFromArray(
      rows.map((r) => r.elevation ?? null),
      new arrow.Float64()
    ),
    children_ids: arrow.vectorFromArray(
      rows.map(() => []),
      listType
    ),
    element_ids: arrow.vectorFromArray(
      rows.map(() => []),
      listType
    ),
  });
}

function emptyLookupTable() {
  return new arrow.Table({
    element_id: arrow.vectorFromArray([], new arrow.Uint32()),
    spatial_id: arrow.vectorFromArray([], new arrow.Uint32()),
  });
}

function emptyClassificationsTable() {
  return new arrow.Table({
    element_id: arrow.vectorFromArray([], new arrow.Uint32()),
    system_name: arrow.vectorFromArray([], new arrow.Utf8()),
    identification: arrow.vectorFromArray([], new arrow.Utf8()),
    name: arrow.vectorFromArray([], new arrow.Utf8()),
    location: arrow.vectorFromArray([], new arrow.Utf8()),
  });
}

function emptyDocumentsTable() {
  return new arrow.Table({
    element_id: arrow.vectorFromArray([], new arrow.Uint32()),
    identification: arrow.vectorFromArray([], new arrow.Utf8()),
    name: arrow.vectorFromArray([], new arrow.Utf8()),
    location: arrow.vectorFromArray([], new arrow.Utf8()),
    description: arrow.vectorFromArray([], new arrow.Utf8()),
  });
}

/**
 * `__fixtures__/nodes-nullable-elevation.parquet` and
 * `__fixtures__/materials-nullable-thickness.parquet` are authored by
 * DuckDB (an independent Parquet writer, not this repo's own code), NOT via
 * this file's `toParquetBytes` helper: when these fixtures were written the
 * package resolved `parquet-wasm@0.5.0`, whose `writeParquet` silently drops
 * null-ness for a nullable Float64 column written through the `apache-arrow`
 * Table -> IPC -> `Table.fromIPCStream` bridge (confirmed against DuckDB
 * reading its own output back: the byte a "null" row lands on decodes as a
 * real `0`, not a null). 0.7.2 (what the package resolves now, see #3845)
 * does round-trip those nulls, but the fixtures stay DuckDB-authored: an
 * independent writer is the stronger oracle for a read-side bug, and it is
 * the writer real payloads come from.
 *
 * Regenerate with DuckDB (`npm i --prefix /tmp/pq duckdb`, not a repo dep):
 *   COPY (SELECT CAST(row_id AS UINTEGER) entity_id, CAST(0 AS UINTEGER)
 *     parent_id, CAST(0 AS USMALLINT) level, path, type_name, name,
 *     elevation, CAST([] AS UINTEGER[]) children_ids,
 *     CAST([] AS UINTEGER[]) element_ids FROM (VALUES
 *     (1, '/1', 'IfcBuildingStorey', 'Level 0', CAST(3.0 AS DOUBLE)),
 *     (2, '/1/2', 'IfcBuildingStorey', 'Level 1 (no elevation)',
 *       CAST(NULL AS DOUBLE))
 *   ) AS t(row_id, path, type_name, name, elevation))
 *   TO 'nodes-nullable-elevation.parquet' (FORMAT PARQUET);
 *
 *   COPY (SELECT CAST(element_id AS UINTEGER) element_id,
 *     CAST(NULL AS VARCHAR) set_name, CAST(0 AS UINTEGER) layer_index,
 *     material_name, thickness, CAST(NULL AS BOOLEAN) is_ventilated,
 *     CAST(NULL AS VARCHAR) category FROM (VALUES
 *     (1, 'Concrete Layer', CAST(0.2 AS DOUBLE)),
 *     (1, 'Paint Finish', CAST(NULL AS DOUBLE))
 *   ) AS t(element_id, material_name, thickness))
 *   TO 'materials-nullable-thickness.parquet' (FORMAT PARQUET);
 */
function readFixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url)));
}

/**
 * Build a complete, well-formed `decodeDataModel` wire buffer.
 *
 * `emptyQuantities` / `emptyRelationships` let a caller exercise the
 * legitimate zero-ROW case for a required table (an IFC model can genuinely
 * have no quantities or no relationships) while keeping the section's BYTE
 * length non-zero, as every real Parquet-encoded table is.
 */
function buildDataModelBuffer(
  opts: {
    emptyQuantities?: boolean;
    emptyRelationships?: boolean;
    /** Raw Parquet bytes for the spatial nodes table, replacing the default
     *  single-project one — used to splice in a DuckDB-authored fixture. */
    nodesBytes?: Uint8Array;
    /** Raw Parquet bytes for the optional materials section; appending it
     *  also appends empty classifications/documents (positional triplet). */
    materialsBytes?: Uint8Array;
    /** Emit the relationships table's `rel_id` column (data-model v6). */
    withRelId?: boolean;
    /** Replace the empty properties table. */
    propertiesTable?: ReturnType<typeof emptyPropertiesTable>;
    /** Raw Parquet bytes for the entities table, replacing the one-wall default. */
    entitiesBytes?: Uint8Array;
  } = {}
): ArrayBuffer {
  const entities =
    opts.entitiesBytes ??
    toParquetBytes(entitiesTable([{ id: 1, type: 'IfcWall', globalId: 'GUID-1', name: 'Wall 1' }]));
  const properties = toParquetBytes(opts.propertiesTable ?? emptyPropertiesTable());
  const quantities = toParquetBytes(emptyQuantitiesTable());
  const relationships = toParquetBytes(
    opts.emptyRelationships
      ? relationshipsTable([], { withRelId: opts.withRelId })
      : relationshipsTable([{ relType: 'IfcRelAggregates', relatingId: 1, relatedId: 2, relId: 7 }], {
          withRelId: opts.withRelId,
        })
  );

  const nodes =
    opts.nodesBytes ??
    toParquetBytes(spatialNodesTable([{ id: 1, parentId: 0, level: 0, path: '/1', type: 'IfcProject' }]));
  const lookup = toParquetBytes(emptyLookupTable());

  const spatialChunks: Uint8Array[] = [
    ...section(nodes),
    ...section(lookup), // element_to_storey
    ...section(lookup), // element_to_building
    ...section(lookup), // element_to_site
    ...section(lookup), // element_to_space
    u32le(42), // project_id
  ];
  const spatialTotal = spatialChunks.reduce((n, c) => n + c.length, 0);
  const spatialBytes = new Uint8Array(spatialTotal);
  {
    let o = 0;
    for (const c of spatialChunks) {
      spatialBytes.set(c, o);
      o += c.length;
    }
  }

  const required = [
    ...section(entities),
    ...section(properties),
    ...section(opts.emptyQuantities ? quantities : toParquetBytes(emptyQuantitiesTable())),
    ...section(relationships),
    ...section(spatialBytes),
  ];
  if (!opts.materialsBytes) {
    // No optional classification/material/document sections appended —
    // exercises the "older payload" path (readOptionalSection returns null).
    return concat(required);
  }
  // The three optional sections are positional (classifications, materials,
  // documents), so appending materials requires the other two too.
  return concat([
    ...required,
    ...section(toParquetBytes(emptyClassificationsTable())),
    ...section(opts.materialsBytes),
    ...section(toParquetBytes(emptyDocumentsTable())),
  ]);
}

describe('decodeDataModel — required-section truncation (RED: native RangeError -> GREEN: clear Malformed error)', () => {
  it('throws the clear message, not a native error, when a top-level required section is truncated', async () => {
    const full = buildDataModelBuffer();
    // Truncate mid-way through the entities Parquet payload: the u32 prefix
    // at offset 0 claims more bytes than actually follow.
    const truncated = full.slice(0, 4 + 10);

    await expect(decodeDataModel(truncated)).rejects.toThrow(/^Malformed data model: truncated entities section/);
  });

  it('throws on a truncated OPTIONAL section length prefix instead of reporting the section absent', async () => {
    // The older-payload path ends the buffer exactly after the last required
    // section, and that must keep decoding. One to three trailing bytes is a
    // different thing: a length prefix cut short. Before the `offset ===
    // totalLength` condition, `offset + 4 > totalLength` alone answered
    // "absent" for both, so a corrupt tail silently dropped classifications,
    // materials and documents and decoded as a successful older payload.
    const full = buildDataModelBuffer();
    const withStrayTail = new Uint8Array(full.byteLength + 2);
    withStrayTail.set(new Uint8Array(full), 0);
    withStrayTail[full.byteLength] = 0x07; // 2 of the 4 prefix bytes
    withStrayTail[full.byteLength + 1] = 0x00;

    await expect(decodeDataModel(withStrayTail.buffer)).rejects.toThrow(
      /^Malformed data model: truncated classifications section length prefix \(remaining=2\)/
    );

    // The genuine older payload — ending exactly at the boundary — still decodes.
    const model = await decodeDataModel(full);
    expect(model.classifications).toEqual([]);
  });

  it('throws the clear message when the relationships section length prefix itself is missing', async () => {
    const full = buildDataModelBuffer();
    const view = new DataView(full);
    let offset = 0;
    // Walk past entities, properties, quantities (skip their data too) to
    // land exactly at the relationships length prefix, then cut the buffer
    // there — fewer than 4 bytes remain for that prefix.
    for (let i = 0; i < 3; i++) {
      const len = view.getUint32(offset, true);
      offset += 4 + len;
    }
    const truncated = full.slice(0, offset + 2); // 2 of 4 prefix bytes remain

    await expect(decodeDataModel(truncated)).rejects.toThrow(
      /^Malformed data model: truncated relationships section length prefix/
    );
  });

  it('throws the clear message when a nested spatial sub-section (element-to-storey lookup) is truncated', async () => {
    const full = buildDataModelBuffer();
    const view = new DataView(full);
    let offset = 0;
    // Walk past entities, properties, quantities, relationships to the
    // spatial section, then into it past the nodes sub-section, to land at
    // the element-to-storey lookup's length prefix.
    for (let i = 0; i < 4; i++) {
      const len = view.getUint32(offset, true);
      offset += 4 + len;
    }
    const spatialSectionStart = offset;
    const spatialLen = view.getUint32(spatialSectionStart, true);
    const spatialDataStart = spatialSectionStart + 4;
    const nodesLen = view.getUint32(spatialDataStart, true);
    const storeyLookupPrefixOffset = spatialDataStart + 4 + nodesLen;
    expect(spatialLen).toBeGreaterThan(0); // sanity: we did land inside real data

    // Corrupt ONLY the element-to-storey lookup's own nested length prefix
    // to claim far more bytes than actually follow it, while leaving the
    // outer buffer length (and the outer "spatial" section's own prefix)
    // untouched. This isolates truncation to the NESTED sub-section — the
    // outer spatial-section read must still succeed; only the inner
    // element-to-storey read should fail.
    const corrupted = full.slice(0);
    new DataView(corrupted).setUint32(storeyLookupPrefixOffset, 999_999_999, true);

    await expect(decodeDataModel(corrupted)).rejects.toThrow(
      /^Malformed data model: truncated element-to-storey lookup section/
    );
  });

  it('RED baseline note: a native error class would also satisfy assert.throws() — asserting the exact message is what distinguishes the fix', async () => {
    const full = buildDataModelBuffer();
    const truncated = full.slice(0, 4 + 10);
    let caught: unknown;
    try {
      await decodeDataModel(truncated);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toMatch(/^Malformed data model:/);
    expect((caught as Error).message).not.toMatch(/outside the bounds|Invalid typed array length/);
  });
});

describe('decodeDataModel — bounding controls (well-formed buffers still decode real content)', () => {
  it('decodes a well-formed buffer end-to-end: entities, relationships, and spatial hierarchy round-trip', async () => {
    const buf = buildDataModelBuffer();
    const model = await decodeDataModel(buf);

    expect(model.entities.size).toBe(1);
    expect(model.entities.get(1)?.type_name).toBe('IfcWall');
    expect(model.entities.get(1)?.global_id).toBe('GUID-1');

    expect(model.relationships).toHaveLength(1);
    expect(model.relationships[0]).toEqual({
      rel_type: 'IfcRelAggregates',
      relating_id: 1,
      related_id: 2,
    });
    // No `rel_id` column in this payload (older server) -> field absent, never
    // a fabricated 0 that a caller would write into an export as a real id.
    expect(model.relationships[0].rel_id).toBeUndefined();

    expect(model.spatialHierarchy.project_id).toBe(42);
    expect(model.spatialHierarchy.nodes).toHaveLength(1);
    expect(model.spatialHierarchy.nodes[0].entity_id).toBe(1);
    expect(model.spatialHierarchy.nodes[0].type_name).toBe('IfcProject');

    // No optional sections appended -> older-payload path.
    expect(model.classifications).toEqual([]);
    expect(model.materials).toEqual([]);
    expect(model.documents).toEqual([]);
  });

  describe('has_geometry flag column (#13755)', () => {
    const decodeFlags = async (hasGeometry: unknown, maxRowGroupSize?: number) => {
      const ids = [1, 2, 3, 4];
      const text = (prefix: string) => arrow.vectorFromArray(ids.map((id) => `${prefix}${id}`), new arrow.Utf8());
      const table = nullableTable({
        entity_id: arrow.vectorFromArray(ids, new arrow.Uint32()),
        type_name: text('IfcWall'),
        global_id: text('GUID-'),
        name: text('E'),
        ...(hasGeometry ? { has_geometry: hasGeometry } : {}),
      });
      const model = await decodeDataModel(
        buildDataModelBuffer({ entitiesBytes: toParquetBytes(table, maxRowGroupSize) }),
      );
      return {
        rows: ids.map((id) => model.entities.get(id)?.has_geometry),
        column: Array.from(model.entities.columns.hasGeometry),
      };
    };

    it('reads a Boolean column, the server writer type, per row', async () => {
      const r = await decodeFlags(arrow.vectorFromArray([true, false, false, true], new arrow.Bool()));
      expect(r.rows).toEqual([true, false, false, true]);
      expect(r.column).toEqual([1, 0, 0, 1]);
    });

    it('keeps row alignment across row groups', async () => {
      const r = await decodeFlags(arrow.vectorFromArray([false, true, true, false], new arrow.Bool()), 1);
      expect(r.rows).toEqual([false, true, true, false]);
    });

    it('reads a null Boolean slot as false', async () => {
      const r = await decodeFlags(arrow.vectorFromArray([true, null, false, true], new arrow.Bool()));
      expect(r.rows).toEqual([true, false, false, true]);
    });

    it('reads a Uint8 0/1 column the same way', async () => {
      const r = await decodeFlags(arrow.vectorFromArray([0, 1, 1, 0], new arrow.Uint8()));
      expect(r.rows).toEqual([false, true, true, false]);
    });

    it('rejects a table with no has_geometry column instead of defaulting it', async () => {
      await expect(decodeFlags(undefined)).rejects.toThrow(/missing has_geometry column/);
    });
  });

  it('round-trips the relationships `rel_id` column when the server sends it (v6 payload)', async () => {
    const buf = buildDataModelBuffer({ withRelId: true });
    const model = await decodeDataModel(buf);

    // 7 is distinct from both id columns (1, 2), so neither a copy of a
    // neighbouring column nor the old hard-coded 0 passes.
    expect(model.relationships).toHaveLength(1);
    expect(model.relationships[0]).toEqual({
      rel_type: 'IfcRelAggregates',
      relating_id: 1,
      related_id: 2,
      rel_id: 7,
    });
  });

  it('decodes a model with legitimately EMPTY required tables (zero quantities, zero relationships)', async () => {
    const buf = buildDataModelBuffer({ emptyQuantities: true, emptyRelationships: true });
    const model = await decodeDataModel(buf);

    // Zero rows is legitimate; the section's ENCODED BYTE LENGTH is still
    // non-zero (Parquet magic + schema + footer), so the required-section
    // bounds check must not reject it.
    expect(model.quantitySets.size).toBe(0);
    expect(model.relationships).toEqual([]);
    // The rest of the model still decodes correctly around the empty tables.
    expect(model.entities.size).toBe(1);
    expect(model.spatialHierarchy.nodes).toHaveLength(1);
  });
});

describe('decodeDataModel — nullable numeric columns (RED: null decodes as 0 -> GREEN: null stays undefined)', () => {
  it('decodes a null (no-resolvable) elevation from an independently-authored spatial nodes table', async () => {
    // `nodes-nullable-elevation.parquet` (DuckDB-authored, see readFixture's
    // doc comment) carries one storey WITH an elevation and one WITHOUT —
    // the legitimate "elevation could not be resolved" case
    // (`apps/server/src/services/data_model/spatial.rs`'s
    // `returns_none_when_neither_elevation_nor_placement_resolves`).
    const buf = buildDataModelBuffer({ nodesBytes: readFixture('nodes-nullable-elevation.parquet') });
    const model = await decodeDataModel(buf);

    expect(model.spatialHierarchy.nodes).toHaveLength(2);
    expect(model.spatialHierarchy.nodes[0].elevation).toBe(3);
    expect(model.spatialHierarchy.nodes[1].elevation).toBeUndefined();
  });

  it('decodes optional taper fields without assigning the next profile to a null row', async () => {
    const text = (values: (string | null)[]) => arrow.vectorFromArray(values, new arrow.Utf8());
    const ids = (values: (number | null)[]) => arrow.vectorFromArray(values, new arrow.Uint32());
    const materialsBytes = toParquetBytes(nullableTable({
      element_id: ids([7, 8, 8]), layer_index: ids([0, 0, 0]), material_name: text(['Board', 'Steel', 'Board']),
      profile_id: ids([null, 12, 13]), profile_position: text([null, 'Start', 'End']),
      profile_name: text([null, 'Small', 'Large']),
      profile_type: text([null, 'IfcRectangleProfileDef', 'IfcCircleProfileDef']),
    }));
    const { materials } = await decodeDataModel(buildDataModelBuffer({ materialsBytes }));
    expect(materials[0].profile_id).toBeUndefined();
    expect(materials[0].profile_position).toBeUndefined();
    expect(materials[1]).toMatchObject({ profile_id: 12, profile_position: 'Start', profile_name: 'Small' });
    expect(materials[2]).toMatchObject({ profile_id: 13, profile_position: 'End', profile_type: 'IfcCircleProfileDef' });
  });

  it('decodes a real layer thickness and a null (non-layer) thickness from the SAME materials table', async () => {
    // `materials-nullable-thickness.parquet` (DuckDB-authored) mirrors what
    // every non-layer material association (single material, list,
    // constituent) writes server-side: `thickness: None`, a real Parquet
    // NULL. `Vector.toArray()` on that nullable Float64 column silently
    // returns the neighbouring bit pattern (0 in practice), so the non-layer
    // material used to decode with a fabricated `thickness: 0`.
    const buf = buildDataModelBuffer({
      materialsBytes: readFixture('materials-nullable-thickness.parquet'),
    });
    const model = await decodeDataModel(buf);

    expect(model.materials).toHaveLength(2);
    expect(model.materials[0].material_name).toBe('Concrete Layer');
    expect(model.materials[0].thickness).toBeCloseTo(0.2);
    expect(model.materials[1].material_name).toBe('Paint Finish');
    expect(model.materials[1].thickness).toBeUndefined();
    expect(model.materials[0].kind).toBeUndefined();
    expect(model.materials[0].member_count).toBeUndefined();
  });

  it('decodes all v8 material association fields from the Rust Parquet writer (#5296)', async () => {
    // Generated by apps/server/src/services/parquet_data_model_tests.rs with
    // IFCLITE_MATERIAL_TABLE_OUT pointing at this committed fixture.
    const model = await decodeDataModel(buildDataModelBuffer({
      materialsBytes: readFixture('materials-complete.parquet'),
    }));
    expect(model.materials).toHaveLength(4);
    expect(model.materials[0]).toMatchObject({
      element_id: 7, association_id: 35, definition_id: 34,
      member_count: 2, kind: 'IfcMaterialLayerSet', set_name: 'WallSet',
      layer_index: 0, material_name: 'Concrete', material_id: 30,
      material_name_present: true,
      member_name: 'Core', material_category: 'Mineral', fraction: 0.5,
      thickness: 0.2, is_ventilated: false,
    });
    expect(model.materials[1]).toMatchObject({
      association_id: 35, definition_id: 34, member_count: 2,
      layer_index: 1, material_name: 'Insulation', material_id: 31,
      category: 'thermal',
    });
    expect(model.materials[1].member_name).toBeUndefined();
    expect(model.materials[1].material_category).toBeUndefined();
    expect(model.materials[1].fraction).toBeUndefined();
    expect(model.materials[1].thickness).toBeUndefined();
    expect(model.materials[2]).toMatchObject({ kind: 'IfcMaterialList', material_name: '',
      material_name_present: false, material_id: 86 });
    expect(model.materials[3]).toMatchObject({ kind: 'IfcMaterialList', material_name: '',
      material_name_present: true, material_id: 87 });
  });
});

describe('decodeDataModel — data_type_mixed (#5224)', () => {
  it('carries the table exemption from the v7 column, and nothing when the column is absent', async () => {
    const withColumn = new arrow.Table({
      pset_id: arrow.vectorFromArray([1, 1], new arrow.Uint32()),
      pset_name: arrow.vectorFromArray(['Pset_X', 'Pset_X'], new arrow.Utf8()),
      property_name: arrow.vectorFromArray(['Deflection', 'FireRating'], new arrow.Utf8()),
      property_value: arrow.vectorFromArray(['Table (1 rows)', 'REI 60'], new arrow.Utf8()),
      property_type: arrow.vectorFromArray(['string', 'string'], new arrow.Utf8()),
      data_type_mixed: arrow.vectorFromArray([true, false], new arrow.Bool()),
    });
    const decoded = await decodeDataModel(buildDataModelBuffer({ propertiesTable: withColumn }));
    const props = decoded.propertySets.get(1)!.properties;
    expect(props.find((p) => p.property_name === 'Deflection')?.data_type_mixed).toBe(true);
    expect(props.find((p) => p.property_name === 'FireRating')?.data_type_mixed).toBeUndefined();

    const older = await decodeDataModel(buildDataModelBuffer());
    expect(older.propertySets.size).toBe(0);
  });
});

describe('decodeDataModel — multi-row-group tables', () => {
  // A whole-file `readParquet` on a 16.8M-entity table took the wasm32 heap
  // past 4 GiB (`RuntimeError: unreachable`). Reading one row group at a time
  // bounds it; the rows must come out the same.
  const rows = Array.from({ length: 5 }, (_, i) => ({
    id: i + 1,
    type: i % 2 ? 'IfcDoor' : 'IfcWall',
    globalId: `GUID-${i + 1}`,
    name: `Element ${i + 1}`,
  }));

  it('reads the entities table one row group at a time and keeps every row', async () => {
    const entitiesBytes = toParquetBytes(entitiesTable(rows), 2);
    const metadata = parquet.readMetadata(entitiesBytes);
    expect(metadata.numRowGroups()).toBe(3);
    metadata.free();

    parquetSpy.files.length = 0;
    const model = await decodeDataModel(buildDataModelBuffer({ entitiesBytes }));
    // Entities is the first table the decoder opens.
    expect(parquetSpy.files[0]).toEqual({ byteLength: entitiesBytes.byteLength, reads: [[0], [1], [2]] });
    expect(model.entities.size).toBe(rows.length);
    expect(rows.map((r) => model.entities.get(r.id))).toEqual(
      rows.map((r) => expect.objectContaining({
        entity_id: r.id, type_name: r.type, global_id: r.globalId, name: r.name,
      })),
    );
  });

  it('keeps nulls in a nullable column whose rows span several row groups', async () => {
    // The two full groups have opposite null masks, so a null bitmap misread
    // at a batch offset, or reused from the previous group, shows as a real 0.
    const elevations = [1.5, undefined, undefined, 3.5, 5.5];
    const nodesBytes = toParquetBytes(
      spatialNodesTable(elevations.map((elevation, i) => ({
        id: i + 1, parentId: 0, level: 1, path: `/${i + 1}`, type: 'IfcBuildingStorey', elevation,
      }))),
      2,
    );
    const model = await decodeDataModel(buildDataModelBuffer({ nodesBytes }));
    expect(model.spatialHierarchy.nodes.map((n) => n.elevation)).toEqual(elevations);
  });
});
