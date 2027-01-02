/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Issue #15311: quantity and property rows carry optional unit_scale,
 * unit_status and unit_symbol. An older payload without those columns still
 * decodes, with the fields absent.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { decodeDataModel } from './data-model-decoder.js';

let arrow: any;
let parquet: any;

beforeAll(async () => {
  parquet = await import('parquet-wasm');
  arrow = await import('apache-arrow');
});

function toParquetBytes(table: unknown): Uint8Array {
  const ipc = arrow.tableToIPC(table, 'stream');
  const wasmTable = parquet.Table.fromIPCStream(ipc);
  return new Uint8Array(parquet.writeParquet(wasmTable));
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

function section(bytes: Uint8Array): Uint8Array[] {
  return [u32le(bytes.length), bytes];
}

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

function entitiesTable() {
  return new arrow.Table({
    entity_id: arrow.vectorFromArray([1], new arrow.Uint32()),
    type_name: arrow.vectorFromArray(['IfcWall'], new arrow.Utf8()),
    global_id: arrow.vectorFromArray(['GUID-1'], new arrow.Utf8()),
    name: arrow.vectorFromArray(['Wall 1'], new arrow.Utf8()),
    has_geometry: arrow.vectorFromArray([true], new arrow.Bool()),
  });
}

function propertiesTable(withUnits: boolean) {
  const columns: Record<string, unknown> = {
    pset_id: arrow.vectorFromArray([30], new arrow.Uint32()),
    pset_name: arrow.vectorFromArray(['Pset_Wall'], new arrow.Utf8()),
    property_name: arrow.vectorFromArray(['OwnMetreHeight'], new arrow.Utf8()),
    property_value: arrow.vectorFromArray(['5'], new arrow.Utf8()),
    property_type: arrow.vectorFromArray(['real'], new arrow.Utf8()),
  };
  if (withUnits) {
    columns.unit_scale = arrow.vectorFromArray([1], new arrow.Float64());
    columns.unit_status = arrow.vectorFromArray(['declared'], new arrow.Utf8());
    columns.unit_symbol = arrow.vectorFromArray(['m'], new arrow.Utf8());
  }
  return nullableTable(columns);
}

function quantitiesTable(withUnits: boolean) {
  const columns: Record<string, unknown> = {
    qset_id: arrow.vectorFromArray([20], new arrow.Uint32()),
    qset_name: arrow.vectorFromArray(['Qto_Wall'], new arrow.Utf8()),
    method_of_measurement: arrow.vectorFromArray([''], new arrow.Utf8()),
    quantity_name: arrow.vectorFromArray(['NetArea'], new arrow.Utf8()),
    quantity_value: arrow.vectorFromArray([12.5], new arrow.Float64()),
    quantity_type: arrow.vectorFromArray(['area'], new arrow.Utf8()),
  };
  if (withUnits) {
    columns.unit_scale = arrow.vectorFromArray([1], new arrow.Float64());
    columns.unit_status = arrow.vectorFromArray(['declared'], new arrow.Utf8());
    columns.unit_symbol = arrow.vectorFromArray(['m²'], new arrow.Utf8());
  }
  return nullableTable(columns);
}

function emptyRelationships() {
  return new arrow.Table({
    rel_type: arrow.vectorFromArray([], new arrow.Utf8()),
    relating_id: arrow.vectorFromArray([], new arrow.Uint32()),
    related_id: arrow.vectorFromArray([], new arrow.Uint32()),
  });
}

function spatialNodes() {
  const listType = new arrow.List(arrow.Field.new('item', new arrow.Uint32(), true));
  return nullableTable({
    entity_id: arrow.vectorFromArray([1], new arrow.Uint32()),
    parent_id: arrow.vectorFromArray([0], new arrow.Uint32()),
    level: arrow.vectorFromArray([0], new arrow.Uint16()),
    path: arrow.vectorFromArray(['/1'], new arrow.Utf8()),
    type_name: arrow.vectorFromArray(['IfcProject'], new arrow.Utf8()),
    name: arrow.vectorFromArray([null], new arrow.Utf8()),
    elevation: arrow.vectorFromArray([null], new arrow.Float64()),
    children_ids: arrow.vectorFromArray([[]], listType),
    element_ids: arrow.vectorFromArray([[]], listType),
  });
}

function emptyLookup() {
  return new arrow.Table({
    element_id: arrow.vectorFromArray([], new arrow.Uint32()),
    spatial_id: arrow.vectorFromArray([], new arrow.Uint32()),
  });
}

function buildBuffer(withUnits: boolean): ArrayBuffer {
  const lookup = toParquetBytes(emptyLookup());
  const spatialChunks = [
    ...section(toParquetBytes(spatialNodes())),
    ...section(lookup),
    ...section(lookup),
    ...section(lookup),
    ...section(lookup),
    u32le(1),
  ];
  const spatialTotal = spatialChunks.reduce((n, c) => n + c.length, 0);
  const spatialBytes = new Uint8Array(spatialTotal);
  let o = 0;
  for (const c of spatialChunks) {
    spatialBytes.set(c, o);
    o += c.length;
  }
  return concat([
    ...section(toParquetBytes(entitiesTable())),
    ...section(toParquetBytes(propertiesTable(withUnits))),
    ...section(toParquetBytes(quantitiesTable(withUnits))),
    ...section(toParquetBytes(emptyRelationships())),
    ...section(spatialBytes),
  ]);
}

describe('decodeDataModel unit columns (#15311)', () => {
  it('reads unit_scale, unit_status and unit_symbol when the server sends them', async () => {
    const model = await decodeDataModel(buildBuffer(true));
    const quantity = [...model.quantitySets.values()][0].quantities[0] as {
      unit_scale?: number;
      unit_status?: string;
      unit_symbol?: string;
    };
    expect(quantity.unit_scale).toBe(1);
    expect(quantity.unit_status).toBe('declared');
    expect(quantity.unit_symbol).toBe('m²');

    const property = [...model.propertySets.values()][0].properties[0] as {
      unit_scale?: number;
      unit_status?: string;
      unit_symbol?: string;
    };
    expect(property.unit_scale).toBe(1);
    expect(property.unit_status).toBe('declared');
    expect(property.unit_symbol).toBe('m');
  });

  it('leaves unit fields absent on an older payload without those columns', async () => {
    const model = await decodeDataModel(buildBuffer(false));
    const quantity = [...model.quantitySets.values()][0].quantities[0] as {
      unit_scale?: number;
    };
    expect(quantity.unit_scale).toBeUndefined();
  });
});
