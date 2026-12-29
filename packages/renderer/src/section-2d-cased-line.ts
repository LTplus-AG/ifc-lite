/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lines with a contrasting edge, for `Section2DOverlayRenderer`: roads on a terrain, whose ground
 * is anything from pale clay to a dark aerial image.
 */

import type { Rgba } from './overlay-theme.js';
import type { SectionLinePipelineResources } from './section-2d-line-buffer.js';
import type { Section2DOverlayGpuResources } from './section-2d-overlay-resources.js';
import { SECTION_2D_UNIFORM_SLOTS } from './shaders/section-2d-overlay.wgsl.js';
import { CASED_LINE_STRIP_VERTICES, casedLineShaderWgsl } from './shaders/cased-line.wgsl.js';
import { rasterSceneShader } from './shaders/color-transfer.wgsl.js';

/** Width of the line inside its edges, in CSS pixels. */
export const CASED_LINE_CORE_PX = 2;
/** Width of the edge on either side, in CSS pixels. */
export const CASED_LINE_EDGE_PX = 1;

/** What a cased draw needs beyond a plain line's. */
export interface CasedLine {
  /** Colour of the edge; `null` draws the line without one. */
  casing: Rgba | null;
  /** Viewport in CSS pixels. */
  viewport: readonly [number, number];
}

/** The two pipelines of cased lines, each built when it is first drawn with. */
export class CasedLinePipelines {
  private plain: GPURenderPipeline | null = null;
  private clipped: GPURenderPipeline | null = null;

  /** `resources` for the same draw with an edge. */
  resources(resources: SectionLinePipelineResources, gpu: Section2DOverlayGpuResources, format: GPUTextureFormat, cased: CasedLine): SectionLinePipelineResources {
    const pipeline = resources.clip
      ? this.clipped ??= createPipeline(resources.device, gpu, format, true)
      : this.plain ??= createPipeline(resources.device, gpu, format, false);
    return { ...resources, pipeline, cased };
  }

  clear(): void {
    this.plain = null;
    this.clipped = null;
  }
}

function createPipeline(device: GPUDevice, gpu: Section2DOverlayGpuResources, format: GPUTextureFormat, clipped: boolean): GPURenderPipeline {
  const base = gpu.linePipelineDescriptor;
  const module = device.createShaderModule({ label: 'cased-line', code: rasterSceneShader(casedLineShaderWgsl(clipped), format) });
  return device.createRenderPipeline({
    ...base,
    label: clipped ? 'cased-line-clipped' : 'cased-line',
    layout: clipped ? gpu.clippedPipelineLayout : base.layout,
    vertex: {
      module,
      entryPoint: 'vs_main',
      // A segment of the line list is one instance: its two ends.
      buffers: [{
        arrayStride: 24,
        stepMode: 'instance',
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
        ],
      }],
    },
    fragment: { ...gpu.lineFragment, module },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });
}

/** Adds the edge and the widths to a draw's uniforms. */
export function packCasedLine(uniforms: Float32Array, { casing, viewport }: CasedLine): void {
  if (casing) uniforms.set(casing, SECTION_2D_UNIFORM_SLOTS.capStrokeColor);
  uniforms.set([CASED_LINE_CORE_PX / 2, CASED_LINE_CORE_PX / 2 + CASED_LINE_EDGE_PX, ...viewport], SECTION_2D_UNIFORM_SLOTS.params);
}

/** All casings first, so that none covers the core of the line it meets. */
export function drawCasedSegments(pass: GPURenderPassEncoder, segments: number, { casing }: CasedLine): void {
  if (casing) pass.draw(CASED_LINE_STRIP_VERTICES, segments);
  pass.draw(CASED_LINE_STRIP_VERTICES, segments, CASED_LINE_STRIP_VERTICES);
}
