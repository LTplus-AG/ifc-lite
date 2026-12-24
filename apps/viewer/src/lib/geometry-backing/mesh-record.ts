/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Live-geometry backing records: a complete, structured-clone-safe image of one
 * `MeshData` for the browser-storage backing of a model whose CPU arrays may be
 * released. Deliberately NOT the persistent cache codec (`writeMeshRecord`),
 * which drops `entityIds`, `uvs`, textures and `modelIndex` and narrows colours
 * to f32: a backing that is the sole copy may lose nothing.
 *
 * - Every typed array is copied to its own exact-length buffer. Structured
 *   clone serialises a view's WHOLE backing buffer, so storing a view into a
 *   worker arena directly would persist the entire arena once per mesh.
 * - Object identity inside one mesh is preserved through slots (the
 *   appearance fence `appearanceSource.indices === indices` is an identity
 *   check in the renderer, not a value comparison).
 * - Canonical `sourceIndices` shared by the pieces of one representation item
 *   are pooled by object identity across records, so a split item stores its
 *   canonical topology once rather than once per piece and chunk.
 * - `textureBitmap` (an ImageBitmap) is not assumed persistable. It is kept by
 *   `textureRef.textureId` in memory and re-attached on decode; a missing image
 *   is an error, never a silently untextured mesh.
 * - Unknown runtime fields are refused, so a later `MeshData` field cannot be
 *   dropped without this codec being updated (`MESH_FIELDS` must name every
 *   key of `MeshData` at compile time).
 */

import type { EntityWorldAabb, MeshData, MeshTextureRef } from '@ifc-lite/geometry';
import { heldLift, noteHeldLift } from '@/lib/held-lift';

type FieldKind = 'scalar' | 'array' | 'appearance' | 'texture' | 'bitmap' | 'unstored';

/** Exhaustive at compile time: adding a `MeshData` field fails `satisfies`. */
const MESH_FIELDS = {
  expressId: 'scalar', ifcType: 'scalar', modelIndex: 'scalar', positions: 'array', normals: 'array',
  indices: 'array', appearanceSource: 'appearance', color: 'scalar', shadingColor: 'scalar',
  entityIds: 'array', geometryItemId: 'scalar', appearanceStyleId: 'scalar', materialId: 'scalar', material: 'scalar', uvs: 'array',
  texture: 'texture', textureRef: 'scalar', textureBitmap: 'bitmap', geometryHash: 'scalar',
  geometryAabb: 'scalar', geometryVolume: 'scalar', geometryClass: 'scalar', origin: 'scalar',
  occurrenceKey: 'scalar', localBounds: 'scalar', localToWorld: 'scalar',
  // A compact mesh is stored as the f32 arrays its three properties decode to, so its
  // record is an ordinary mesh: the row into a worker payload is not part of the image.
  compact: 'unstored',
} as const satisfies Record<keyof MeshData, FieldKind>;

type ScalarFieldKey = {
  [K in keyof MeshData]-?: (typeof MESH_FIELDS)[K] extends 'scalar' ? K : never;
}[keyof MeshData];

/** Scalar and plain-object fields of `MeshData`, derived exhaustively from `MESH_FIELDS`. */
export type MeshScalarFields = Pick<MeshData, ScalarFieldKey>;

