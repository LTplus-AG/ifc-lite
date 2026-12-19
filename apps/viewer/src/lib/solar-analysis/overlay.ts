/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ExternalTileEncodeInput, ExternalTileLayer, Renderer } from '@ifc-lite/renderer/core';
import { colour } from './metrics';
import { BOX_MAX_WORD, BOX_MIN_WORD, CLIP_FLAGS_WORD, FACE_WORDS, FRAME_WORDS, MAX_PLANES, overlayShader } from './overlay-shader';
import type { ModulePlacement, Study, Surface } from './types';

type Draw = { face: Surface; first: number; count: number };
const noDraw = { drawCalls: 0, triangles: 0 };

export function prepareOverlay(study: Study, range: [number, number], panels: boolean) {
  const placements = new Map<string, ModulePlacement[]>();
  if (panels) {
    for (const panel of study.placements) {
      const list = placements.get(panel.key);
      if (list) list.push(panel);
      else placements.set(panel.key, [panel]);
    }
  }

  const surfaces = study.faces.filter(face => face.values[study.metric] || placements.has(face.key));
  const vertexCount = surfaces.reduce((sum, face) =>
    sum + (face.values[study.metric] ? face.triangles.length / 2 : 0) + (placements.get(face.key)?.length ?? 0) * 6, 0);
  const cellCount = surfaces.reduce((sum, face) => sum + (face.values[study.metric] ? face.nx * face.ny : 0), 0);
  const vertices = new Float32Array(vertexCount * 3);
  const cells = new Uint32Array(Math.max(1, cellCount));
  const faceData = new Float32Array(Math.max(1, surfaces.length) * FACE_WORDS);
  const faceFlags = new Uint32Array(faceData.buffer);
  const draws: Draw[] = [];
  let vertex = 0, cell = 0;
  function point(x: number, y: number, lift: number) {
    vertices[vertex++] = x;
    vertices[vertex++] = y;
    vertices[vertex++] = lift;
  }
  for (const face of surfaces) {
    const base = draws.length * FACE_WORDS;
    const first = vertex / 3;
    faceData.set(face.u, base + 4);
    faceData[base + 7] = face.cellSize ?? study.options.step;
    faceData.set(face.v, base + 8);
    faceData.set(face.normal, base + 12);
    faceFlags[base + 16] = cell;
    faceFlags[base + 17] = face.nx;
    faceFlags[base + 18] = face.ny;

    const values = face.values[study.metric];
    if (values) {
      for (let i = 0; i < face.nx * face.ny; i++, cell++) {
        if (face.areas[i] > 0 && Number.isFinite(values[i])) {
          const [r, g, b] = colour(values[i], range);
          cells[cell] = (255 << 24) | (b << 16) | (g << 8) | r;
        }
      }
      for (let i = 0; i < face.triangles.length; i += 2) {
        point(face.triangles[i], face.triangles[i + 1], 0.001);
      }
    }
    for (const { x, y, width, height } of placements.get(face.key) ?? []) {
      const right = x + width, top = y + height;
      point(x, y, 0.012);
      point(right, y, 0.012);
      point(right, top, 0.012);
      point(x, y, 0.012);
      point(right, top, 0.012);
      point(x, top, 0.012);
    }
    draws.push({ face, first, count: vertex / 3 - first });
  }
  return { vertices, cells, faceData, faceFlags, draws };
}

// Later transparent draws load the multisampled scene even after a resolve.
export function overlayColourAttachment<T>(view: T, resolveTarget?: T) {
  return { view, resolveTarget, loadOp: 'load', storeOp: 'store' } as const;
}

