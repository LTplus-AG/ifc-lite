/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  GpuTessellator, checkMeshEquivalence, measurePackedGpuMesh, GPU_VERTEX_WORDS,
  packParametricExtrusions, packArbitraryExtrusions, packSweptDisks,
  packRevolvedSolids, packSurfaceCurveSweeps,
  extrusionFastWgsl, extrusionParametricWgsl, extrusionArbitrarySmallWgsl,
  extrusionArbitraryWgsl, sweptDiskWgsl, revolvedWgsl, surfaceCurveSweepWgsl,
  type Affine3x4, type CpuReferenceMetrics, type GpuDispatchHandle,
  type SurfaceCurveSweepInput,
} from '../../../packages/renderer/src/gpu-tessellation/index.js';

type Point = [number, number, number];
type Reference = {
  bbox_min: Point; bbox_max: Point; signed_volume: number; open_edges: number;
  non_manifold_edges: number; outward_normal_ratio: number; vertex_count: number;
  triangle_count: number; cpu_eval_ns: number;
};
type Region = { outer: number[]; holes: number[][]; skip_caps: boolean; smooth_radial: boolean };
type Run = { points: number[]; u_axes?: number[]; v_axes?: number[]; closed: boolean };
type Item = { entity_id: number; transform: Affine3x4; cpu: Reference } & (
  | { type: 'ParametricExtrusion'; profile_name: string; kind: number; params: number[]; depth: number }
  | { type: 'ArbitraryExtrusion'; profile_name: string; regions: Region[]; depth: number }
  | { type: 'SweptDisk'; runs: Run[]; radius: number; inner_radius: number; segments: number }
  | { type: 'Revolved'; regions: Region[]; axis_location: Point; axis_direction: Point;
      angle: number; full_circle: boolean; segments: number }
  | { type: 'SurfaceSweep'; regions: Region[]; points: number[]; tangents?: number[]; up?: Point;
      roll_mode: SurfaceCurveSweepInput['rollMode']; roll_vector?: Point; roll_normals?: number[] }
);
type Row = { model: string; modelSize: number; item: Item };
type Verdict = { className: string; model: string; id: number; profile?: string; reasons: string[]; cpuNs: number };

function reference(cpu: Reference): CpuReferenceMetrics {
  return {
    bboxMin: cpu.bbox_min, bboxMax: cpu.bbox_max, signedVolume: cpu.signed_volume,
    openEdges: cpu.open_edges, nonManifoldEdges: cpu.non_manifold_edges,
    outwardNormalRatio: cpu.outward_normal_ratio, vertexCount: cpu.vertex_count,
    triangleCount: cpu.triangle_count,
  };
}

function group<T extends Item['type']>(rows: Row[], type: T) {
  return rows.flatMap(row => row.item.type === type
    ? [{ ...row, item: row.item as Extract<Item, { type: T }> }] : []);
}

function describe(row: Row, reasons: string[]): Verdict {
  const { item } = row;
  const className = {
    ParametricExtrusion: 'IfcExtrudedAreaSolid', ArbitraryExtrusion: 'IfcExtrudedAreaSolid',
    SweptDisk: 'IfcSweptDiskSolid', Revolved: 'IfcRevolvedAreaSolid',
    SurfaceSweep: 'IfcSurfaceCurveSweptAreaSolid',
  }[item.type];
  return { className, model: row.model, id: item.entity_id,
    profile: 'profile_name' in item ? item.profile_name : undefined, reasons, cpuNs: item.cpu.cpu_eval_ns };
}

function common({ entity_id, transform }: Item) {
  return { entityId: entity_id, transform };
}

