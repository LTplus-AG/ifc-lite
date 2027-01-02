/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Runs in the packed app. Observe the real uploads before the renderer can
// consume or mutate the buffers. Keep indexed vertices only.
import { GeometryProcessor, decodeInstancedShard } from '@ifc-lite/geometry';
import { Renderer } from '@ifc-lite/renderer';

export const result = { parts: [], batches: [], origins: 0, types: [], drawCalls: 0 };
let uploaded, target;
const firstUpload = new Promise(resolve => { uploaded = resolve; });

// The quickstart starts main() without awaiting it. Wait for its upload and
// the queue, without forcing a frame that the example itself never requested.
export async function finish() {
  await firstUpload;
  await target.getGPUDevice().queue.onSubmittedWorkDone();
  return result;
}

// Streaming can draw provisional frames before fitting the final bounds.
// Those frames do not show the camera position the example ends with.
const fit = Renderer.prototype.fitToView;
Renderer.prototype.fitToView = function (...args) {
  const value = fit.apply(this, args);
  if (this === target) result.drawCalls = 0;
  return value;
};

const render = Renderer.prototype.renderWithResult;
Renderer.prototype.renderWithResult = function (...args) {
  const submitted = render.apply(this, args);
  if (submitted && this === target) result.drawCalls += this.getFrameStats()?.drawCalls ?? 0;
  return submitted;
};

function part(mesh, id = mesh.expressId, transform) {
  const { indices, positions, origin = [0, 0, 0] } = mesh;
  if (!indices.length || indices.length % 3) throw new Error(`#${id}: invalid triangles`);
  const corners = new Map();
  for (const index of indices) {
    const x = positions[3 * index] + origin[0];
    const y = positions[3 * index + 1] + origin[1];
    const z = positions[3 * index + 2] + origin[2];
    // Shard templates and row-major transforms are still in IFC Z-up.
    const row = i => transform[i] * x + transform[i + 1] * y + transform[i + 2] * z + transform[i + 3];
    const point = transform ? [row(0), row(8), -row(4)] : [x, y, z];
    if (!point.every(Number.isFinite)) throw new Error(`#${id}: invalid vertex`);
    corners.set(point.join(','), point);
  }
  const type = mesh.geometryClass === 1 || mesh.geometryClass === 2;
  return { id, type, triangles: indices.length / 3, corners: [...corners.values()] };
}

for (const method of ['loadGeometry', 'addMeshes']) {
  const original = Renderer.prototype[method];
  Renderer.prototype[method] = function (input, ...args) {
    for (const mesh of Array.isArray(input) ? input : input.meshes) {
      result.parts.push(part(mesh));
      if (mesh.origin?.some(value => value !== 0)) result.origins++;
    }
    const outcome = original.call(this, input, ...args);
    if (!outcome.ok) throw outcome.error ?? new Error(outcome.reason);
    target = this;
    result.drawCalls = 0; // A frame before the final upload does not count.
    uploaded();
    return outcome;
  };
}

for (const method of ['processAdaptive', 'processStreaming']) {
  const original = GeometryProcessor.prototype[method];
  GeometryProcessor.prototype[method] = async function* (...args) {
    for await (const event of original.apply(this, args)) {
      if (event.type === 'batch') {
        for (const m of event.meshes) {
          if (m.geometryClass === 1 || m.geometryClass === 2) result.types.push([m.expressId, m.geometryClass]);
        }
      }
      if (event.type === 'batch' && event.instancedShards?.length) {
        const batch = [];
        for (const payload of event.instancedShards) {
          const { instances, templates } = decodeInstancedShard(payload);
          for (const inst of instances) {
            batch.push(part(templates[inst.templateIndex], inst.entityId, inst.transform));
          }
        }
        if (batch.length) result.batches.push(batch);
      }
      if (event.type === 'complete') {
        const { originShift: s, wasmRtcOffset: r } = event.coordinateInfo;
        result.shift = [s.x + (r?.x ?? 0), s.y + (r?.z ?? 0), s.z - (r?.y ?? 0)];
      }
      yield event;
    }
  };
}
