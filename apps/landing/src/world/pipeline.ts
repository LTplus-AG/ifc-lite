/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * From one or two levels to a finished picture:
 * levels (HDR, multisampled) -> merge by depth -> ambient occlusion -> bloom and lens -> tone, modes, plates -> SMAA.
 */
import { Color, Matrix4, NoColorSpace, PerspectiveCamera, Scene, Texture, UnsignedByteType, Vector2, Vector3, Vector4, WebGLRenderer, WebGLRenderTarget } from 'three';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import type { N8AOPass } from 'n8ao';
import type { Mode, Quality } from './contract.js';
import { Bloom, Lens } from './lens.js';
import { LifeLayer } from './life/layer.js';
import type { Moment } from './life/types.js';
import { depthOf, makeTarget, Quad } from './quad.js';
import { FAR, type LevelScene } from './scene.js';
import { SURFACE } from './shaders/drawing.js';
import { COPY, FINISH } from './shaders/finish.js';
import { MERGE } from './shaders/merge.js';
import { Steady } from './steady.js';
import { Wires, withCrowding } from './wires.js';

export interface PlateView {
  texture: Texture;
  /** Plate coordinates from screen ones: scale x, y and shift x, y, both in -1..1 space. */
  frame: [number, number, number, number];
  alpha: number;
  feather: number;
}

/** Everything one frame needs. Weights and looks are already blended by the caller. */
export interface Shot {
  parent: LevelScene;
  child: LevelScene | null;
  parentWeight: number;
  childWeight: number;
  /** Set when the child is the first level seen inside the last. */
  portal: { window: number; flood: number } | null;
  bloom: number;
  occlusion: number;
  focus: { at: number; strength: number };
  modeFrom: Mode;
  modeTo: Mode;
  wipe: number;
  plates: PlateView[];
}

export const PROBE_WIDTH = 16;
export const PROBE_HEIGHT = 9;
const MODES: Record<Mode, number> = { render: 0, drawing: 1, mesh: 2 };
const tex = (): { value: Texture | null } => ({ value: null });

export class Pipeline {
  private readonly layers: [WebGLRenderTarget, WebGLRenderTarget];
  private readonly merged = makeTarget('merged', { depth: true });
  private readonly shaded = makeTarget('shaded');
  private paint: WebGLRenderTarget | null = null;
  private readonly surface = makeTarget('surface', { nearest: true });
  private readonly finished = makeTarget('finished', { type: UnsignedByteType });
  private readonly probeLarge = makeTarget('probe large', { type: UnsignedByteType });
  private readonly probeSmall = makeTarget('probe', { type: UnsignedByteType });
  private readonly bloom = new Bloom();
  private readonly lens = new Lens();
  private wires: Wires | null = null;
  private wiresMerged: WebGLRenderTarget | null = null;
  private readonly smaa = new SMAAPass();
  private ao: N8AOPass | null = null;
  private aoWanted = false;
  private readonly size = new Vector2(1, 1);
  private readonly unit = new PerspectiveCamera();
  private readonly space = { unprojection: { value: new Matrix4() }, reversed: { value: false } };
  private readonly surfaceQuad = new Quad(SURFACE, { ...this.space, source: tex(), depth: tex(), texel: { value: new Vector2() }, exposure: { value: 1 } });
  private readonly copyQuad = new Quad(COPY, { source: tex() });
  private readonly mergeQuad = new Quad(MERGE, {
    ...this.space,
    parentColor: tex(), parentDepth: tex(), childColor: tex(), childDepth: tex(),
    parentWeight: { value: 1 }, childWeight: { value: 1 }, parentExposure: { value: 1 }, childExposure: { value: 1 },
    toChild: { value: new Matrix4() }, toParent: { value: new Matrix4() },
    boxMin: { value: new Vector3() }, boxMax: { value: new Vector3() }, boxed: { value: false },
    portal: { value: false }, window: { value: 0.5 }, flood: { value: 0 }, farFirst: { value: false }, veil: { value: false }, whole: { value: false }, thins: { value: false }, childVeil: tex(),
  }, true);
  private readonly finishQuad = new Quad(FINISH, {
    ...this.space,
    source: tex(), depth: tex(), glow: tex(), lens: tex(), surface: tex(), wires: tex(), painted: tex(), paintedShare: { value: 0 },
    texel: { value: new Vector2() }, exposure: { value: 1 }, bloom: { value: 0 }, blur: { value: 0 },
    modeFrom: { value: 0 }, modeTo: { value: 0 }, wipe: { value: 1 },
    plateA: tex(), plateB: tex(), frameA: { value: new Vector4() }, frameB: { value: new Vector4() },
    plateAlpha: { value: new Vector2() }, plateFeather: { value: new Vector2() }, life: tex(), lifeOn: { value: 0 },
    toLevel: { value: new Matrix4() }, levelDistance: { value: 1 }, pixelAngle: { value: 0.001 }, stroke: { value: 1 }, contours: { value: 0 },
  });
  effects = { occlusion: true, lens: true, bloom: true, smaa: true, steady: false };
  private readonly steady = new Steady(this.space, () => this.invalidate());
  readonly life: LifeLayer;
  /** The level in the last full picture, if it was alone there and shown as a photograph: life can go on over it. */
  private kept: { layer: LevelScene; depth: Texture } | null = null;
  private smooth = true;