function copyScalarField<K extends ScalarFieldKey>(
  target: Partial<MeshScalarFields>,
  source: MeshData,
  key: K,
): void {
  const value = source[key];
  if (value !== undefined) target[key] = value;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const isMeshFieldKey = (key: string): key is keyof MeshData => Object.hasOwn(MESH_FIELDS, key);
const isScalarFieldKey = (key: string): key is ScalarFieldKey => isMeshFieldKey(key) && MESH_FIELDS[key] === 'scalar';
const hasRequiredScalars = (f: Partial<MeshScalarFields>): f is MeshScalarFields =>
  typeof f.expressId === 'number' && f.color !== undefined;
const isTextureRef = (v: Partial<MeshTextureRef>): v is MeshTextureRef =>
  typeof v.textureId === 'number' && typeof v.url === 'string' && typeof v.repeatS === 'boolean' && typeof v.repeatT === 'boolean';
const isBounds3 = (v: Partial<EntityWorldAabb>): v is EntityWorldAabb => v.min !== undefined && v.max !== undefined;

function invalid(field: string): never { throw new TypeError(`Backing record has invalid ${field}`); }
const expectNumber = (v: unknown, f: string): number => (typeof v === 'number' ? v : invalid(f));
const expectString = (v: unknown, f: string): string => (typeof v === 'string' ? v : invalid(f));
const expectBoolean = (v: unknown, f: string): boolean => (typeof v === 'boolean' ? v : invalid(f));
const expectBigInt = (v: unknown, f: string): bigint => (typeof v === 'bigint' ? v : invalid(f));

function expectTuple3(v: unknown, f: string): [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3 || typeof v[0] !== 'number' || typeof v[1] !== 'number' || typeof v[2] !== 'number') invalid(f);
  return [v[0], v[1], v[2]];
}

function expectTuple4(v: unknown, f: string): [number, number, number, number] {
  if (!Array.isArray(v) || v.length !== 4 || typeof v[0] !== 'number' || typeof v[1] !== 'number' || typeof v[2] !== 'number' || typeof v[3] !== 'number') invalid(f);
  return [v[0], v[1], v[2], v[3]];
}

function expectMatrix16(value: unknown, field: string): number[] {
  if (!Array.isArray(value) || value.length !== 16) invalid(field);
  const out: number[] = [];
  for (let i = 0; i < 16; i++) {
    const entry = value[i];
    if (typeof entry !== 'number') invalid(field);
    out.push(entry);
  }
  return out;
}

function expectMaterial(value: unknown): NonNullable<MeshData['material']> {
  if (!isPlainRecord(value)) invalid('material');
  const out: NonNullable<MeshData['material']> = {};
  for (const key of Object.keys(value)) {
    if (key === 'metallic') {
      out.metallic = value.metallic === undefined ? undefined : expectNumber(value.metallic, 'material.metallic');
    } else if (key === 'roughness') {
      out.roughness = value.roughness === undefined ? undefined : expectNumber(value.roughness, 'material.roughness');
    } else {
      invalid('material');
    }
  }
  return out;
}

function expectTextureRef(value: unknown): MeshTextureRef {
  if (!isPlainRecord(value)) invalid('textureRef');
  const out: Partial<MeshTextureRef> = {};
  for (const key of Object.keys(value)) {
    if (key === 'textureId') out.textureId = expectNumber(value.textureId, 'textureRef');
    else if (key === 'url') out.url = expectString(value.url, 'textureRef');
    else if (key === 'repeatS') out.repeatS = expectBoolean(value.repeatS, 'textureRef');
    else if (key === 'repeatT') out.repeatT = expectBoolean(value.repeatT, 'textureRef');
    else invalid('textureRef');
  }
  if (!isTextureRef(out)) invalid('textureRef');
  return out;
}

function expectBounds3(value: unknown, field: string): EntityWorldAabb {
  if (!isPlainRecord(value)) invalid(field);
  const out: Partial<EntityWorldAabb> = {};
  for (const key of Object.keys(value)) {
    if (key === 'min') out.min = expectTuple3(value.min, `${field}.min`);
    else if (key === 'max') out.max = expectTuple3(value.max, `${field}.max`);
    else invalid(field);
  }
  if (!isBounds3(out)) invalid(field);
  return out;
}

