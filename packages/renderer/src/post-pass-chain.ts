/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The screen-space passes that run after the main scene pass, in order:
 * ambient occlusion (`ao-pass.ts`), edges (`edge-pass.ts`) and eye-dome
 * lighting (`edl-pass.ts`). Each darkens the resolved canvas colour, reading
 * the scene depth (and object-id) attachments.
 *
 * Every pass is built on the first frame that needs it, so a session that
 * never enables one pays nothing for it. A pass whose construction throws
 * (for example on a mobile GPU that cannot bind a depth texture) is disabled
 * for the rest of the chain's life with one warning, and frames render
 * without it. The ambient-occlusion pass owns screen-sized targets, so it is
 * released as soon as its option is switched off (not while the interaction
 * governor merely pauses it), the way the shadow map is.
 *
 * The renderer creates the chain on its first frame and destroys it in
 * teardown, so device-loss recovery rebuilds every pass against the new
 * device.
 */

import { AoPass } from './ao-pass.js';
import type { WebGPUDevice } from './device.js';
import { EdgePass } from './edge-pass.js';
import type { EdlPass, EdlPassOptions } from './edl-pass.js';
import { pointCloudSupport } from './point-cloud-support.js';
import { SelectionMaskPass, type HoveredMesh, type SelectableMesh } from './selection-mask-pass.js';
import type { InstancedMaskFrame } from './selection-mask-pipelines.js';
import type { Mat4 } from './types.js';
import { livePostEffects, type ResolvedVisualEnhancement } from './visual-enhancement.js';

/** What to draw into the selection/hover outline this frame; absent draws nothing (#5390). */
export interface SelectionOutlineFrame {
  selected: readonly SelectableMesh[];
  hovered: readonly HoveredMesh[];
  /** GPU-instanced occurrences to outline (#5745), or null when none are selected or hovered. */
  instanced: InstancedMaskFrame | null;
}

export interface PostPassFrame {
  encoder: GPUCommandEncoder;
  /** Resolved colour (the canvas texture) every pass darkens. */
  targetView: GPUTextureView;
  /** Drawing-buffer size in pixels. */
  width: number;
  height: number;
  /** Depth-only view of the scene depth attachment. */
  depthView: GPUTextureView;
  objectIdView: GPUTextureView;
  /** Full depth/stencil view for sample-matched visible masks. */
  maskDepthView: GPUTextureView;
  /** Camera projection the frame was drawn with. */
  projection: Mat4;
  enhancement: ResolvedVisualEnhancement;
  /** The interaction-effects governor's verdict for this frame. */
  effectsLive: boolean;
  /** Device px per CSS px: pixel radii are CSS px, the passes tap texels (#5383). */
  pixelRatio: number;
  /** Eye-dome lighting settings, or null when it does not run this frame. */
  edl: Required<EdlPassOptions> | null;
  /** Selection/hover outline (#5390), or null while nothing is selected or hovered. */
  selectionOutline: SelectionOutlineFrame | null;
  geometricVisibility?: GPUBindGroup;
  /** The scene's entity colour table, for the masks' painted depth nudge. */
  entityColorTable?: GPUBuffer | null;
  /** True while streaming/loading when AO/edge pipelines should compile asynchronously off-frame. */
  deferPostPasses?: boolean;
}

type PassName = 'ambient occlusion' | 'edges' | 'eye-dome lighting' | 'selection outline';

/**
 * Frames without any selection or hover before the outline's mask targets
 * (three screen-sized textures, one 4x multisampled) are freed. Long enough
 * that sweeping the pointer across gaps between elements does not reallocate
 * them on every hover change.
 */
export const OUTLINE_IDLE_RELEASE_FRAMES = 120;

export class PostPassChain {
  private ao: AoPass | null = null;
  private aoPending = false;
  private edges: EdgePass | null = null;
  private edgesPending = false;
  private edl: EdlPass | null = null;
  private selectionMask: SelectionMaskPass | null = null;
  private readonly failed = new Set<PassName>();
  private framesWithoutOutline = 0;
  private destroyed = false;

  constructor(
    private readonly device: WebGPUDevice,
    private readonly sampleCount: number,
    private readonly meshBindGroupLayout: GPUBindGroupLayout,
    private readonly onPassReady?: () => void,
  ) {}

  private canBuildAsync(defer?: boolean): boolean {
    if (!defer || !this.onPassReady) return false;
    return typeof this.device.getDevice().createRenderPipelineAsync === 'function';
  }

