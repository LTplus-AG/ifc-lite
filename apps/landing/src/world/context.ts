/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Loads files for one level: GLB with meshopt, textures in the right colour space, baked light wired to UV 1. */
import {
  LinearFilter,
  LinearMipmapLinearFilter,
  Material,
  Mesh,
  NoColorSpace,
  Object3D,
  RepeatWrapping,
  ClampToEdgeWrapping,
  SRGBColorSpace,
  Texture,
  WebGLRenderer,
} from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import files, { folders } from 'virtual:world-files';
import { fetchFile } from './again.js';
import type { Turn } from './building.js';
import type { LevelContext, Quality } from './contract.js';

const available = new Set<string>(files);
const root = `${import.meta.env.BASE_URL}world/`;

/** `site/plate.avif` becomes `site/plate-s.avif` when that exists and quality is low. */
export function assetUrl(path: string, quality: Quality): string {
  const clean = path.replace(/^\/+/, '').replace(/^world\//, '');
  const small = clean.replace(/(\.[a-z0-9]+)$/i, '-s$1');
  const file = quality === 'low' && available.has(small) ? small : clean;
  return root + file.replace(/^[^/]+/, (folder) => folders[folder] ?? folder);
}

export const hasAsset = (path: string): boolean => available.has(path);

let unpacking = false;

type LightMapped = Material & { lightMap: Texture | null; lightMapIntensity: number };
const takesLightMap = (material: Material): material is LightMapped => 'lightMap' in material;

export interface ContextOptions {
  renderer: WebGLRenderer;
  quality: Quality;
  signal: AbortSignal;
  turn?: Turn;
  invalidate(): void;
  /** Called with false when a file is asked for and true when it has arrived. */
  onFile?(finished: boolean): void;
}

/**
 * One context per level load. Textures it made are released by `release()`, which the engine calls after the
 * level's own `dispose()`.
 */
export function createContext(options: ContextOptions): LevelContext & { release(): void } {
  const { renderer, quality, signal } = options;
  const textures = new Map<string, Promise<Texture>>();
  if (!unpacking) {
    // Off the main thread: a large mesh would hold up a frame or two.
    unpacking = true;
    MeshoptDecoder.useWorkers(2);
  }
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const anisotropy = Math.min(quality === 'low' ? 2 : 8, renderer.capabilities.getMaxAnisotropy());

  const read = async (url: string): Promise<Blob> => {
    options.onFile?.(false);
    const data = await fetchFile(url, { signal });
    options.onFile?.(true);
    return data;
  };

  const load = async (url: string, kind: 'color' | 'data' | 'light'): Promise<Texture> => {
    const blob = await read(url);
    const image = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    signal.throwIfAborted();
    const texture = new Texture(image);
    texture.name = url;
    // Bitmaps cannot be flipped on upload, and glTF counts V from the top: both ask for the same thing.
    texture.flipY = false;
    texture.colorSpace = kind === 'data' ? NoColorSpace : SRGBColorSpace;
    texture.wrapS = texture.wrapT = kind === 'light' ? ClampToEdgeWrapping : RepeatWrapping;
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.anisotropy = anisotropy;
    texture.needsUpdate = true;
    return texture;
  };

  const texture: LevelContext['texture'] = (path, kind) => {
    const url = assetUrl(path, quality);
    const key = `${kind} ${url}`;
    let pending = textures.get(key);
    if (!pending) {
      textures.set(key, (pending = load(url, kind)));
      // A level that is loaded once more must ask again for what it did not get.
      pending.catch(() => textures.delete(key));
    }
    return pending;
  };

  const gltf = async (path: string): Promise<GLTF> => {
    const url = assetUrl(path, quality);
    const data = await (await read(url)).arrayBuffer();
    const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
    const result = await loader.parseAsync(data, url.slice(0, url.lastIndexOf('/') + 1));
    signal.throwIfAborted();
    await wireLight(result.scene, folder, texture);
    return result;
  };

  return {
    renderer,
    quality,
    signal,
    turn: options.turn,
    invalidate: options.invalidate,
    asset: (path) => assetUrl(path, quality),
    gltf,
    texture,
    release() {
      for (const pending of textures.values()) {
        pending.then(
          (made) => {
            made.dispose();
            if (made.image instanceof ImageBitmap) made.image.close();
          },
          () => undefined, // Let go of while loading: nothing to free, and the level has reported the failure.
        );
      }
      textures.clear();
    },
  };
}

/**
 * A material with `extras.lightMapIntensity` gets its lightmap: the file `extras.lightMap` names, or
 * `<object>-lm.webp`, beside the GLB. The baked value is reflected light for a white surface; three wants
 * irradiance, which is pi times that, and divides by pi again when it shades.
 */
async function wireLight(scene: Object3D, folder: string, texture: LevelContext['texture']): Promise<void> {
  const jobs: Promise<void>[] = [];
  const made = new Map<string, Material>();
  const wire = (material: Material, object: Object3D): Material => {
    const { lightMapIntensity, lightMap } = material.userData as { lightMapIntensity?: number; lightMap?: string };
    if (lightMapIntensity === undefined || !takesLightMap(material)) return material;
    // GLTFLoader names a mesh with several materials `name_1`, `name_2`; the bake belongs to the whole object.
    const owner = object.parent && !(object.parent instanceof Mesh) && /_\d+$/.test(object.name) && object.parent.name
      && object.name.startsWith(object.parent.name) ? object.parent.name : object.name;
    const file = folder + (lightMap ?? `${owner}-lm.webp`);
    const key = `${material.uuid} ${file}`;
    const known = made.get(key);
    if (known) return known;
    const own = material.clone() as LightMapped;
    made.set(key, own);
    jobs.push(
      texture(file, 'light').then((map) => {
        map.channel = 1;
        own.lightMap = map;
        own.lightMapIntensity = lightMapIntensity * Math.PI;
        own.needsUpdate = true;
      }),
    );
    return own;
  };
  scene.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    const current = object.material as Material | Material[];
    object.material = Array.isArray(current) ? current.map((m) => wire(m, object)) : wire(current, object);
  });
  await Promise.all(jobs);
}
