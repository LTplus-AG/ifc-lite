/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Tessellates the file with our own kernel and writes a GLB with one node per IFC element. */
import { Document, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { meshopt } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import type { Material } from '@gltf-transform/core';
import { GeometryProcessor } from '@ifc-lite/geometry';
import { shade } from './shade.ts';
import type { Element, Model } from './model.ts';
import { STYLES } from './styles.ts';
import type { Style } from './styles.ts';

export interface Part { style: Style; positions: Float32Array<ArrayBuffer>; normals: Float32Array<ArrayBuffer>; indices: Uint32Array<ArrayBuffer> }
export interface Bounds { min: [number, number, number]; max: [number, number, number] }

const rgbKey = (rgb: ArrayLike<number>): string => [0, 1, 2].map((i) => Math.round(rgb[i] * 255)).join();
const STYLE_BY_RGB = new Map(Object.values(STYLES).map((style) => [rgbKey(style.rgb), style]));

/** Smooth below this many degrees; a bolt head has a 30 degree chamfer that must stay crisp. */
const creaseOf = (type: string | undefined): number => (type === 'IfcMechanicalFastener' ? 20 : 38);

/** The kernel's meshes, Y up in metres, merged per element and surface style. `elements` maps an express id to its type. */
export async function tessellate(bytes: Uint8Array, elements: ReadonlyMap<number, string>): Promise<Map<number, Part[]>> {
  const processor = new GeometryProcessor({ enableInstancing: false });
  try {
    await processor.init();
    const { meshes, coordinateInfo } = await processor.process(bytes);
    const shift = coordinateInfo?.originShift;
    if (shift && (shift.x || shift.y || shift.z)) throw new Error(`The kernel moved the model by ${JSON.stringify(shift)}`);
    const byElement = new Map<number, Map<Style, { positions: number[]; indices: number[] }>>();
    for (const mesh of meshes) {
      if (!elements.has(mesh.expressId)) continue;
      const style = STYLE_BY_RGB.get(rgbKey(mesh.color));
      if (!style) throw new Error(`#${mesh.expressId} has an unknown colour ${rgbKey(mesh.color)}`);
      let parts = byElement.get(mesh.expressId);
      if (!parts) byElement.set(mesh.expressId, parts = new Map());
      let part = parts.get(style);
      if (!part) parts.set(style, part = { positions: [], indices: [] });
      const base = part.positions.length / 3;
      const p = mesh.positions;
      const o = mesh.origin ?? [0, 0, 0];
      for (let i = 0; i < p.length; i += 3) part.positions.push(p[i] + o[0], p[i + 1] + o[1], p[i + 2] + o[2]);
      // The winding is what counts: the kernel's normals point the wrong way inside the flanges of a lying I-section.
      for (const index of mesh.indices) part.indices.push(base + index);
    }
    return new Map([...byElement].map(([id, parts]) => [id, [...parts].map(([style, part]) => ({ style, ...shade(part.positions, part.indices, creaseOf(elements.get(id))) }))]));
  } finally {
    processor.dispose();
  }
}

/** Bounds in IFC axes: x east, y north, z up. */
export function boundsOf(parts: readonly Part[]): Bounds {
  const bounds: Bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const { positions: p } of parts) for (let i = 0; i < p.length; i += 3) {
    [p[i], -p[i + 2], p[i + 1]].forEach((value, k) => {
      bounds.min[k] = Math.min(bounds.min[k], value);
      bounds.max[k] = Math.max(bounds.max[k], value);
    });
  }
  return bounds;
}

const linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

function extrasOf(element: Element): Record<string, string | number> {
  const { id, type, globalId, name, storey, discipline, parent } = element;
  return { expressId: id, type, globalId, name, storey, discipline, ...(parent && { parent: parent.name }) };
}

/** The plain file for tools, and the quantised, meshopt-compressed one for the page; same nodes, same extras. */
export async function writeGlb(model: Model, meshes: ReadonlyMap<number, readonly Part[]>): Promise<{ plain: Uint8Array; web: Uint8Array }> {
  const document = new Document();
  document.getRoot().getAsset().generator = 'IFClite, apps/landing/world/ifc/build.ts';
  const buffer = document.createBuffer();
  const scene = document.createScene('Terrace');
  const materials = new Map<Style, Material>();
  const materialOf = (style: Style): Material => {
    let material = materials.get(style);
    if (!material) {
      const [r, g, b] = style.rgb.map(linear);
      const alpha = 1 - (style.transparency ?? 0);
      material = document.createMaterial(style.name).setBaseColorFactor([r, g, b, alpha])
        .setMetallicFactor(style.metallic ?? 0).setRoughnessFactor(style.roughness).setAlphaMode(alpha < 1 ? 'BLEND' : 'OPAQUE');
      materials.set(style, material);
    }
    return material;
  };
  for (const [name, { id }] of model.storeys) {
    const node = document.createNode(name).setExtras({ expressId: id, type: 'IfcBuildingStorey', name });
    scene.addChild(node);
    for (const element of model.elements) {
      const parts = meshes.get(element.id);
      if (element.storey !== name || !parts) continue;
      const mesh = document.createMesh(element.name);
      for (const part of parts) {
        const vertices = part.positions.length / 3;
        mesh.addPrimitive(document.createPrimitive().setMaterial(materialOf(part.style))
          .setAttribute('POSITION', document.createAccessor().setType('VEC3').setArray(part.positions).setBuffer(buffer))
          .setAttribute('NORMAL', document.createAccessor().setType('VEC3').setArray(part.normals).setBuffer(buffer))
          .setIndices(document.createAccessor().setType('SCALAR').setArray(vertices < 65536 ? new Uint16Array(part.indices) : part.indices).setBuffer(buffer)));
      }
      node.addChild(document.createNode(element.name).setMesh(mesh).setExtras(extrasOf(element)));
    }
  }
  await MeshoptEncoder.ready;
  const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const plain = await io.writeBinary(document);
  await document.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium', quantizePosition: 14, quantizeNormal: 10, quantizationVolume: 'mesh' }));
  return { plain, web: await io.writeBinary(document) };
}
