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

/** One still that was asked for. It is in the list for as long as somebody has a use for it, and let go of with its place there. */
interface Still {
  index: number;
  /** One of these takes as much memory as all the small ones together. */
  large: boolean;
  abort: AbortController;
  texture: Texture | null;
  /** It did not come: when it may be asked for again. */
  again: number | null;
}

const shapeOf = ({ image }: Texture): number => (image as ImageBitmap).width / (image as ImageBitmap).height;

export class Plates {
  /** By the address of the file. On a slow machine the large still is the small one, and there only once. */
  private readonly stills = new Map<string, Still>();
  private readonly camera = new PerspectiveCamera();
  /** The stops whose large stills are kept. */
  private kept: readonly number[] = [];
  /** Stops whose level last showed something else than its plate. */
  private readonly outdated = new Set<number>();
  /** Width by height of the screen, set before every use. */
  aspect = PLATE_ASPECT;

  /** `drawn` tells whether the last picture has this texture in it. It may be drawn again at any time, without a new one. */
  constructor(private readonly quality: Quality, private readonly invalidate: () => void, private readonly drawn: (texture: Texture) => boolean = () => false) {}

  /** The still that suits the screen. A stop with an upright one never shows its wide one on an upright screen. */
  private path(index: number): string {
    const upright = `${STOPS[index].id}/plate-p.avif`;
    return this.aspect < UPRIGHT && hasAsset(upright) ? upright : `${STOPS[index].id}/plate.avif`;
  }

  /** A wide still shows another pose than the camera takes on an upright screen, if the route gives that stop one. */
  private fits(index: number, path: string): boolean {
    return this.aspect >= UPRIGHT || !STOPS[index].upright || path.endsWith('-p.avif');
  }

  private url(index: number, size: Size): string {
    return assetUrl(this.path(index), size === 'small' ? 'low' : this.quality);
  }

  /** A loaded still, if it reaches both sides of the screen at full height. Wide ones do: the view narrows for them. */
  private loaded(index: number, size: Size): Texture | null {
    if (this.outdated.has(index) || !this.fits(index, this.path(index))) return null;
    const texture = this.stills.get(this.url(index, size))?.texture;
    return texture && shapeOf(texture) >= Math.min(this.aspect, PLATE_ASPECT) * 0.995 ? texture : null;
  }

  /** The best still in memory for a stop, or null. */
  get(index: number): Texture | null {
    return this.loaded(index, 'full') ?? this.loaded(index, 'small');
  }

  hasFull(index: number): boolean {
    return this.loaded(index, 'full') !== null;
  }

  /** Starts loading unless it is here, on its way or known to be missing. Two small ones at a time, but `now` waits for none. */
  private want(index: number, size: Size, now = false): void {
    const path = this.path(index);
    const url = this.url(index, size);
    const known = this.stills.get(url);
    const missing = known?.again ?? Infinity;
    const large = url !== this.url(index, 'small');
    if ((known && performance.now() < missing) || !hasAsset(path) || !this.fits(index, path) || (size === 'small' ? !now && this.loading > 1 : large && savesData())) return;
    if (now) this.makeRoom(index);
    const still: Still = { index, large, abort: new AbortController(), texture: null, again: null };
    this.stills.set(url, still);
    this.load(url, still.abort.signal)
      .then((texture) => {
        still.texture = texture;
        this.invalidate();
      })
      .catch((error: unknown) => {
        if (still.abort.signal.aborted) return;
        console.warn(`[world] no ${size} plate for ${STOPS[index].id}`, error);
        still.again = performance.now() + RETRY;
      });
  }

  /** How many small ones are on their way. A large one must not take the place of one that is needed now. */
  private get loading(): number {
    return [...this.stills.values()].filter(({ large, texture, again }) => !large && !texture && again === null).length;
  }

  /**
   * The small still of the place itself is needed now. Where two others are on their way, the last one asked for is called
   * off, but none of this place and its neighbours as the screen is held now. It is asked for again when its turn comes.
   */
  private makeRoom(index: number): void {
    const near = [index - 1, index, index + 1].map((k) => this.url(wrap(k), 'small'));
    for (const [url, still] of [...this.stills].reverse()) {
      if (this.loading < 2) return;
      if (!still.large && !still.texture && still.again === null && !near.includes(url)) this.drop(url, still);
    }
  }

  /** The network is back: stills that did not come may be asked for at once. */
  forgive(): void {
    for (const [url, { again }] of this.stills) if (again !== null) this.stills.delete(url);
  }

  /** The only way out of the list: it is freed if it is here, and called off if it is still on its way. */
  private drop(url: string, { abort, texture }: Still): void {
    this.stills.delete(url);
    abort.abort();
    texture?.dispose();
  }

  /**
   * Lets go of every large still but those that are kept, as the screen is held now, and but the one on screen: that goes
   * once there is another picture. So there is one at rest, and two in flight. To be called after each picture.
   */
  tidy(): void {
    const kept = this.kept.map((index) => this.url(index, 'full'));
    for (const [url, still] of this.stills) {
      if (still.large && !kept.includes(url) && !(still.texture && this.drawn(still.texture))) this.drop(url, still);
    }
  }

  /**
   * Asks for what the place needs: stand-ins for missing levels, its own first, the large still at rest, then the small
   * ones. `goal` is where a flight ends.
   */
  plan(p: number, streamer: Streamer, settle: number, goal: number | null = null): void {
    const near = Math.round(p);
    const place = goal === null ? near : Math.round(goal);
    this.kept = [wrap(near), wrap(place)];
    this.tidy();
    for (const k of [near - 1, near, near + 1]) {
      if (!streamer.isReal(k)) continue;
      if (streamer.layer(k)?.level.still === false) this.outdated.add(wrap(k));
      else this.outdated.delete(wrap(k));
    }
    for (const k of [near, near + 1, near - 1]) if (!streamer.layer(k)) this.want(wrap(k), 'small', k === near);
    // The files of the level come first. Once they are here only the graphics card is waited for, which may take long, and
    // the large still makes good use of that time. On a slow machine it is the small one again.
    if ((goal !== null || settle > 0) && !streamer.isReal(place) && streamer.hasFiles(place) && this.quality !== 'low') {
      this.want(wrap(place), 'full');
    }
    // The real level comes first, unless there is none to wait for.
    if (!streamer.isReal(near) && !streamer.isLost(near)) return;
    if (settle > 0.2) this.want(wrap(near), 'full');
    if (settle > 0.5) for (let i = 1; i < COUNT; i += 1) this.want(wrap(near + i), 'small');
  }

  private async load(url: string, signal: AbortSignal): Promise<Texture> {
    const image = await createImageBitmap(await fetchFile(url, { signal }), { colorSpaceConversion: 'none' });
    signal.throwIfAborted();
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
    for (const [url, still] of this.stills) this.drop(url, still);
  }
}