  constructor(readonly renderer: WebGLRenderer, readonly quality: Quality, private readonly invalidate: () => void, still = false) {
    this.life = new LifeLayer(quality === 'low' ? 12 : 30, still, invalidate);
    const samples = quality === 'high' ? 4 : 2;
    this.layers = [makeTarget('parent', { samples, depth: true }), makeTarget('child', { samples, depth: true })];
    this.surface.texture.colorSpace = NoColorSpace;
    this.probeLarge.setSize(128, 72);
    this.probeLarge.texture.generateMipmaps = true;
    this.probeSmall.setSize(PROBE_WIDTH, PROBE_HEIGHT);
    this.smaa.renderToScreen = true;
    if (quality === 'low') this.effects = { ...this.effects, occlusion: false, lens: false };
    renderer.autoClear = false;
    renderer.info.autoReset = false;
    void this.finishQuad.prepare(renderer, this.finished); // the longest of all shaders: it is done before the first level is
  }

  /** Where levels are compiled for and warmed up in. */
  get levelTarget(): WebGLRenderTarget {
    return this.layers[0];
  }

  setSize(width: number, height: number, stroke: number): void {
    this.finishQuad.uniforms.stroke.value = Math.max(1, stroke);
    if (this.size.x === width && this.size.y === height) return;
    this.size.set(width, height);
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(width, height, false);
    for (const target of [this.layers[0], this.shaded, this.finished]) target.setSize(width, height);
    this.bloom.setSize(width, height);
    this.lens.setSize(width, height);
    this.smaa.setSize(width, height);
    this.ao?.setSize(width, height);
    this.wires?.setSize(width, height);
  }

  /**
   * Makes, one step at a time, what the first journey between two levels and the first drawing need: a second set
   * of buffers and their shaders. Meant for a moment when the picture stands still.
   */
  *prepare(): Generator<void> {
    const { renderer } = this;
    void this.mergeQuad.prepare(renderer, this.merged);
    void this.surfaceQuad.prepare(renderer, this.surface);
    yield;
    if (this.effects.steady) this.steady.prepare(renderer, this.size);
    yield;
    for (const target of [this.layers[1], this.merged, this.surface]) {
      this.fit(target);
      renderer.initRenderTarget(target);
      yield;
    }
  }