const SCALAR_DECODERS = {
  expressId: (t, v) => { t.expressId = expectNumber(v, 'expressId'); },
  ifcType: (t, v) => { t.ifcType = expectString(v, 'ifcType'); },
  modelIndex: (t, v) => { t.modelIndex = expectNumber(v, 'modelIndex'); },
  color: (t, v) => { t.color = expectTuple4(v, 'color'); },
  shadingColor: (t, v) => { t.shadingColor = expectTuple4(v, 'shadingColor'); },
  geometryItemId: (t, v) => { t.geometryItemId = expectNumber(v, 'geometryItemId'); },
  appearanceStyleId: (t, v) => { t.appearanceStyleId = expectNumber(v, 'appearanceStyleId'); },
  materialId: (t, v) => { t.materialId = expectNumber(v, 'materialId'); },
  material: (t, v) => { t.material = expectMaterial(v); },
  textureRef: (t, v) => { t.textureRef = expectTextureRef(v); },
  geometryHash: (t, v) => { t.geometryHash = expectBigInt(v, 'geometryHash'); },
  geometryAabb: (t, v) => { t.geometryAabb = expectBounds3(v, 'geometryAabb'); },
  geometryVolume: (t, v) => { t.geometryVolume = expectNumber(v, 'geometryVolume'); },
  geometryClass: (t, v) => { t.geometryClass = expectNumber(v, 'geometryClass'); },
  origin: (t, v) => { t.origin = expectTuple3(v, 'origin'); },
  occurrenceKey: (t, v) => { t.occurrenceKey = expectString(v, 'occurrenceKey'); },
  localBounds: (t, v) => { t.localBounds = expectBounds3(v, 'localBounds'); },
  localToWorld: (t, v) => { t.localToWorld = expectMatrix16(v, 'localToWorld'); },
} satisfies Record<ScalarFieldKey, (target: Partial<MeshScalarFields>, value: unknown) => void>;

function copyScalarFields(source: MeshData): MeshScalarFields {
  // Preserve producer own-property order so JSON-serialized round-trip checks stay identical.
  const target: Partial<MeshScalarFields> = {};
  for (const key of Object.keys(source)) {
    if (!isMeshFieldKey(key)) {
      throw new UnsupportedBackingFieldError(`Mesh ${source.expressId} carries unknown field "${key}"`);
    }
    if (isScalarFieldKey(key)) copyScalarField(target, source, key);
  }
  if (target.expressId === undefined) target.expressId = source.expressId;
  if (target.color === undefined) target.color = source.color;
  if (!hasRequiredScalars(target)) {
    throw new TypeError(`Mesh ${String(source.expressId)} is missing required scalar fields`);
  }
  return target;
}

function decodeScalarFields(rawFields: unknown): MeshScalarFields {
  if (!isPlainRecord(rawFields)) throw new TypeError('Backing record is missing its scalar fields');
  const keys = Object.keys(rawFields);
  for (const key of keys) {
    if (!isScalarFieldKey(key)) {
      throw new UnsupportedBackingFieldError(`Backing record carries unexpected scalar field "${key}"`);
    }
  }
  const fields: Partial<MeshScalarFields> = {};
  for (const key of keys) {
    if (!isScalarFieldKey(key)) continue;
    const value = rawFields[key];
    if (key === 'expressId' || key === 'color' || value !== undefined) {
      SCALAR_DECODERS[key](fields, value);
    }
  }
  if (fields.expressId === undefined) expectNumber(rawFields.expressId, 'expressId');
  if (fields.color === undefined) expectTuple4(rawFields.color, 'color');
  if (!hasRequiredScalars(fields)) throw new TypeError('Backing record is missing required scalar fields');
  return fields;
}

type ArrayField = 'positions' | 'normals' | 'indices' | 'entityIds' | 'uvs';
const ARRAY_FIELDS: readonly ArrayField[] = ['positions', 'normals', 'indices', 'entityIds', 'uvs'];
type StoredArray = Float32Array | Uint32Array | Uint8Array;

