/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The new building as the quarter's sun sees it: one box a storey, as high as levels/building has let it rise. */
import { BoxGeometry, Group, type Material, Mesh } from 'three';
import anchors from '../../../../world/anchors.json';
import { heightAt } from '../building/rise.js';

const { storeys, roof } = anchors.building;
const [WEST, SOUTH, NORTH] = [-13, -6.5, 6.5];

export interface RisingHouse {
  root: Group;
  /** Metres that stand at this t of the city level. */
  height: number;
  /** Returns whether anything changed. */
  update(t: number): boolean;
  dispose(): void;
}

export function risingHouse(solid: Material, unit: number): RisingHouse {
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const box = new BoxGeometry(1, 1, 1).translate(0.5, 0.5, 0.5);
  // The files of the other houses bring none either. With them it would need a program of its own.
  box.deleteAttribute('normal');
  const root = new Group();
  root.scale.setScalar(1 / unit);
  const boxes = storeys.map(({ elevation, eastEdge }) => {
    const mesh = new Mesh(box, solid);
    mesh.position.set(WEST, elevation, SOUTH);
    mesh.scale.set(eastEdge - WEST, 1, NORTH - SOUTH);
    mesh.frustumCulled = false;
    root.add(mesh);
    return mesh;
  });
  const house: RisingHouse = {
    root,
    height: -1,
    update(t) {
      const height = Math.min(roof, heightAt(t - 1, calm.matches));
      if (height === house.height) return false;
      house.height = height;
      storeys.forEach(({ elevation }, k) => {
        const top = storeys[k + 1]?.elevation ?? roof;
        const stands = Math.min(top, height) - elevation;
        boxes[k].visible = stands > 0.01;
        boxes[k].scale.y = Math.max(0.01, stands);
      });
      return true;
    },
    dispose() { box.dispose(); },
  };
  return house;
}
