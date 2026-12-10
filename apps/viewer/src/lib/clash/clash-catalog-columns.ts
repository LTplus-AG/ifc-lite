/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Growable columnar typed-array builder for {@link ClashCatalog}.
 * Writes flat and instanced catalog entries directly into packed typed arrays
 * with zero per-element or per-instance wrapper objects.
 */

import type { FlatPartRef } from './clash-catalog-geom';

export class CatalogColumnBuilder {
  count = 0;
  private cap = 1024;
  modelIdx = new Uint16Array(1024);
  keys: string[] = [];
  refs = new Int32Array(1024);
  localRefs = new Int32Array(1024);
  tags: string[] = [];
  names: (string | undefined)[] = [];
  aabbs = new Float64Array(1024 * 6);
  aabbIsExact = new Uint8Array(1024);
  approxTris = new Uint32Array(1024);
  kind = new Uint8Array(1024);
  flatParts: (FlatPartRef[] | undefined)[] = [];
  instSlotOfElem = new Int32Array(1024);

  instCount = 0;
  private instCap = 1024;
  instProtoIds = new Uint32Array(1024);
  instMat3 = new Float32Array(1024 * 9);
  instOrigins = new Float64Array(1024 * 3);

  private ensureElem(): void {
    if (this.count < this.cap) return;
    const next = this.cap * 2;
    const growU16 = (a: Uint16Array) => { const b = new Uint16Array(next); b.set(a); return b; };
    const growI32 = (a: Int32Array) => { const b = new Int32Array(next); b.set(a); return b; };
    const growU32 = (a: Uint32Array) => { const b = new Uint32Array(next); b.set(a); return b; };
    const growU8 = (a: Uint8Array) => { const b = new Uint8Array(next); b.set(a); return b; };
    const nextAabbs = new Float64Array(next * 6); nextAabbs.set(this.aabbs);
    this.modelIdx = growU16(this.modelIdx);
    this.refs = growI32(this.refs);
    this.localRefs = growI32(this.localRefs);
    this.aabbs = nextAabbs;
    this.aabbIsExact = growU8(this.aabbIsExact);
    this.approxTris = growU32(this.approxTris);
    this.kind = growU8(this.kind);
    this.instSlotOfElem = growI32(this.instSlotOfElem);
    this.cap = next;
  }

  private ensureInst(): void {
    if (this.instCount < this.instCap) return;
    const next = this.instCap * 2;
    const nextP = new Uint32Array(next); nextP.set(this.instProtoIds);
    const nextM = new Float32Array(next * 9); nextM.set(this.instMat3);
    const nextO = new Float64Array(next * 3); nextO.set(this.instOrigins);
    this.instProtoIds = nextP; this.instMat3 = nextM; this.instOrigins = nextO;
    this.instCap = next;
  }

  pushFlat(
    modelSlot: number, key: string, ref: number, localRef: number, tag: string,
    name: string | undefined, box: Float64Array, exact: boolean, tris: number, parts: FlatPartRef[],
  ): void {
    this.ensureElem();
    const i = this.count++;
    this.modelIdx[i] = modelSlot; this.keys.push(key); this.refs[i] = ref; this.localRefs[i] = localRef;
    this.tags.push(tag); this.names.push(name);
    const o = i * 6;
    for (let k = 0; k < 6; k += 1) this.aabbs[o + k] = box[k];
    this.aabbIsExact[i] = exact ? 1 : 0; this.approxTris[i] = tris; this.kind[i] = 0;
    this.flatParts.push(parts); this.instSlotOfElem[i] = -1;
  }

  pushInstanced(
    modelSlot: number, key: string, ref: number, localRef: number, tag: string,
    name: string | undefined, box: Float64Array, exact: boolean, tris: number,
    protoId: number, mat3: readonly number[], origin: readonly [number, number, number],
  ): void {
    this.ensureElem();
    this.ensureInst();
    const i = this.count++;
    const s = this.instCount++;
    this.modelIdx[i] = modelSlot; this.keys.push(key); this.refs[i] = ref; this.localRefs[i] = localRef;
    this.tags.push(tag); this.names.push(name);
    const o = i * 6;
    for (let k = 0; k < 6; k += 1) this.aabbs[o + k] = box[k];
    this.aabbIsExact[i] = exact ? 1 : 0; this.approxTris[i] = tris; this.kind[i] = 1;
    this.flatParts.push(undefined); this.instSlotOfElem[i] = s;
    this.instProtoIds[s] = protoId;
    const mo = s * 9;
    for (let k = 0; k < 9; k += 1) this.instMat3[mo + k] = mat3[k];
    const oo = s * 3;
    this.instOrigins[oo] = origin[0]; this.instOrigins[oo + 1] = origin[1]; this.instOrigins[oo + 2] = origin[2];
  }
}