  encode(frame: PostPassFrame): void {
    const ve = frame.enhancement;
    const live = livePostEffects(ve, frame.effectsLive);
    const asyncBuild = this.canBuildAsync(frame.deferPostPasses);

    if (this.ao && (!ve.enabled || ve.contactShading.quality === 'off')) {
      this.ao.destroy();
      this.ao = null;
    }
    if (live.ambientOcclusion !== null) {
      if (!this.ao && !this.failed.has('ambient occlusion')) {
        if (asyncBuild) {
          if (!this.aoPending) {
            this.aoPending = true;
            void AoPass.createAsync(this.device.getDevice(), this.device.getFormat(), this.sampleCount).then(
              (pass) => {
                this.aoPending = false;
                if (this.destroyed || this.ao) { pass.destroy(); return; }
                this.ao = pass;
                this.onPassReady?.();
              },
              (e) => {
                this.aoPending = false;
                if (this.destroyed) return;
                this.failed.add('ambient occlusion');
                console.warn('[Renderer] ambient occlusion pass unavailable; rendering without it:', e);
              },
            );
          }
        } else {
          this.ao = this.build('ambient occlusion', () =>
            new AoPass(this.device.getDevice(), this.device.getFormat(), this.sampleCount));
        }
      }
      this.ao?.encode({
        encoder: frame.encoder,
        targetView: frame.targetView,
        depthView: frame.depthView,
        params: {
          projection: frame.projection,
          width: frame.width,
          height: frame.height,
          quality: live.ambientOcclusion,
          radius: ve.contactShading.radius,
          intensity: ve.contactShading.intensity,
        },
      });
    }

    const needsOutline = frame.selectionOutline !== null && !SelectionMaskPass.isEmpty(frame.selectionOutline);
    if ((live.edges || needsOutline) && !this.edges && !this.failed.has('edges')) {
      if (asyncBuild && !needsOutline) {
        if (!this.edgesPending) {
          this.edgesPending = true;
          void EdgePass.createAsync(this.device.getDevice(), this.device.getFormat(), this.sampleCount).then(
            (pass) => {
              this.edgesPending = false;
              if (this.destroyed || this.edges) { pass.destroy(); return; }
              this.edges = pass;
              this.onPassReady?.();
            },
            (e) => {
              this.edgesPending = false;
              if (this.destroyed) return;
              this.failed.add('edges');
              console.warn('[Renderer] edges pass unavailable; rendering without it:', e);
            },
          );
        }
      } else {
        this.edges = this.build('edges', () =>
          new EdgePass(this.device.getDevice(), this.device.getFormat(), this.sampleCount));
      }
    }
    if (live.edges) {
      this.edges?.encode({
        encoder: frame.encoder,
        targetView: frame.targetView,
        depthView: frame.depthView,
        objectIdView: frame.objectIdView,
        params: {
          projection: frame.projection,
          width: frame.width,
          height: frame.height,
          quality: ve.separationLines.quality === 'high' ? 'high' : 'low',
          radiusPx: ve.separationLines.radius * frame.pixelRatio,
          intensity: ve.separationLines.intensity,
        },
      });
    }

    this.framesWithoutOutline = needsOutline ? 0 : this.framesWithoutOutline + 1;
    if (this.framesWithoutOutline === OUTLINE_IDLE_RELEASE_FRAMES) this.selectionMask?.releaseTargets();
    if (needsOutline && frame.selectionOutline) {
      this.selectionMask ??= this.build('selection outline', () =>
        new SelectionMaskPass(this.device, this.meshBindGroupLayout, this.sampleCount));
      const mask = this.selectionMask?.encode({
        encoder: frame.encoder,
        width: frame.width,
        height: frame.height,
        depthView: frame.maskDepthView,
        selected: frame.selectionOutline.selected,
        hovered: frame.selectionOutline.hovered,
        instanced: frame.selectionOutline.instanced,
        geometricVisibility: frame.geometricVisibility,
        entityColorTable: frame.entityColorTable,
      });
      if (mask) {
        this.edges?.encodeOutline({
          encoder: frame.encoder,
          targetView: frame.targetView,
          mask,
          params: { width: frame.width, height: frame.height },
        });
      }
    }

    // Eye-dome lighting runs last so it darkens every layer above uniformly.
    if (frame.edl) {
      // EDL is requested only with point clouds loaded, so the support that
      // created them is installed (`point-cloud-support.ts`).
      const createEdl = pointCloudSupport()?.createEdlPass;
      if (createEdl) this.edl ??= this.build('eye-dome lighting', () => createEdl(this.device, this.sampleCount));
      this.edl?.apply(
        frame.encoder,
        { targetView: frame.targetView, depthView: frame.depthView },
        { ...frame.edl, radiusPx: frame.edl.radiusPx * frame.pixelRatio },
      );
    }
  }

  /** Screen-sized post-pass targets currently allocated, for render-target telemetry. */
  renderTargets(): (GPUTexture | null)[] {
    return [...(this.ao?.renderTargets() ?? []), ...(this.selectionMask?.renderTargets() ?? [])];
  }

  private build<T>(name: PassName, create: () => T): T | null {
    if (this.failed.has(name)) return null;
    try {
      return create();
    } catch (e) {
      this.failed.add(name);
      console.warn(`[Renderer] ${name} pass unavailable; rendering without it:`, e);
      return null;
    }
  }

  /** Release every pass. Idempotent. */
  destroy(): void {
    this.destroyed = true;
    this.ao?.destroy();
    this.ao = null;
    this.edges?.destroy();
    this.edges = null;
    this.edl?.destroy();
    this.edl = null;
    this.selectionMask?.destroy();
    this.selectionMask = null;
  }
}