export interface MeshRecord {
  /** Scalar and plain-object fields, cloned verbatim (f64 colours, bigint hash). */
  fields: MeshScalarFields;
  /** Standalone exact copies; slots reference them by position. */
  arrays: StoredArray[];
  slots: Partial<Record<ArrayField | 'textureRgba', number>>;
  texture?: { width: number; height: number; repeatS: boolean; repeatT: boolean };
  appearance?: {
    kind: 'canonical-item';
    fence: number;
    /** A pooled source id, or a slot of this record (e.g. sourceIndices === indices). */
    source: { pooled: number } | { slot: number };
    corners?: number;
  };
  /** The storey lift `positions` hold (`held-lift.ts`), where there is one. */
  lift?: number;
  /** Present when the live mesh carried a main-thread ImageBitmap. */
  bitmapTextureId?: number;
}

/** A pooled canonical source the caller must persist with the first record using it. */
export interface PendingSource { id: number; indices: Uint32Array }

export class UnsupportedBackingFieldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedBackingFieldError';
  }
}

/** Assigns stable ids to canonical source arrays by object identity, weakly. */
export class SourcePool {
  private readonly ids = new WeakMap<Uint32Array, number>();
  private next = 0;

  /** The id and, the first time an array is seen, the copy to persist. */
  intern(source: Uint32Array): { id: number; pending?: PendingSource } {
    const known = this.ids.get(source);
    if (known !== undefined) return { id: known };
    const id = this.next++;
    this.ids.set(source, id);
    return { id, pending: { id, indices: source.slice() } };
  }
}

/** Main-thread images keyed by texture id; ImageBitmap is not persisted. */
export class TextureBitmapTable {
  private readonly bitmaps = new Map<number, ImageBitmap>();

  remember(textureId: number, bitmap: ImageBitmap): void {
    const prior = this.bitmaps.get(textureId);
    if (prior && prior !== bitmap) {
      throw new UnsupportedBackingFieldError(`Texture ${textureId} carries two different images`);
    }
    this.bitmaps.set(textureId, bitmap);
  }

  get(textureId: number): ImageBitmap | undefined { return this.bitmaps.get(textureId); }
  get size(): number { return this.bitmaps.size; }
}

export interface EncodedMesh {
  record: MeshRecord;
  /** Sources first interned by this record. */
  sources: PendingSource[];
  /** Stored bytes of the record's own arrays plus its new sources. */
  bytes: number;
}

function copyOf<T extends StoredArray>(view: T): T {
  // `slice` always yields a fresh, non-shared, exact-length buffer.
  return view.slice() as T;
}

export function encodeMeshRecord(mesh: MeshData, pool: SourcePool, bitmaps: TextureBitmapTable): EncodedMesh {
  const fields = copyScalarFields(mesh);
  const arrays: StoredArray[] = [];
  const slotOf = new Map<StoredArray, number>();
  const slot = (view: StoredArray): number => {
    const known = slotOf.get(view);
    if (known !== undefined) return known;
    arrays.push(copyOf(view));
    slotOf.set(view, arrays.length - 1);
    return arrays.length - 1;
  };
  const slots: MeshRecord['slots'] = {};
  for (const field of ARRAY_FIELDS) {
    const view = mesh[field];
    if (view !== undefined) slots[field] = slot(view);
  }
  // Snapshot mutable tuples and metadata now, rather than when a queued IDB
  // transaction eventually starts after the producer has edited the mesh.
  const lift = heldLift(mesh), record: MeshRecord = { fields: structuredClone(fields), arrays, slots, ...(lift !== 0 && { lift }) };
  if (mesh.texture) {
    const { rgba, width, height, repeatS, repeatT } = mesh.texture;
    slots.textureRgba = slot(rgba);
    record.texture = { width, height, repeatS, repeatT };
  }
  const sources: PendingSource[] = [];
  const appearance = mesh.appearanceSource;
  if (appearance) {
    if (appearance.kind !== 'canonical-item') {
      throw new UnsupportedBackingFieldError(`Mesh ${mesh.expressId} has appearance kind ${String(appearance.kind)}`);
    }
    // Slot the fence first: a source aliasing it (or any other array of this
    // mesh) must stay that slot so decode restores the identity; else pool it.
    const fence = slot(appearance.indices);
    // The corner mapping is slotted before the source too: a source aliasing it must stay that slot.
    const corners = appearance.cornerIndices !== undefined ? slot(appearance.cornerIndices) : undefined;
    const local = slotOf.get(appearance.sourceIndices);
    let source: { pooled: number } | { slot: number };
    if (local !== undefined) source = { slot: local };
    else {
      const interned = pool.intern(appearance.sourceIndices);
      if (interned.pending) sources.push(interned.pending);
      source = { pooled: interned.id };
    }
    record.appearance = {
      kind: 'canonical-item', fence, source,
      ...(corners !== undefined ? { corners } : {}),
    };
  }
  if (mesh.textureBitmap !== undefined) {
    if (!mesh.textureRef) {
      throw new UnsupportedBackingFieldError(`Mesh ${mesh.expressId} has an image without a texture reference`);
    }
    bitmaps.remember(mesh.textureRef.textureId, mesh.textureBitmap);
    record.bitmapTextureId = mesh.textureRef.textureId;
  }
  let bytes = 0;
  for (const array of arrays) bytes += array.byteLength;
  for (const pending of sources) bytes += pending.indices.byteLength;
  return { record, sources, bytes };
}

