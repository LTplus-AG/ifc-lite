/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { INSTANCE_STRIDE_BYTES } from './instanced-render.js';
import type { InstancedTemplateCpu, InstancedTemplateGPU } from './scene-instance-types.js';
import type { ModelTranslations } from './model-translation.js';
import type { SceneEntityLayer } from './scene-entity-layer.js';

/**
 * One synchronous edit, including the viewer's writes to unrendered pieces.
 * On failure the caller keeps the delta queued. Restore the original numbers
 * exactly (subtracting a rounded delta is lossy). Texture and instance uploads
 * are absolute overwrites on retry. GPU-only span moves are additive, so submit
 * them together, last, once all other work has succeeded.
 */
export class EntityMove {
  private readonly copies = new Map<Float32Array, Float32Array>();
  private readonly templates = new Set<InstancedTemplateGPU>();
  private readonly undo: (() => void)[] = [];
  private readonly commands: GPUCommandBuffer[] = [];
  private readonly uniforms: GPUBuffer[] = [];
  private queue?: GPUQueue;

  private save(array: Float32Array): void {
    if (!this.copies.has(array)) this.copies.set(array, array.slice());
  }

  readonly saveMesh = (mesh: MeshData, rotates: boolean) => {
    this.save(mesh.positions);
    if (rotates && mesh.normals) this.save(mesh.normals);
  };

  onFailure(restore: () => void): void { this.undo.push(restore); }

  saveBounds(scene: SceneEntityLayer, id: number): void {
    const box = scene.boundingBoxes.get(id), unfolded = scene.flatBoundsUnfolded.has(id);
    this.onFailure(() => {
      if (box) scene.boundingBoxes.set(id, box); else scene.boundingBoxes.delete(id);
      if (unfolded) scene.flatBoundsUnfolded.add(id); else scene.flatBoundsUnfolded.delete(id);
    });
  }

  saveInstance(cpu: InstancedTemplateCpu, gpu: InstancedTemplateGPU | undefined, byte: number): void {
    const view = new DataView(cpu.instanceData), at = byte / INSTANCE_STRIDE_BYTES * 3;
    const x = view.getFloat32(byte + 48, true), y = view.getFloat32(byte + 52, true), z = view.getFloat32(byte + 56, true);
    const anchors = cpu.canonicalAnchors, matrix = cpu.canonicalMatrixTranslations;
    const ax = anchors[at], ay = anchors[at + 1], az = anchors[at + 2];
    const mx = matrix[at], my = matrix[at + 1], mz = matrix[at + 2];
    this.onFailure(() => {
      view.setFloat32(byte + 48, x, true);
      view.setFloat32(byte + 52, y, true);
      view.setFloat32(byte + 56, z, true);
      anchors[at] = ax; anchors[at + 1] = ay; anchors[at + 2] = az;
      matrix[at] = mx; matrix[at + 1] = my; matrix[at + 2] = mz;
    });
    if (!gpu || this.templates.has(gpu)) return;
    this.templates.add(gpu);
    const bounds = gpu.bounds, radius = gpu.maxOccRadius;
    this.onFailure(() => { gpu.bounds = bounds; gpu.maxOccRadius = radius; });
    if (bounds) gpu.bounds = { min: [...bounds.min], max: [...bounds.max] };
  }

  stage(queue: GPUQueue, command: GPUCommandBuffer, uniforms: GPUBuffer[]): void {
    if (this.queue && this.queue !== queue) throw new Error('An entity move cannot span GPU devices');
    this.queue = queue;
    this.commands.push(command);
    for (const buffer of uniforms) this.uniforms.push(buffer);
  }

  run<T>(apply: () => T): T {
    try {
      const result = apply();
      this.queue?.submit(this.commands);
      return result;
    } catch (error) {
      for (const [target, copy] of this.copies) target.set(copy);
      for (let i = this.undo.length - 1; i >= 0; i--) this.undo[i]();
      throw error;
    } finally {
      for (const buffer of this.uniforms) buffer.destroy();
    }
  }
}

/** Bulk, single-entity and instance-only calls nested in one move share its rollback. */
export function runEntityMove<T>(owner: ModelTranslations, apply: (move: EntityMove) => T): T {
  if (owner.edit) return apply(owner.edit);
  const move = new EntityMove();
  owner.edit = move;
  try { return move.run(() => apply(move)); }
  finally { owner.edit = undefined; }
}
