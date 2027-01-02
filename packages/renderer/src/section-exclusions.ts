/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PickClipState } from './pick-types.js';
import { entityVisibilityWgsl } from './entity-visibility-table.js';
import { entityHighlightWgsl } from './entity-highlight-table.js';
import { ConfirmedStorageBuffer } from './confirmed-storage-buffer.js';

/** All section planes are exempted together; the crop box remains independent (#8015). */
export function entityClip(clip: PickClipState | null | undefined, id: number): PickClipState | null | undefined {
  return clip?.sectionExcludedIds?.has(id) ? { clipBox: clip.clipBox } : clip;
}

/** Sorted full scene ids: count followed by keys. No 24-bit aliasing across models. */
export function sectionExclusionImage(ids?: ReadonlySet<number> | null): Uint32Array {
  const keys = [...(ids ?? [])].filter(id => Number.isInteger(id) && id >= 0 && id < 0xFFFFFFFF).sort((a, b) => a - b);
  const image = new Uint32Array(keys.length + 1);
  image[0] = keys.length; image.set(keys, 1);
  return image;
}

// One group per device submission, shared by colour, masks, shadow and picking:
// binding 0 the section exclusions, binding 1 the hide/isolate table
// (entity-visibility-table.ts, #10264 S2), binding 2 the highlighted entities
// (entity-highlight-table.ts, #10264 S3). Owners retain/release it; mask
// passes borrow it while the renderer is alive.
const tables = new WeakMap<GPUDevice, SectionExclusions>();
export function sectionExclusions(device: GPUDevice): SectionExclusions {
  let table = tables.get(device);
  if (!table) { table = new SectionExclusions(device); tables.set(device, table); }
  return table;
}
const SECTION_EXCLUSIONS_GROUP = 3;
const INITIAL_TABLE_BYTES = 64 * 1024;

// WebGPU before gpuweb#4946 (Nov 2024) still requires a bind group at every
// slot of a pipeline layout, even an empty one; current Dawn treats empty
// layouts as holes. Padded slots are therefore always bound explicitly (#9060).
const empties = new WeakMap<GPUDevice, { layout: GPUBindGroupLayout; group: GPUBindGroup }>();
function empty(device: GPUDevice): { layout: GPUBindGroupLayout; group: GPUBindGroup } {
  let entry = empties.get(device);
  if (!entry) {
    const layout = device.createBindGroupLayout({ label: 'empty-padding-bgl', entries: [] });
    entry = { layout, group: device.createBindGroup({ label: 'empty-padding', layout, entries: [] }) };
    empties.set(device, entry);
  }
  return entry;
}
export const emptyBindGroupLayout = (device: GPUDevice): GPUBindGroupLayout => empty(device).layout;
export const emptyBindGroup = (device: GPUDevice): GPUBindGroup => empty(device).group;

export function withSectionExclusions(device: GPUDevice, layouts: GPUBindGroupLayout[]): GPUBindGroupLayout[] {
  for (let slot = 0; slot < SECTION_EXCLUSIONS_GROUP; slot++) layouts[slot] ??= emptyBindGroupLayout(device);
  return [...layouts, sectionExclusions(device).layout];
}

/**
 * Bind the exclusion table at group 3 and an empty group at every slot from
 * `firstPadded` up to it: the slots `withSectionExclusions` padded for this
 * pipeline. Slots below `firstPadded` are the caller's own groups.
 */