  /** Without a `moment` nothing moves over the picture. */
  render(shot: Shot, moment: Moment | null = null): void {
    const { renderer, size, space } = this;
    const { x: width, y: height } = size;
    renderer.info.reset();
    const drawn = (mode: Mode): boolean => shot.modeTo === mode || (shot.modeFrom === mode && shot.wipe < 1);
    // The main pass is the photograph, unless a drawing is all there is to see.
    const main = drawn('render') ? 'render' : shot.modeTo;
    shot.parent.as(main);
    shot.child?.as(main);
    this.drawLevel(shot.parent, this.layers[0]);
    this.matchUnitCamera(shot.parent);
    let picture = this.layers[0];
    let exposure = shot.parent.level.look.exposure;
    const front = shot.child && shot.childWeight > 0.5 ? shot.child : shot.parent;
    if (shot.child) {
      if (this.layers[1].width !== width || this.layers[1].height !== height) this.layers[1].setSize(width, height);
      this.fit(this.merged);
      this.drawLevel(shot.child, this.layers[1]);
      this.prepareMerge(shot);
      this.mergeQuad.draw(renderer, this.merged);
      picture = this.merged;
      exposure = 1;
    }
    const depth = depthOf(picture);
    const uniforms = this.finishQuad.uniforms;
    let light: WebGLRenderTarget = picture;

    if (drawn('render')) {
      if (this.effects.occlusion && shot.occlusion > 0) {
        const ao = this.occlusion();
        if (ao) {
          ao.beautyRenderTarget = picture;
          ao.configuration.intensity = 2.2 * shot.occlusion;
          ao.render(renderer, this.shaded, picture, 0, false);
          light = this.shaded;
        }
      }
      if (this.effects.steady) light = this.steady.draw(renderer, shot, light, depth, exposure, size);
      else this.steady.forget();
      const blooms = this.effects.bloom && shot.bloom > 0;
      if (blooms) this.bloom.render(renderer, light);
      uniforms.bloom.value = blooms ? shot.bloom * 0.12 : 0;
      uniforms.glow.value = this.bloom.texture;
      const blurs = this.effects.lens && shot.focus.strength > 0.01;
      if (blurs) {
        this.lens.render(renderer, light.texture, depth, { unprojection: space.unprojection.value, reversed: space.reversed.value }, shot.focus.at, shot.focus.strength);
      }
      uniforms.blur.value = blurs ? 1 : 0;
      uniforms.lens.value = this.lens.texture;
    }
    if (drawn('drawing') || drawn('mesh')) {
      this.drawPainted(shot, main);
      this.fit(this.surface);
      const surface = this.surfaceQuad.uniforms;
      surface.source.value = picture.texture;
      surface.depth.value = depth;
      surface.texel.value.set(1 / width, 1 / height);
      surface.exposure.value = exposure;
      this.surfaceQuad.draw(renderer, this.surface);
      uniforms.surface.value = this.surface.texture;
      uniforms.wires.value = drawn('mesh') ? this.drawWires(shot) : null;
    }
    uniforms.source.value = light.texture;
    uniforms.depth.value = depth;
    uniforms.texel.value.set(1 / width, 1 / height);
    uniforms.exposure.value = exposure;
    uniforms.modeFrom.value = MODES[shot.modeFrom];
    uniforms.modeTo.value = MODES[shot.modeTo];
    uniforms.wipe.value = shot.wipe;
    uniforms.levelDistance.value = front.distance;
    uniforms.contours.value = front.level.look.contours ?? 0;
    front.fromView(uniforms.toLevel.value);
    uniforms.pixelAngle.value = (2 * Math.tan((this.unit.fov * Math.PI) / 360)) / height;
    [uniforms.plateA, uniforms.plateB].forEach((slot, i) => {
      const plate = shot.plates[i];
      slot.value = plate?.texture ?? null;
      uniforms.plateAlpha.value.setComponent(i, plate?.alpha ?? 0);
      uniforms.plateFeather.value.setComponent(i, plate?.feather ?? 0);
      if (plate) [uniforms.frameA, uniforms.frameB][i].value.set(...plate.frame);
    });
    this.kept = drawn('render') && !shot.child ? { layer: shot.parent, depth } : null;
    this.smooth = this.effects.smaa || shot.modeTo !== 'render';
    this.present(moment);
  }

  /** Only what lies over the last full picture is drawn anew; everything under it is still there. */
  refresh(moment: Moment): void {
    this.present(moment);
  }

  private present(moment: Moment | null): void {
    const { renderer, kept, finishQuad: { uniforms } } = this;
    const over = kept && moment ? this.life.draw(renderer, kept.layer, kept.depth, this.size, moment) : null;
    uniforms.life.value = over;
    uniforms.lifeOn.value = over ? 1 : 0;
    if (this.smooth) {
      this.finishQuad.draw(renderer, this.finished);
      this.smaa.render(renderer, this.finished, this.finished, 0, false);
    } else {
      this.finishQuad.draw(renderer, this.finished);
      this.copyQuad.uniforms.source.value = this.finished.texture;
      this.copyQuad.draw(renderer, null);
    }
  }

  /** Reads back a 16 by 9 thumbnail of the last picture, sRGB bytes, bottom row first. */
  async probe(into: Uint8Array): Promise<void> {
    const { renderer } = this;
    this.copyQuad.uniforms.source.value = this.finished.texture;
    this.copyQuad.draw(renderer, this.probeLarge);
    this.copyQuad.uniforms.source.value = this.probeLarge.texture;
    this.copyQuad.draw(renderer, this.probeSmall);
    await renderer.readRenderTargetPixelsAsync(this.probeSmall, 0, 0, PROBE_WIDTH, PROBE_HEIGHT, into);
  }

  private fit(target: WebGLRenderTarget): void {
    if (target.width !== this.size.x || target.height !== this.size.y) target.setSize(this.size.x, this.size.y);
  }

  private drawLevel(layer: LevelScene, target: WebGLRenderTarget): void {
    const { renderer } = this;
    layer.applyLook(layer.level.look);
    renderer.setRenderTarget(target);
    renderer.setClearColor(BLACK, 1);
    renderer.clear();
    renderer.render(layer.scene, layer.camera);
  }

  private matchUnitCamera({ camera: from, distance }: LevelScene): void {
    const { unit, space } = this;
    unit.fov = from.fov;
    unit.aspect = from.aspect;
    unit.near = from.near / distance;
    unit.far = FAR;
    // The renderer turned depth around on the level's camera when it first drew with it.
    Object.assign(unit, { _reversedDepth: from.reversedDepth });
    unit.updateProjectionMatrix();
    space.unprojection.value.copy(unit.projectionMatrixInverse);
    space.reversed.value = from.reversedDepth;
  }

