/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Walls and furniture of the storey blend away evenly, down to the floor, before the camera dives below their tops. First
 * comes the floor as if they were gone, then their depth, so no wall shows through another, then what is left of them.
 * Their red cut faces lie down on the floor, so the plan of the storey stays.
 */
import { CustomBlending, Mesh, NormalBlending, OneFactor, ShaderMaterial, ZeroFactor } from 'three';
import type { House } from '../building/house.js';
import { EVERYWHERE } from '../building/materials.js';

/** The house comes after garden, lake and sky, and between them the view of outside.ts. Panes come last: they lie in front of what they mirror over. */
export const BEHIND = 1.5;
const [WHOLE, DEPTH, LIGHT, GLASS] = [2, 3, 4, 5];

/** `section` is the height of the cut. Returns what to call in every frame with the share that is still there. */
export function leaving({ group, motion }: House, section: number): (share: number) => void {
  const solid: Mesh[] = [];
  group.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    if (object.name.startsWith('panes')) object.renderOrder = GLASS;
    else solid.push(object);
  });
  const passes = solid.flatMap((mesh) => {
    const { material } = mesh;
    if (!(material instanceof ShaderMaterial)) return [];
    // The same program, so all passes land on the same depth.
    const { name, defines, vertexShader, fragmentShader, uniforms, side } = material;
    const again = (own: ShaderMaterial['uniforms'], colorWrite: boolean, order: number): Mesh => {
      const pass = new Mesh(mesh.geometry, new ShaderMaterial({ name, defines, vertexShader, fragmentShader, uniforms: { ...uniforms, ...own }, side, colorWrite }));
      pass.renderOrder = order;
      pass.visible = false;
      pass.frustumCulled = mesh.frustumCulled;
      pass.raycast = () => undefined;
      return pass;
    };
    // While they blend, alpha keeps the share of them that is left: merge.ts shows the room behind by it (`thins`).
    Object.assign(material, { blendSrcAlpha: OneFactor, blendDstAlpha: ZeroFactor });
    const extra = [again({ there: { value: 0 }, sink: { value: section } }, true, WHOLE), again({}, false, DEPTH)];
    mesh.add(...extra);
    return [{ mesh, material, extra }];
  });
  return (share) => {
    motion.there.value = share;
    motion.sink.value = share > 0 ? EVERYWHERE : section;
    const between = share > 0 && share < 1;
    for (const { mesh, material, extra } of passes) {
      for (const pass of extra) pass.visible = between;
      material.transparent = between;
      material.blending = between ? CustomBlending : NormalBlending;
      mesh.renderOrder = between ? LIGHT : WHOLE;
    }
  };
}
