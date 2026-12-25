/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Chooses how much to draw from what the machine is, then corrects it from how long frames really take. */
import type { Quality } from './contract.js';

/** Most pixels worth shading per frame, in millions. */
const PIXELS: Record<Quality, number> = { low: 1.1, medium: 2.6, high: 4.2 };
/** Frames in one verdict, or a second of them where that is fewer. */
const WINDOW = 40;
const FEWEST = 12;

/** No GPU: the processor draws every pixel. */
const isSoftware = (gpu: string): boolean => /swiftshader|llvmpipe|software|basic render/i.test(gpu);
const SOFTWARE_PIXELS = 0.35;
/** Phone chips that are old or were made to be cheap. Phones that hide the name are taken for good ones and measured. */
const WEAK = /adreno\D*([2-5]\d\d|6[01]\d)\b|mali-(4|t|g3|g5)|powervr|vivante|videocore/i;

export interface Machine {
  /** What to draw with at first. */
  quality: Quality;
  /** Which files to load and how finely levels are built; that does not change later. */
  files: Quality;
  phone: boolean;
  software: boolean;
}

/** What the graphics card calls itself. */
export function cardOf(gl: WebGLRenderingContext | WebGL2RenderingContext): string {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
}

export function sizeUp(gpu: string, touch: boolean, shortSide: number): Machine {
  const software = isSoftware(gpu);
  const phone = touch && shortSide < 700;
  if (software) return { quality: 'low', files: 'low', phone, software };
  if (phone) return { quality: WEAK.test(gpu) ? 'low' : 'medium', files: 'low', phone, software };
  const quality = touch || /intel|uhd|iris|mali|adreno|powervr/i.test(gpu) ? 'medium' : 'high';
  return { quality, files: quality, phone, software };
}

interface Rung { scale: number; occlusion: boolean; steady: boolean }
/**
 * What is given up, in this order. First the calming of thin lines while the camera moves, which nobody misses at rest. The edge filter is not on the list: jagged edges show more than soft ones. Nor is the
 * lens: a background that turns sharp and soft again while the camera moves is seen at once, fewer pixels are not. For the
 * same reason occlusion goes last, and does not come back. The lens takes an eighth of a frame, and the last step makes up
 * for it in pixels.
 */
const LADDER: readonly Rung[] = [
  { scale: 1, occlusion: true, steady: true },
  ...[1, 0.85, 0.72, 0.6, 0.5].map((scale) => ({ scale, occlusion: true, steady: false })),
  { scale: 0.47, occlusion: false, steady: false },
];
const PLAIN: readonly Rung[] = [1, 0.85, 0.72, 0.6, 0.5].map((scale) => ({ scale, occlusion: false, steady: false }));

export class Governor {
  private readonly ladder: readonly Rung[];
  private rung = 0;
  private occlusion: boolean;
  private readonly times: number[] = [];
  private lastChange = 0;
  /** How often each rung was too slow. Files may have been loading the first time, so each gets a second chance. */
  private readonly failed: number[] = [];
  private raised = 0;
  /** Frame time that made the last step down seem needed, and what to go back to if it did not help. */
  private doubt: { typical: number; rung: number } | null = null;
  private capped = false;
  private strikes = 0;

  constructor(readonly machine: Machine, private readonly fixed: boolean) {
    this.ladder = machine.quality === 'low' ? PLAIN : LADDER;
    this.occlusion = this.ladder[0].occlusion;
  }

  /** Device pixels per CSS pixel to draw at. */
  ratio(width: number, height: number): number {
    const { quality, software } = this.machine;
    const pixels = software ? SOFTWARE_PIXELS : PIXELS[quality];
    const most = Math.sqrt((pixels * 1e6) / (width * height));
    const wanted = Math.min(devicePixelRatio, quality === 'low' ? 1.5 : 2);
    return Math.min(wanted, Math.max(software ? 0.25 : 0.75, most)) * this.ladder[this.rung].scale;
  }

  get effects(): { occlusion: boolean; lens: boolean; bloom: boolean; smaa: boolean; steady: boolean } {
    const { quality, software } = this.machine;
    return { lens: quality !== 'low', occlusion: this.occlusion, smaa: !software, bloom: true, steady: this.ladder[this.rung].steady };
  }

  /** Longest frame that is fine, in milliseconds. A phone keeps its last pixels rather than reach 60 a second. */
  private get budget(): number {
    const { quality, phone } = this.machine;
    return quality === 'low' || (phone && this.ladder[this.rung].scale < 0.8) ? 30 : 19;
  }

  /** Feeds the time between two animation frames. Returns true when something should change. */
  frame(milliseconds: number, now: number): boolean {
    if (this.fixed || this.capped || milliseconds > 250) return false;
    this.times.push(milliseconds);
    const enough = this.times.length >= WINDOW
      || (this.times.length >= FEWEST && this.times.reduce((sum, time) => sum + time, 0) >= 1000);
    if (!enough || now - this.lastChange < 1200) return false;
    const sorted = this.times.splice(0).sort((a, b) => a - b);
    const typical = sorted[Math.floor(sorted.length * 0.6)];
    const { budget } = this;
    if (this.doubt && typical > this.doubt.typical * 0.9) {
      this.strikes += 1;
      if (this.strikes > 1) return this.surrender();
    } else {
      this.strikes = 0;
      this.doubt = null;
    }
    if (typical > budget) return this.lower(now, typical, budget);
    // Vertical sync hides any spare time, so try one step up now and then, but not where it was too slow twice.
    if (typical < budget * 0.93 && now - this.lastChange > 8000 && this.raised < 3) return this.raise(now);
    return false;
  }

  /**
   * Two steps down and no faster: the pace is set by the screen or the power plan, not by the picture. Put the
   * picture back and stop meddling.
   */
  private surrender(): boolean {
    this.capped = true;
    if (!this.doubt) return false;
    this.rung = this.doubt.rung;
    return true;
  }

  private lower(now: number, typical: number, budget: number): boolean {
    const { ladder, rung } = this;
    if (rung === ladder.length - 1) return false;
    this.lastChange = now;
    this.failed[rung] = (this.failed[rung] ?? 0) + 1;
    this.rung += 1;
    // Far too slow: go at once to where the pixels alone would make up for it.
    const scale = typical > budget * 2 ? ladder[rung].scale * Math.sqrt(budget / typical) : 1;
    while (this.rung < ladder.length - 1 && ladder[this.rung].scale > scale) this.rung += 1;
    this.occlusion &&= ladder[this.rung].occlusion;
    // Only fewer pixels can tell whether the picture is what takes the time. If not, everything comes back.
    const { scale: before } = ladder[rung];
    if (ladder[this.rung].scale < before) this.doubt ??= { typical, rung: ladder.findIndex((step) => step.scale === before) };
    return true;
  }

  private raise(now: number): boolean {
    if (this.rung === 0 || (this.failed[this.rung - 1] ?? 0) > 1) return false;
    this.raised += 1;
    this.lastChange = now;
    this.rung -= 1;
    return true;
  }

  /** Forgets half-measured windows, for example after the tab was hidden. */
  reset(): void {
    this.times.length = 0;
  }
}