export function bindSectionExclusions(pass: GPUBindingCommandsMixin, device: GPUDevice, firstPadded = SECTION_EXCLUSIONS_GROUP): void {
  for (let slot = firstPadded; slot < SECTION_EXCLUSIONS_GROUP; slot++) pass.setBindGroup(slot, emptyBindGroup(device));
  pass.setBindGroup(SECTION_EXCLUSIONS_GROUP, sectionExclusions(device).bindGroup);
}
class SectionExclusions {
  readonly layout: GPUBindGroupLayout;
  buffer: GPUBuffer;
  bindGroup: GPUBindGroup;
  private readonly visibilityTable: ConfirmedStorageBuffer;
  private readonly highlightTable: ConfirmedStorageBuffer;
  /** The entity layers' own hide/isolate images (entity-layers.ts, #14772), made on first use. */
  private layerTable: ConfirmedStorageBuffer | null = null;
  private layerImage: Uint32Array | null = null;
  private readonly layerGroups = new Map<number, GPUBindGroup>();
  private snapshot = new Set<number>();
  private owners = 0;
  private bytes = 4;
  private released = false;
  private readonly limit: number;
  constructor(private device: GPUDevice) {
    const storage = (binding: number): GPUBindGroupLayoutEntry => ({ binding, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } });
    this.layout = device.createBindGroupLayout({ entries: [storage(0), storage(1), storage(2)] });
    this.limit = Math.min(device.limits?.maxStorageBufferBindingSize ?? 134217728, device.limits?.maxBufferSize ?? 268435456);
    this.buffer = this.allocate('section-excluded-ids', 4);
    const cap = this.limit - this.limit % 4;
    const rebind = () => this.rebind();
    const released = () => this.released;
    // Room for ~16k ids up front in each table: a larger one only becomes
    // usable a frame later (ConfirmedStorageBuffer), so ordinary sets never wait.
    this.visibilityTable = new ConfirmedStorageBuffer(device, 'entity-visibility', INITIAL_TABLE_BYTES, cap, rebind, released); // zeroed = nothing hidden
    this.highlightTable = new ConfirmedStorageBuffer(device, 'entity-highlight', INITIAL_TABLE_BYTES, cap, rebind, released); // zeroed = nothing highlighted
    this.bindGroup = this.bind();
  }
  /** The bound hide/isolate table. */
  get visibility(): GPUBuffer { return this.visibilityTable.buffer; }
  /** The bound highlighted-entity table (entity-highlight-table.ts, #10264 S3). */
  get highlight(): GPUBuffer { return this.highlightTable.buffer; }
  retain(): void { this.owners++; }
  release(): void {
    if (--this.owners === 0) {
      this.released = true; this.buffer.destroy(); this.visibilityTable.destroy(); this.highlightTable.destroy(); this.layerTable?.destroy(); tables.delete(this.device);
    }
  }
  private allocate(label: string, size: number): GPUBuffer {
    return this.device.createBuffer({ label, size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  }
  /** After a shared buffer was replaced: the groups made with the old one are dead. */
  private rebind(): void { this.layerGroups.clear(); this.bindGroup = this.bind(); }
  private bind(visibility: GPUBufferBinding = { buffer: this.visibility }): GPUBindGroup {
    return this.device.createBindGroup({ layout: this.layout, entries: [
      { binding: 0, resource: { buffer: this.buffer } }, { binding: 1, resource: visibility },
      { binding: 2, resource: { buffer: this.highlight } },
    ] });
  }
  update(ids?: ReadonlySet<number> | null): void {
    if (this.snapshot.size === (ids?.size ?? 0)) {
      let same = true;
      for (const id of this.snapshot) {
        if (!ids!.has(id)) { same = false; break; }
      }
      if (same) return;
    }
    const image = sectionExclusionImage(ids);
    if (image.byteLength > this.limit) throw new RangeError('Section exclusions exceed the GPU storage buffer limit');
    if (image.byteLength > this.bytes) {
      this.buffer.destroy(); this.bytes = image.byteLength;
      this.buffer = this.allocate('section-excluded-ids', this.bytes); this.rebind();
    }
    this.device.queue.writeBuffer(this.buffer, 0, image);
    this.snapshot = new Set(ids);
  }
  /**
   * Make `image` (`entityVisibilityImage`) the hide/isolate table the next
   * submission reads. False, leaving the bound table unchanged, when it
   * cannot be held (see `ConfirmedStorageBuffer.write`); the caller must then
   * not draw anything that relies on the table, rather than draw hidden geometry.
   */
  writeVisibility(image: Uint32Array): boolean { return this.visibilityTable.write(image); }
  /** Settles true once a larger visibility table is bound, false when WebGPU rejected it; null when none is pending. */
  get visibilityPending(): Promise<boolean> | null { return this.visibilityTable.pending; }
  /**
   * Make `image` (`entityHighlightImage`) the highlighted-entity table. False
   * when it cannot be held; the caller then highlights without the table.
   */
  writeHighlight(image: Uint32Array): boolean { return this.highlightTable.write(image); }
  /** As {@link visibilityPending}, for the highlight table. */
  get highlightPending(): Promise<boolean> | null { return this.highlightTable.pending; }
  /** Make `image` the entity layers' tables. False when it cannot be held; the caller then draws without layers. */
  writeLayers(image: Uint32Array): boolean {
    this.layerTable ??= new ConfirmedStorageBuffer(this.device, 'entity-layers', INITIAL_TABLE_BYTES, this.limit - this.limit % 4,
      () => this.layerGroups.clear(), () => this.released);
    if (!this.layerTable.write(image)) return false;
    if (image !== this.layerImage) { this.layerGroups.clear(); this.layerImage = image; }
    return true;
  }
  /** As {@link visibilityPending}, for the layer tables. */
  get layersPending(): Promise<boolean> | null { return this.layerTable?.pending ?? null; }
  /** No layer is left: keep only the GPU buffer, for the next ones. */
  clearLayers(): void { this.layerGroups.clear(); this.layerImage = null; this.layerTable?.forget(); }
  /** The shared group with the layer table at `offset` (bytes) in place of the hide/isolate table: the shaders stay as they are. */
  layerBindGroup({ offset, size }: { offset: number; size: number }): GPUBindGroup {
    let group = this.layerGroups.get(offset);
    if (!group) {
      group = this.bind({ buffer: this.layerTable!.buffer, offset, size });
      this.layerGroups.set(offset, group);
    }
    return group;
  }
}

/** Binary search is bounded by log2(count); the empty default reads just the count. */
export const sectionExclusionsWgsl = `
@group(3) @binding(0) var<storage, read> sectionExcludedIds: array<u32>;
@group(3) @binding(1) var<storage, read> entityVisibility: array<u32>;
@group(3) @binding(2) var<storage, read> entityHighlight: array<u32>;
${entityVisibilityWgsl}
${entityHighlightWgsl}
// Scene colour buckets are partitioned by 2^24 ID page. Reject an invalid anchor.
fn sectionEntityFromLane(anchor: u32, lane: u32) -> u32 {
  return select(anchor + ((lane - anchor) & 0x00FFFFFFu), 0xFFFFFFFFu, anchor == 0xFFFFFFFFu);
}
fn sectionExcluded(id: u32) -> bool {
  var lo = 0u;
  var hi = sectionExcludedIds[0];
  while (lo < hi) {
    let mid = lo + (hi - lo) / 2u;
    let key = sectionExcludedIds[mid + 1u];
    if (key == id) { return true; }
    if (key < id) { lo = mid + 1u; } else { hi = mid; }
  }
  return false;
}
`;
