/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Finished stills: the live picture resolves to one at rest, and one stands in while its level loads. */
import { ClampToEdgeWrapping, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, PerspectiveCamera, Texture, Vector3 } from 'three';
import { fetchFile } from './again.js';
import { assetUrl, hasAsset } from './context.js';
import type { Quality } from './contract.js';
import { STOPS } from './journey.js';
import type { PlateView } from './shot.js';
import { COUNT, type Pose, restAt, UPRIGHT, wrap } from './route.js';
import { halfHeight, PLATE_ASPECT } from './scene.js';
import type { Streamer } from './streamer.js';

type Size = 'small' | 'full';
/** Milliseconds until a still that could not be had is asked for again. */
const RETRY = 15_000;

/** The browser asks to save data. Then the small stills have to do, and at rest the live picture stays. */
const savesData = (): boolean => (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;

const shapeOf = ({ image }: Texture): number => (image as ImageBitmap).width / (image as ImageBitmap).height;

export class Plates {
  private readonly textures = new Map<string, Texture | null>();
  private readonly camera = new PerspectiveCamera();
  /** Large stills on their way, and for which stop. Whoever leaves that stop has no use for its still any more. */
  private readonly coming = new Map<string, { index: number; abort: AbortController }>();
  /** Stills that did not come. They are asked for again after a while. */
  private readonly failed = new Set<string>();
  private loading = 0;
  private closed = false;
  /** Stops whose level last showed something else than its plate. */
  private readonly outdated = new Set<number>();
  /** Width by height of the screen, set before every use. */
  aspect = PLATE_ASPECT;

  constructor(private readonly quality: Quality, private readonly invalidate: () => void) {}

  /** The still that suits the screen. A stop with an upright one never shows its wide one on an upright screen. */
  private path(index: number): string {
    const upright = `${STOPS[index].id}/plate-p.avif`;
    return this.aspect < UPRIGHT && hasAsset(upright) ? upright : `${STOPS[index].id}/plate.avif`;
  }

  /** A wide still shows another pose than the camera takes on an upright screen, if the route gives that stop one. */
  private fits(index: number, path: string): boolean {
    return this.aspect >= UPRIGHT || !STOPS[index].upright || path.endsWith('-p.avif');
  }

  /** A loaded still, if it reaches both sides of the screen at full height. Wide ones do: the view narrows for them. */
  private loaded(index: number, size: Size): Texture | null {
    const path = this.path(index);
    if (this.outdated.has(index) || !this.fits(index, path)) return null;
    const texture = this.textures.get(`${size} ${path}`);
    return texture && shapeOf(texture) >= Math.min(this.aspect, PLATE_ASPECT) * 0.995 ? texture : null;
  }

  /** The best still in memory for a stop, or null. */
  get(index: number): Texture | null {
    return this.loaded(index, 'full') ?? this.loaded(index, 'small');
  }

  hasFull(index: number): boolean {
    return this.loaded(index, 'full') !== null;
  }

  /** Starts loading unless it is here, on its way or known to be missing. One at a time per size. */
  want(index: number, size: Size): void {
    const path = this.path(index);
    const key = `${size} ${path}`;
    if (this.textures.has(key) || !hasAsset(path) || !this.fits(index, path) || (size === 'small' ? this.loading > 1 : savesData())) return;
    const abort = new AbortController();
    if (size === 'full') this.coming.set(key, { index, abort });
    this.textures.set(key, null);
    this.loading += 1;
    this.load(assetUrl(path, size === 'small' ? 'low' : this.quality), abort.signal)
      .then((texture) => {
        if (this.closed || abort.signal.aborted) texture.dispose();
        else this.textures.set(key, texture);
        this.invalidate();
      }, (error: unknown) => {
        if (abort.signal.aborted) return;
        console.warn(`[world] no ${size} plate for ${STOPS[index].id}`, error);
        this.failed.add(key);
        setTimeout(() => { if (this.failed.delete(key)) this.textures.delete(key); }, RETRY);
      })
      .finally(() => {
        this.loading -= 1;
        if (this.coming.get(key)?.abort === abort) this.coming.delete(key);
      });
  }

  /** The network is back: stills that did not come may be asked for at once. */
  forgive(): void {
    for (const key of this.failed) this.textures.delete(key);
    this.failed.clear();
  }

  /** Lets go of the large stills that are on their way to anywhere but these stops. */
  private leave(...stops: number[]): void {
    for (const [key, { index, abort }] of this.coming) {
      if (stops.includes(index)) continue;
      abort.abort();
      this.coming.delete(key);
      this.textures.delete(key);
    }
  }

  /**
   * Asks for what the place needs: stand-ins for missing levels, the large still at rest, then the small ones. `goal` is
   * where a flight ends.
   */
  plan(p: number, streamer: Streamer, settle: number, goal: number | null = null): void {
    const near = Math.round(p);
    const place = goal === null ? near : Math.round(goal);
    this.leave(wrap(near), wrap(place));
    for (const k of [near - 1, near, near + 1]) {
      if (!streamer.isReal(k)) continue;
      if (streamer.layer(k)?.level.still === false) this.outdated.add(wrap(k));
      else this.outdated.delete(wrap(k));
    }
    for (const k of [near, near + 1, near - 1]) if (!streamer.layer(k)) this.want(wrap(k), 'small');
    // The files of the level come first. Once they are here only the graphics card is waited for, which may take long, and
    // the large still makes good use of that time. On a slow machine it is the small one again.
    if ((goal !== null || settle > 0) && !streamer.isReal(place) && streamer.hasFiles(place) && this.quality !== 'low') {
      this.want(wrap(place), 'full');
      if (settle > 0.5) this.keepFull(wrap(place));
    }
    // The real level comes first, unless there is none to wait for.
    if (!streamer.isReal(near) && !streamer.isLost(near)) return;
    if (settle > 0.2) this.want(wrap(near), 'full');
    if (settle > 0.5) {
      this.keepFull(wrap(near));
      for (let i = 1; i < COUNT; i += 1) this.want(wrap(near + i), 'small');
    }
  }

  /** Frees every full-size still but this one. The small ones stay: ten of them weigh less than one large. */
  keepFull(index: number): void {
    for (const [key, texture] of this.textures) {
      if (!key.startsWith('full') || key === `full ${this.path(index)}`) continue;
      texture?.dispose();
      this.textures.delete(key);
    }
  }

  private async load(url: string, signal: AbortSignal): Promise<Texture> {
    const image = await createImageBitmap(await fetchFile(url, { signal }), { colorSpaceConversion: 'none' });
    const texture = new Texture(image);
    texture.flipY = false;
    // Mixed in after tone mapping, so the values stay as the file has them.
    texture.colorSpace = NoColorSpace;
    texture.wrapS = texture.wrapT = ClampToEdgeWrapping;
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.anisotropy = 4;
    texture.needsUpdate = true;
    return texture;
  }

  /**
   * Lays a stop's still over the screen where the camera would see it. At the rest pose that is the exact cover
   * crop; away from it the still grows or shrinks about the stop's origin like a flat picture hung there.
   */
  view(index: number, pose: Pose, aspect: number, alpha: number, aim: (camera: PerspectiveCamera, pose: Pose, aspect: number) => void): Omit<PlateView, 'instead'> | null {
    const texture = this.get(index);
    if (!texture || alpha <= 0) return null;
    const rest = restAt(index, aspect);
    aim(this.camera, pose, aspect);
    const seen = new Vector3(0, 0, 0).applyMatrix4(this.camera.matrixWorldInverse);
    const grow = Math.max(0.01, -seen.z) / rest.distance;
    const live = halfHeight(pose.fov, aspect);
    const still = Math.tan((rest.fov * Math.PI) / 360);
    const y = (live / still) * grow;
    const x = ((live * aspect) / (still * shapeOf(texture))) * grow;
    const centre = seen.applyMatrix4(this.camera.projectionMatrix);
    const exact = Math.abs(grow - 1) < 1e-3;
    // Smaller than the screen it lies on the level before it: the further off, the softer its edge, or it looks pasted on.
    const feather = Math.min(0.45, Math.max(0, (grow - 1) * 1.2));
    // Where the origin is in the still: beside the middle where the route moves the subject there.
    const [right, up] = [rest.right / (still * shapeOf(texture)), rest.up / still];
    return { texture, alpha, frame: [x, y, exact ? 0 : right - centre.x * x, exact ? 0 : up - centre.y * y], feather };
  }

  dispose(): void {
    this.closed = true;
    this.leave();
    for (const texture of this.textures.values()) texture?.dispose();
    this.textures.clear();
  }
}