export interface DecodeContext {
  source(id: number): Uint32Array;
  bitmap(textureId: number): ImageBitmap | undefined;
}

function expectArray<T extends StoredArray>(record: MeshRecord, index: number | undefined, type: { new(n: number): T }, what: string): T {
  const view = index === undefined ? undefined : record.arrays[index];
  if (!(view instanceof type)) throw new TypeError(`Backing record is missing its ${what}`);
  return view;
}

/** Rebuild the live mesh shape, including identity relations and images. */
export function decodeMeshRecord(record: MeshRecord, context: DecodeContext): MeshData {
  const fields = decodeScalarFields(record.fields);
  const { slots } = record;
  const mesh: MeshData = {
    ...fields,
    positions: expectArray(record, slots.positions, Float32Array, 'positions'),
    normals: expectArray(record, slots.normals, Float32Array, 'normals'),
    indices: expectArray(record, slots.indices, Uint32Array, 'indices'),
  };
  if (record.lift) noteHeldLift(mesh.positions, record.lift);
  if (slots.entityIds !== undefined) mesh.entityIds = expectArray(record, slots.entityIds, Uint32Array, 'entity ids');
  if (slots.uvs !== undefined) mesh.uvs = expectArray(record, slots.uvs, Float32Array, 'uvs');
  if (record.texture) {
    mesh.texture = { rgba: expectArray(record, slots.textureRgba, Uint8Array, 'texture pixels'), ...record.texture };
  }
  const appearance = record.appearance;
  if (appearance) {
    const sourceIndices = 'pooled' in appearance.source
      ? context.source(appearance.source.pooled)
      : expectArray(record, appearance.source.slot, Uint32Array, 'canonical source');
    mesh.appearanceSource = {
      kind: 'canonical-item',
      indices: expectArray(record, appearance.fence, Uint32Array, 'appearance fence'),
      sourceIndices,
      ...(appearance.corners !== undefined
        ? { cornerIndices: expectArray(record, appearance.corners, Uint32Array, 'corner mapping') } : {}),
    };
  }
  if (record.bitmapTextureId !== undefined) {
    const bitmap = context.bitmap(record.bitmapTextureId);
    if (!bitmap) throw new Error(`Texture image ${record.bitmapTextureId} is no longer available`);
    mesh.textureBitmap = bitmap;
  }
  return mesh;
}

/** Decoded bytes a record will occupy, sources excluded (they are shared). */
export function recordArrayBytes(record: MeshRecord): number {
  let bytes = 0;
  for (const array of record.arrays) bytes += array.byteLength;
  return bytes;
}
