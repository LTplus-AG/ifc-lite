/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The route: ten rest poses, each nested in the one before, the first nested in the last. */
export interface Stop {
  id: string;
  /** Exact IFC EXPRESS name of what fills the frame. */
  ifc: string;
  /** Real metres per level unit. */
  unit: number;
  /** This level's origin in the previous level's units and axes (Y up). */
  origin: [number, number, number];
  /** Rest pose: degrees and level units, vertical field of view. Azimuth 0 looks north, positive moves the camera east. */
  azimuth: number;
  elevation: number;
  distance: number;
  fov: number;
  /**
   * How the picture changes on a screen much taller than wide (aspect below UPRIGHT in route.ts), where the pose above
   * would cut the subject off: turned counter-clockwise by so many degrees, drawn at this scale, and moved right and up
   * by so many level units, as the rest camera sees it. The camera does it, so the level itself never changes.
   */
  upright?: { turn: number; scale: number; right: number; up: number };
  /**
   * A closer look on the way to the next stop: the camera goes nearer by a share of its distance, and shows the subject
   * lower by a share of what is left. It builds up and dies down across these parts of the way; both rest poses stay.
   */
  onward?: { closer: number; down: number; in: [number, number]; out: [number, number] };
}

export const STOPS: readonly Stop[] = [
  { id: 'site', ifc: 'IfcSite', unit: 1000, origin: [0, 0, 0], azimuth: -202, elevation: 11, distance: 17, fov: 36 },
  { id: 'city', ifc: 'IfcFacility', unit: 10, origin: [0, 0, 0], azimuth: -72, elevation: 13, distance: 60, fov: 37, onward: { closer: 0.2, down: 0.07, in: [0.04, 0.4], out: [0.42, 0.86] } },
  { id: 'building', ifc: 'IfcBuilding', unit: 1, origin: [0.76, 0.12, -0.26], azimuth: 18, elevation: 1.9, distance: 100, fov: 24, upright: { turn: 0, scale: 0.62, right: 5.1, up: 3.4 } },
  { id: 'storey', ifc: 'IfcBuildingStorey', unit: 1, origin: [-5.7, 5.6, 5.9], azimuth: -60, elevation: 52, distance: 49, fov: 35, upright: { turn: 45, scale: 0.85, right: 0, up: 12.5 } },
  { id: 'space', ifc: 'IfcSpace', unit: 1, origin: [6.3, 1.2, 0.1], azimuth: -122, elevation: -0.5, distance: 4.8, fov: 42 },
  { id: 'node', ifc: 'IfcElementAssembly', unit: 0.1, origin: [1.4, 1.35, -0.15], azimuth: -48, elevation: 2, distance: 9, fov: 35 },
  { id: 'bolt', ifc: 'IfcMechanicalFastener', unit: 0.01, origin: [-0.770432, 0.7, 0.735238], azimuth: -50, elevation: 20, distance: 11, fov: 35, upright: { turn: 0, scale: 0.68, right: 0.39, up: 1.11 } },
  { id: 'mesh', ifc: 'IfcTriangulatedFaceSet', unit: 0.001, origin: [-0.7434, 1.06636, 1.01249], azimuth: -38, elevation: 28, distance: 12, fov: 35, upright: { turn: 12, scale: 0.6, right: -0.9, up: 1 } },
  { id: 'point', ifc: 'IfcCartesianPoint', unit: 0.0001, origin: [-0.11, 0, 0.475], azimuth: 0, elevation: 33, distance: 12, fov: 35 },
  { id: 'bits', ifc: 'IfcProject', unit: 2.55e-8, origin: [0.0002295, -0.7631135, -3.050907], azimuth: -14, elevation: 42, distance: 36, fov: 35 },
];