function createLayer(device: GPUDevice, study: Study, range: [number, number], panels: boolean): ExternalTileLayer {
  const { vertices, cells, faceData, faceFlags, draws } = prepareOverlay(study, range, panels);
  const frameData = new Float32Array(FRAME_WORDS);
  const frameFlags = new Uint32Array(frameData.buffer);
  const buffers: GPUBuffer[] = [];
  const pipelines = new Map<string, { pipeline: GPURenderPipeline; bindings: GPUBindGroup }>();
  let destroyed = false;
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    for (const buffer of buffers) buffer.destroy();
    buffers.length = 0;
    pipelines.clear();
  }
  function makeBuffer(label: string, usage: GPUBufferUsageFlags, data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>) {
    const size = Math.max(4, data.byteLength);
    if (size > device.limits.maxBufferSize ||
        (usage === GPUBufferUsage.STORAGE && size > device.limits.maxStorageBufferBindingSize)) {
      throw new RangeError('The solar overlay exceeds the WebGPU buffer limit.');
    }
    const buffer = device.createBuffer({ label, usage: usage | GPUBufferUsage.COPY_DST, size });
    buffers.push(buffer);
    if (data.length) device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  }

  try {
    const vertexBuffer = makeBuffer('Solar UV triangles', GPUBufferUsage.VERTEX, vertices);
    const frameBuffer = makeBuffer('Solar overlay frame', GPUBufferUsage.UNIFORM, frameData);
    const facesBuffer = makeBuffer('Solar face frames', GPUBufferUsage.STORAGE, faceData);
    const cellsBuffer = makeBuffer('Solar cell colours', GPUBufferUsage.STORAGE, cells);
    const module = device.createShaderModule({ label: 'Solar overlay', code: overlayShader });

    const pipelineFor = ({ colorFormat, depthFormat, sampleCount }: ExternalTileEncodeInput) => {
      const key = `${colorFormat}:${depthFormat}:${sampleCount}`;
      const existing = pipelines.get(key);
      if (existing) return existing;
      const pipeline = device.createRenderPipeline({
        label: 'Solar overlay',
        layout: 'auto',
        vertex: { module, entryPoint: 'vertex', buffers: [{
          arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
        }] },
        fragment: { module, entryPoint: 'fragment', targets: [{ format: colorFormat }],
          constants: { linearTarget: Number(colorFormat === 'rgba16float' || colorFormat.endsWith('-srgb')) } },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: 'greater-equal', depthBias: 2 },
        multisample: { count: sampleCount },
      });
      const bindings = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: frameBuffer } },
          { binding: 1, resource: { buffer: facesBuffer } },
          { binding: 2, resource: { buffer: cellsBuffer } },
        ],
      });
      const state = { pipeline, bindings };
      pipelines.set(key, state);
      return state;
    };

    const encode = (input: ExternalTileEncodeInput) => {
      if (destroyed || input.device !== device || input.stage === 'transparent') return noDraw;
      const { frame, clip, hiddenIds, isolatedIds } = input;
      const visible: number[] = [];
      const eye = frame.getCameraWorld();
      for (const [index, { face, count }] of draws.entries()) {
        if (!count || hiddenIds?.has(face.id) || (isolatedIds && !isolatedIds.has(face.id))) continue;
        const base = index * FACE_WORDS;
        for (let axis = 0; axis < 3; axis++) faceData[base + axis] = face.origin[axis] - eye[axis];
        faceFlags[base + 19] = Number(clip?.sectionExcludedIds?.has(face.id) ?? false);
        visible.push(index);
      }
      if (!visible.length) return noDraw;

      frameData.set(frame.getViewProjection().m);
      const planes = clip?.sectionPlane
        ? [clip.sectionPlane, ...(clip.extraPlanes ?? [])] : clip?.extraPlanes ?? [];
      const planeCount = Math.min(planes.length, MAX_PLANES);
      for (let i = 0; i < planeCount; i++) {
        const { normal, distance, flipped } = planes[i];
        const sign = flipped ? -1 : 1;
        const offset = 16 + i * 4;
        for (let axis = 0; axis < 3; axis++) frameData[offset + axis] = normal[axis] * sign;
        frameData[offset + 3] = sign * (normal[0] * eye[0] + normal[1] * eye[1] + normal[2] * eye[2] - distance);
      }
      frameFlags[CLIP_FLAGS_WORD] = planeCount;
      frameFlags[CLIP_FLAGS_WORD + 1] = Number(clip?.clipBox?.enabled ?? false);
      if (clip?.clipBox?.enabled) {
        for (let axis = 0; axis < 3; axis++) {
          frameData[BOX_MIN_WORD + axis] = clip.clipBox.min[axis] - eye[axis];
          frameData[BOX_MAX_WORD + axis] = clip.clipBox.max[axis] - eye[axis];
        }
      }
      device.queue.writeBuffer(frameBuffer, 0, frameData);
      device.queue.writeBuffer(facesBuffer, 0, faceData);

      const { pipeline, bindings } = pipelineFor(input);
      const pass = input.encoder.beginRenderPass({
        label: 'Solar overlay',
        colorAttachments: [overlayColourAttachment(input.colorView, input.resolveTarget)],
        depthStencilAttachment: {
          view: input.depthView, depthLoadOp: 'load', depthStoreOp: 'store',
          ...(input.depthFormat.includes('stencil') ? { stencilLoadOp: 'load', stencilStoreOp: 'store' } : {}),
        },
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindings);
      pass.setVertexBuffer(0, vertexBuffer);
      let triangles = 0;
      for (const index of visible) {
        const { count, first } = draws[index];
        pass.draw(count, 1, first, index);
        triangles += count / 3;
      }
      pass.end();
      return { drawCalls: visible.length, triangles, resolved: Boolean(input.resolveTarget) };
    };

    return {
      supportsStageSplit: true,
      encode,
      pick: async () => null,
      getResidentGpuBytes: () => buffers.reduce((sum, buffer) => sum + buffer.size, 0),
      getTriangleCount: () => destroyed ? 0 : vertices.length / 9,
      destroy,
    };
  } catch (error) {
    destroy();
    throw error;
  }
}

export function attachOverlay(renderer: Renderer, study: Study, range: [number, number], panels: boolean): () => void {
  if (renderer.getExternalTileLayer()) throw new Error('The renderer already has an external layer.');
  // The setter exits temporary live rendering. Check the parked SDR pipeline
  // first since Renderer does not expose a public live-mode query.
  if (renderer['parkedPipeline']) throw new Error('Exit live rendering before showing the solar overlay.');
  const device = renderer.getGPUDevice();
  if (!device) throw new Error('The solar overlay requires a ready WebGPU renderer.');
  const layer = createLayer(device, study, range, panels);
  try {
    renderer.setExternalTileLayer(layer);
  } catch (error) {
    layer.destroy();
    throw error;
  }
  return () => {
    if (renderer.getExternalTileLayer() === layer) renderer.setExternalTileLayer(null);
  };
}
