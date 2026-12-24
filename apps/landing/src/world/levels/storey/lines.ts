/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Dimension lines in the section plane, measured from the building grid in anchors.json. */
import { Color, type Object3D, type Vector3 } from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import anchors from '../../../../world/anchors.json';

type Point = readonly [number, number];

/** Figures as a plotter draws them: strokes on a grid four wide and six high, baseline at 0. */
const FIGURES: Record<string, Point[][]> = {
  0: [[[1, 0], [0, 1], [0, 5], [1, 6], [3, 6], [4, 5], [4, 1], [3, 0], [1, 0]]],
  1: [[[0.8, 4.8], [2.2, 6], [2.2, 0]]],
  2: [[[0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [0, 0], [4, 0]]],
  3: [[[0, 6], [4, 6], [2, 3.6], [3, 3.6], [4, 2.6], [4, 1], [3, 0], [1, 0], [0, 1]]],
  4: [[[3, 0], [3, 6], [0, 2], [4, 2]]],
  5: [[[4, 6], [0.5, 6], [0.2, 3.4], [1, 3.8], [3, 3.8], [4, 2.8], [4, 1], [3, 0], [1, 0], [0, 0.8]]],
  6: [[[3.6, 6], [2, 6], [0, 3], [0, 1], [1, 0], [3, 0], [4, 1], [4, 2.6], [3, 3.6], [1, 3.6], [0, 2.6]]],
  7: [[[0, 6], [4, 6], [1.4, 0]]],
  8: [[[1, 3.3], [0, 4.2], [0, 5.2], [1, 6], [3, 6], [4, 5.2], [4, 4.2], [3, 3.3], [1, 3.3], [0, 2.3], [0, 1], [1, 0], [3, 0], [4, 1], [4, 2.3], [3, 3.3]]],
  9: [[[4, 3.4], [3, 2.4], [1, 2.4], [0, 3.4], [0, 5], [1, 6], [3, 6], [4, 5], [4, 3], [2, 0], [0.4, 0]]],
  '.': [[[0.2, 0], [0.5, 0]]],
};
const HEIGHT = 0.5;
const PEN = HEIGHT / 6;
const wide = (character: string): number => (character === '.' ? 1.9 : 5.6);

/** One chain of dimensions: a line, a tick at every stop and the lengths between them. IFC metres. */
interface Chain {
  /** Runs along x or y at this value of the other axis. */
  along: 'x' | 'y';
  at: number;
  stops: number[];
  /** Which way the figures read along the axis, and on which side of the line they stand. */
  reads: 1 | -1;
}

const { bay, footprint } = anchors.building;
const grid = ([from = 0, to = 0]: number[]): number[] => Array.from({ length: Math.round((to - from) / bay) + 1 }, (_, i) => from + i * bay);
const ends = ([from = 0, to = 0]: number[]): number[] => [from, to];
const north = footprint.y[1] ?? 0;
const east = footprint.x[1] ?? 0;

/** The two sides away from the visitor, where nothing stands in front of them. */
const CHAINS: readonly Chain[] = [
  { along: 'x', at: north + 1.1, stops: grid(footprint.x), reads: 1 },
  { along: 'x', at: north + 2.2, stops: ends(footprint.x), reads: 1 },
  { along: 'y', at: east + 1.1, stops: grid(footprint.y), reads: -1 },
  { along: 'y', at: east + 2.2, stops: ends(footprint.y), reads: -1 },
];

/** Line segments of a chain as pairs of IFC points in the plane. */
function trace(chain: Chain): Point[] {
  const out: Point[] = [];
  const point = (along: number, across: number): Point => (chain.along === 'x' ? [along, chain.at + across] : [chain.at + across, along]);
  const { stops, reads } = chain;
  const first = stops[0] ?? 0;
  const last = stops[stops.length - 1] ?? 0;
  out.push(point(first - 0.35, 0), point(last + 0.35, 0));
  for (const stop of stops) {
    out.push(point(stop, -0.75), point(stop, 0.3));
    out.push(point(stop - 0.17, -0.17), point(stop + 0.17, 0.17));
  }
  // Figures stand on the far side of their line, seen from where they read upright.
  const up = chain.along === 'x' ? reads : -reads;
  for (let i = 1; i < stops.length; i += 1) {
    const a = stops[i - 1] ?? 0;
    const b = stops[i] ?? 0;
    const text = (b - a).toFixed(2);
    let pen = -([...text].reduce((sum, c) => sum + wide(c), 0) - 1.6) / 2;
    for (const character of text) {
      for (const stroke of FIGURES[character] ?? []) {
        const at = ([x, y]: Point): Point => point((a + b) / 2 + (pen + x) * PEN * reads, up * (0.18 + y * PEN));
        for (let k = 1; k < stroke.length; k += 1) {
          const from = stroke[k - 1];
          const to = stroke[k];
          if (from && to) out.push(at(from), at(to));
        }
      }
      pen += wide(character);
    }
  }
  return out;
}

export interface Dimensions {
  object: Object3D;
  /** `drawn`: as ink on paper. The drawing finds its lines by steps in depth, so they have to leave theirs. */
  show(opacity: number, drawn: boolean): void;
  dispose(): void;
}

/** Share of the picture's height, so the lines are as strong as those in the still on every screen, but never so thin that they break up. */
const WIDTH = 1.75 / 1440;
/** In the drawing two pixels, or a line that falls between pixels breaks into dots. */
const DRAWN = 2;

/** `height` is the section plane in IFC metres, `origin` the level's place in the building. */
export function dimensions(height: number, origin: Vector3): Dimensions {
  const positions: number[] = [];
  for (const chain of CHAINS) {
    for (const [x, y] of trace(chain)) positions.push(x - origin.x, height - origin.y, -y - origin.z);
  }
  const geometry = new LineSegmentsGeometry().setPositions(positions);
  const material = new LineMaterial({ color: new Color(1.7, 1.7, 1.66), linewidth: 1, transparent: true, depthWrite: false });
  const object = new LineSegments2(geometry, material);
  object.name = 'dimensions';
  object.renderOrder = 5;
  object.frustumCulled = false;
  let ink = false;
  object.onBeforeRender = (renderer) => {
    LineSegments2.prototype.onBeforeRender.call(object, renderer);
    material.linewidth = ink ? DRAWN : Math.max(1.2, WIDTH * material.resolution.y);
  };
  return {
    object,
    show(opacity, drawn) {
      material.depthWrite = drawn && opacity > 0.5;
      ink = drawn;
      material.opacity = opacity;
      object.visible = opacity > 0.004;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