  private prepareMerge(shot: Shot): void {
    const { child, parent } = shot;
    if (!child) return;
    const u = this.mergeQuad.uniforms;
    u.parentColor.value = this.layers[0].texture;
    u.parentDepth.value = depthOf(this.layers[0]);
    u.childColor.value = this.layers[1].texture;
    u.childDepth.value = depthOf(this.layers[1]);
    u.parentWeight.value = shot.parentWeight;
    u.farFirst.value = parent.level.fade?.from === 'far';
    u.thins.value = parent.level.fade?.thins ?? false;
    u.veil.value = child.level.fade?.veil ?? false;
    u.whole.value = child.level.fade?.whole ?? false;
    u.childVeil.value = this.layers[1].texture;
    u.childWeight.value = shot.childWeight;
    u.parentExposure.value = parent.level.look.exposure;
    u.childExposure.value = child.level.look.exposure;
    child.fromView(u.toChild.value);
    parent.fromView(u.toParent.value);
    const box = child.level.replaces;
    u.boxed.value = Boolean(box);
    if (box) {
      u.boxMin.value.copy(box.min);
      u.boxMax.value.copy(box.max);
    }
    u.portal.value = Boolean(shot.portal);
    u.window.value = shot.portal?.window ?? 0;
    u.flood.value = shot.portal?.flood ?? 0;
  }

  private drawWires(shot: Shot): Texture {
    const { renderer } = this;
    if (!this.wires) {
      this.wires = new Wires();
      this.wires.setSize(this.size.x, this.size.y);
    }
    const parent = this.wires.render(renderer, shot.parent, 0);
    if (!shot.child) return parent.texture;
    const child = this.wires.render(renderer, shot.child, 1);
    this.wiresMerged ??= withCrowding(makeTarget('wires merged', { depth: true, type: UnsignedByteType }));
    this.fit(this.wiresMerged);
    const u = this.mergeQuad.uniforms;
    u.parentColor.value = parent.texture;
    u.childColor.value = child.texture;
    u.parentExposure.value = u.childExposure.value = 1;
    this.mergeQuad.draw(renderer, this.wiresMerged);
    return this.wiresMerged.texture;
  }

  /** Levels that draw a mode themselves get a pass of their own when the main one was the photograph. */
  private drawPainted(shot: Shot, main: Mode): void {
    const mode = shot.modeTo === 'render' ? shot.modeFrom : shot.modeTo;
    const uniforms = this.finishQuad.uniforms;
    const parent = shot.parent.paints(mode) ? (shot.child ? 1 - shot.childWeight : 1) : 0;
    const child = shot.child?.paints(mode) ? shot.childWeight : 0;
    uniforms.paintedShare.value = Math.min(1, parent + child);
    if (parent + child === 0) return;
    const slot = child >= parent ? 1 : 0;
    const layer = slot === 1 && shot.child ? shot.child : shot.parent;
    if (main === mode) {
      uniforms.painted.value = parent > 0 && child > 0 ? this.merged.texture : this.layers[slot].texture;
      return;
    }
    this.paint ??= makeTarget('painted', { samples: 4, depth: true });
    this.fit(this.paint);
    layer.as(mode);
    this.drawLevel(layer, this.paint);
    layer.as(main);
    uniforms.painted.value = this.paint.texture;
  }

  /** n8ao is a large file and only decent hardware uses it, so it arrives after the first pictures. */
  private occlusion(): N8AOPass | null {
    if (!this.aoWanted) {
      this.aoWanted = true;
      void import('n8ao').then(({ N8AOPass: Pass }) => {
        const ao = new Pass(new Scene(), this.unit, this.size.x, this.size.y);
        ao.renderToScreen = false;
        Object.assign(ao.configuration, {
          autoRenderBeauty: false,
          transparencyAware: false,
          gammaCorrection: false,
          aoRadius: 0.05,
          distanceFalloff: 0.6,
          halfRes: this.quality !== 'high',
          color: new Color(0x06070a),
        });
        ao.setQualityMode(this.quality === 'high' ? 'Medium' : 'Low');
        ao.setSize(this.size.x, this.size.y);
        this.ao = ao;
        this.invalidate();
      }, (error: unknown) => console.warn('[world] no ambient occlusion', error));
    }
    return this.ao;
  }

  dispose(): void {
    const targets = [...this.layers, this.merged, this.shaded, this.surface, this.finished, this.probeLarge, this.probeSmall, this.paint, this.wiresMerged];
    for (const target of targets) {
      target?.depthTexture?.dispose();
      target?.dispose();
    }
    for (const quad of [this.surfaceQuad, this.copyQuad, this.mergeQuad, this.finishQuad]) quad.dispose();
    for (const part of [this.bloom, this.lens, this.smaa, this.wires, this.ao, this.life, this.steady]) part?.dispose();
  }
}

const BLACK = new Color(0);
