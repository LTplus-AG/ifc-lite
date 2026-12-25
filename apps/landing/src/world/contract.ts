/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What a level hands the engine, and what the engine hands a level. See world/README.md. */
import type { Box3, Color, Group, Object3D, Texture, WebGLRenderer } from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import type { Turn } from './building.js';
import type { Life } from './life/types.js';

/** `low` is a phone or an integrated GPU that missed its frame budget; assets have a smaller variant for it. */
export type Quality = 'low' | 'medium' | 'high';

/** How the world is drawn: path-traced light, an inked plan drawing, or the triangles themselves. */
export type Mode = 'render' | 'drawing' | 'mesh';

export interface LevelFrame {
  /** Position relative to this level: -1 at the previous level's rest pose, 0 at this one's, 1 at the next one's. */
  t: number;
  /** Seconds since the page started, frozen under reduced motion. */
  time: number;
  dt: number;
  /** Pointer in -1..1, eased, already applied to the camera as a small orbit. */
  pointer: { x: number; y: number };
  mode: Mode;
  /** 0 for the first pass through the world, 1 for the second, and so on. */
  lap: number;
}

/** Look at the rest pose. The engine blends neighbouring looks across a transition. */
export interface LevelLook {
  exposure: number;
  background: Color | Texture;
  fog?: { color: Color; near: number; far: number };
  bloom?: number;
  /** Image-based light for this level's materials, such as a PMREM texture. */
  environment?: { map: Texture; intensity: number };
  /** Depth of field: focus distance in level units and blur strength 0..1. */
  focus?: { distance: number; strength: number };
  /** Contact shading the engine adds, 0 to 1 (default 1). Lower it where the bake already carries the corners. */
  occlusion?: number;
  /** Drawing mode: height between contour lines in level units, for terrain. */
  contours?: number;
  /**
   * Modes this level draws by itself, for things depth cannot show, such as text. In them the engine shows its
   * linear colours as they are, without tone mapping, outlines or wires. Paper is #fcfcfa in drawing mode and
   * the ground is #0e0e0c in mesh mode. `update` may then be called twice for one frame, once per mode.
   */
  paints?: readonly Mode[];
  /** Colour of text laid straight over the picture. */
  ink: 'dark' | 'light';
}

/** A real element under the pointer, with its attributes as the IFC file states them. */
export interface IfcFact {
  expressId: number;
  type: string;
  name: string;
  globalId: string;
  properties?: Array<{ set: string; name: string; value: string }>;
}

export interface Level {
  /** Level units, Y up, origin at the level's focus point. The engine owns its transform. */
  root: Group;
  look: LevelLook;
  update(frame: LevelFrame): void;
  /**
   * How this level hands over, in its own t. It opens over its parent, from its origin outwards, across `in`
   * (default -0.7 to -0.35), and what is left of it gives way to its child across `out` (default 0.6 to 0.9).
   * Both levels are drawn in between, sharing depth. Nothing turns see-through: where the two have the same surface
   * its light blends, elsewhere the cut is clean.
   *
   * `from` says which part of this level goes first across `out`: what is near its child's origin (`near`, the
   * default) or its horizon (`far`, for a landscape, whose hills would otherwise be left hanging in the child's sky).
   *
   * `veil`: this level spreads over its parent by itself. While both are drawn, the alpha its opaque materials write
   * says how much of a surface is there yet: 0 shows the parent, or this level where the parent has already left.
   *
   * `whole`: this level comes in everywhere at the same time, as one even blend across `in`, with what it `replaces`
   * of its parent going in the same blend. This turns see-through, so keep `in` short.
   *
   * `thins`: parts of this level blend away by themselves over its child. The alpha its opaque materials write says how
   * much of a surface is left: the child behind shows through by the rest.
   */
  fade?: { in?: [number, number]; out?: [number, number]; from?: 'near' | 'far'; veil?: boolean; whole?: boolean; thins?: boolean };
  /**
   * Only for the last level, which holds the window onto the first one. In its own t: the live scene replaces what
   * this level painted in the window across `appear` (default 0.44 to 0.6), and fills the frame across `flood`
   * (default 0.78 to 0.93). Paint a filtered picture there and appear later while the window is a few pixels wide.
   */
  portal?: { appear?: [number, number]; flood?: [number, number] };
  /**
   * For a stop the camera can only reach through walls. Across this stretch of its own t (for example -0.5 to -0.3)
   * a section plane moves to where the camera will come to rest, and stays there until it arrives: whatever stands
   * between the camera and that place, in this level or its parent, is cut away.
   */
  clears?: [number, number];
  /** The part of the parent this level takes the place of, in this level's units: parent surfaces inside it yield. */
  replaces?: Box3;
  /**
   * False while the level shows something its plate does not, such as a file the visitor opened. Read every frame.
   * The plate is then gone at once, and stays away while the level is unloaded, until it is back and says otherwise.
   */
  still?: boolean;
  /** What moves over the picture while the visitor stands still; see life/README.md. */
  life?: Life;
  pickables?: Object3D[];
  describe?(object: Object3D, face: number): IfcFact | null;
  dispose(): void;
}

export interface LevelContext {
  renderer: WebGLRenderer;
  quality: Quality;
  /** Resolves a file under public/world/, choosing the smaller variant on `low`. */
  asset(path: string): string;
  gltf(path: string): Promise<GLTF>;
  texture(path: string, kind: 'color' | 'data' | 'light'): Promise<Texture>;
  /** Draws again soon; levels never run their own animation loop. */
  invalidate(): void;
  signal: AbortSignal;
  /** For shaders the level has built while it loads. */
  turn?: Turn;
}

export type LoadLevel = (context: LevelContext) => Promise<Level>;