export async function createOracle(measureGpuTime: boolean) {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw new Error('No WebGPU adapter');
  const device = await adapter.requestDevice({
    requiredFeatures: measureGpuTime && adapter.features.has('timestamp-query') ? ['timestamp-query'] : [],
  });
  const tessellator = new GpuTessellator(device);

  async function checkShaders() {
    const shaders = { extrusionFastWgsl, extrusionParametricWgsl, extrusionArbitrarySmallWgsl,
      extrusionArbitraryWgsl, sweptDiskWgsl, revolvedWgsl, surfaceCurveSweepWgsl };
    const entries = Object.entries(shaders);
    for (const [label, code] of entries) {
      const module = device.createShaderModule({ label, code });
      const info = await module.getCompilationInfo();
      const errors = info.messages.filter(message => message.type === 'error');
      if (errors.length) throw new Error(label + ': ' + errors.map(error => error.message).join('\n'));
      for (const entryPoint of label === 'sweptDiskWgsl' ? ['buildFrames', 'tessellateTube'] : ['main']) {
        await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } });
      }
    }
    return entries.length;
  }

  async function check(rows: Row[]) {
    const verdicts: Verdict[] = [];
    const batches: { className: string; items: number; gpuMs: number | null; readbackMs: number; packAndSubmitMs: number }[] = [];
    const options = { measureGpuTime };

    async function compare(inputs: Row[], dispatch: () => GpuDispatchHandle) {
      if (!inputs.length) return;
      device.pushErrorScope('validation');
      let handle: GpuDispatchHandle | undefined;
      let scopeError: GPUError | null = null;
      const started = performance.now();
      try {
        handle = dispatch();
        const submitted = performance.now();
        const { result, fallbackBuffer, gpuTimePromise } = handle;
        const buffers = await tessellator.readback(result, fallbackBuffer, gpuTimePromise);
        batches.push({ className: describe(inputs[0]!, []).className, items: inputs.length,
          gpuMs: buffers.gpuTimeMs, packAndSubmitMs: submitted - started,
          readbackMs: performance.now() - submitted });
        const vertices = new Float32Array(buffers.vertexBytes);
        const spans = new Map(result.spans.map((span, index) => [span.inputIndex, { span, index }]));
        for (let inputIndex = 0; inputIndex < inputs.length; inputIndex++) {
          const row = inputs[inputIndex]!;
          const packed = spans.get(inputIndex);
          if (!packed || buffers.fallbackFlags[packed.index]) {
            verdicts.push(describe(row, [packed ? 'shader fallback' : 'packing fallback']));
            continue;
          }
          const { span } = packed;
          const indices = buffers.indices.subarray(span.indexOffset, span.indexOffset + span.indexCount);
          // Reserved cap slots can contain (0, 0, 0) in a batch span.
          const invalid = indices.some((index, i) => (index < span.vertexOffset || index >= span.vertexOffset + span.vertexCount)
            && !(index === 0 && indices[i - (i % 3)] === 0 && indices[i - (i % 3) + 1] === 0 && indices[i - (i % 3) + 2] === 0));
          const vertexStart = span.vertexOffset * GPU_VERTEX_WORDS;
          if (invalid || vertices.subarray(vertexStart, vertexStart + span.vertexCount * GPU_VERTEX_WORDS)
            .some((value, i) => i % GPU_VERTEX_WORDS !== 6 && !Number.isFinite(value))) {
            verdicts.push(describe(row, ['invalid GPU vertex or index']));
            continue;
          }
          const metrics = measurePackedGpuMesh(vertices, buffers.indices, span.indexOffset, span.indexCount);
          verdicts.push(describe(row, checkMeshEquivalence(metrics, reference(row.item.cpu), row.modelSize).reasons));
        }
      } finally {
        handle?.result.destroy();
        scopeError = await device.popErrorScope();
      }
      if (scopeError) throw new Error(scopeError.message);
    }

    const single = <R extends Row>(input: R[], count: (item: R['item']) => number) => input.filter(row => {
      if (count(row.item) === 1) return true;
      verdicts.push(describe(row, ['descriptor has multiple shells or no supported shell']));
      return false;
    });
    const parametric = group(rows, 'ParametricExtrusion');
    await compare(parametric, () => tessellator.dispatchParametricExtrusions(packParametricExtrusions(
      parametric.map(({ item }) => ({ ...common(item), kind: item.kind, params: item.params, depth: item.depth }))), options));
    const arbitrary = single(group(rows, 'ArbitraryExtrusion'), item => 'regions' in item ? item.regions.length : 0);
    await compare(arbitrary, () => tessellator.dispatchArbitraryExtrusions(packArbitraryExtrusions(arbitrary.map(({ item }) => {
      const region = item.regions[0]!;
      return { ...common(item), ...region, depth: item.depth, skipCaps: region.skip_caps, smoothRadial: region.smooth_radial };
    })), options));
    const disks = single(group(rows, 'SweptDisk'), item => 'runs' in item ? item.runs.length : 0);
    await compare(disks, () => tessellator.dispatchSweptDisks(packSweptDisks(disks.map(({ item }) => {
      const run = item.runs[0]!;
      return { ...common(item), ...run, radius: item.radius, innerRadius: item.inner_radius,
        segments: item.segments, uAxes: run.u_axes ?? undefined, vAxes: run.v_axes ?? undefined };
    })), options));
    const revolved = single(group(rows, 'Revolved'), item => 'regions' in item ? item.regions.length : 0);
    await compare(revolved, () => tessellator.dispatchRevolved(packRevolvedSolids(revolved.map(({ item }) => ({
      ...common(item), ...item.regions[0]!, axisLocation: item.axis_location, axisDirection: item.axis_direction,
      angle: item.angle, fullCircle: item.full_circle, segments: item.segments,
    }))), options));
    const surface = single(group(rows, 'SurfaceSweep'), item => 'regions' in item ? item.regions.length : 0);
    await compare(surface, () => tessellator.dispatchSurfaceCurveSweeps(packSurfaceCurveSweeps(surface.map(({ item }) => ({
      ...common(item), ...item.regions[0]!, points: item.points, tangents: item.tangents ?? undefined,
      up: item.up, rollMode: item.roll_mode, rollVector: item.roll_vector ?? undefined, rollNormals: item.roll_normals ?? undefined,
    }))), options));
    return { batches, verdicts };
  }

  return { adapter: { vendor: adapter.info.vendor, device: adapter.info.device,
    architecture: adapter.info.architecture, fallback: adapter.info.isFallbackAdapter },
  checkShaders, check, destroy: () => device.destroy() };
}
