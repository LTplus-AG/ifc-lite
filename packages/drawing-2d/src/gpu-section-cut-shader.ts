/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WGSL compute shader for GPU section cutting: one invocation per triangle
 * intersects it with the section plane and appends a projected segment.
 */

export const SECTION_CUT_SHADER = /* wgsl */ `
  struct Triangle {
    v0: vec3<f32>,
    v1: vec3<f32>,
    v2: vec3<f32>,
    entityId: u32,
  }

  struct Plane {
    normal: vec3<f32>,
    distance: f32,
    // Projection axes for 2D output
    axisU: u32,  // 0=x, 1=y, 2=z
    axisV: u32,
    flipU: f32,  // 1.0 or -1.0
    triangleCount: u32,
  }

  struct Segment {
    p0_3d: vec3<f32>,
    _pad0: f32,
    p1_3d: vec3<f32>,
    _pad1: f32,
    p0_2d: vec2<f32>,
    p1_2d: vec2<f32>,
    entityId: u32,
    valid: u32,
  }

  @group(0) @binding(0) var<storage, read> triangles: array<Triangle>;
  @group(0) @binding(1) var<uniform> plane: Plane;
  @group(0) @binding(2) var<storage, read_write> segments: array<Segment>;
  @group(0) @binding(3) var<storage, read_write> segmentCount: atomic<u32>;

  const EPSILON: f32 = 1e-7;

  fn signedDistance(point: vec3<f32>) -> f32 {
    return dot(point, plane.normal) - plane.distance;
  }

  fn edgeIntersection(v0: vec3<f32>, v1: vec3<f32>, d0: f32, d1: f32) -> vec3<f32> {
    let t = d0 / (d0 - d1);
    return mix(v0, v1, t);
  }

  fn sideTransitionPoint(
    a: vec3<f32>,
    b: vec3<f32>,
    da: f32,
    db: f32,
    sa: bool,
  ) -> vec3<f32> {
    if (sa) {
      if (abs(db) <= EPSILON) {
        return b;
      }
    } else if (abs(da) <= EPSILON) {
      return a;
    }
    return edgeIntersection(a, b, da, db);
  }

  fn projectTo2D(p: vec3<f32>) -> vec2<f32> {
    var coords: array<f32, 3>;
    coords[0] = p.x;
    coords[1] = p.y;
    coords[2] = p.z;

    let u = coords[plane.axisU] * plane.flipU;
    let v = coords[plane.axisV];
    return vec2<f32>(u, v);
  }

  @compute @workgroup_size(64)
  fn main(@builtin(global_invocation_id) id: vec3<u32>) {
    let triIdx = id.x;
    if (triIdx >= plane.triangleCount || triIdx >= arrayLength(&triangles)) {
      return;
    }

    let tri = triangles[triIdx];

    // Signed distances from plane
    let d0 = signedDistance(tri.v0);
    let d1 = signedDistance(tri.v1);
    let d2 = signedDistance(tri.v2);

    // Match CPU plane-side.ts: classify each vertex against the viewed side
    // (viewed = -plane.flipU: +1 when flipped, -1 when unflipped) so an
    // on-plane vertex lands on the far side and exactly two edges transition
    // regardless of cyclic vertex order.
    let viewed = -plane.flipU;
    let s0 = d0 * viewed > EPSILON;
    let s1 = d1 * viewed > EPSILON;
    let s2 = d2 * viewed > EPSILON;

    // No intersection if all vertices lie on the same side
    if (s0 == s1 && s1 == s2) {
      return;
    }

    // Find intersection points along the two edges that change side
    var points: array<vec3<f32>, 2>;
    var count: u32 = 0u;

    // Edge v0-v1
    if (s0 != s1) {
      points[count] = sideTransitionPoint(tri.v0, tri.v1, d0, d1, s0);
      count = count + 1u;
    }

    // Edge v1-v2
    if (s1 != s2) {
      points[count] = sideTransitionPoint(tri.v1, tri.v2, d1, d2, s1);
      count = count + 1u;
    }

    // Edge v2-v0
    if (s2 != s0) {
      points[count] = sideTransitionPoint(tri.v2, tri.v0, d2, d0, s2);
      count = count + 1u;
    }

    if (count >= 2u) {
      // Project to 2D
      let p0_2d = projectTo2D(points[0]);
      let p1_2d = projectTo2D(points[1]);

      // Skip degenerate segments
      let diff = p1_2d - p0_2d;
      if (!(dot(diff, diff) >= EPSILON * EPSILON)) {
        return;
      }

      // Atomically allocate output slot
      let outIdx = atomicAdd(&segmentCount, 1u);

      segments[outIdx].p0_3d = points[0];
      segments[outIdx].p1_3d = points[1];
      segments[outIdx].p0_2d = p0_2d;
      segments[outIdx].p1_2d = p1_2d;
      segments[outIdx].entityId = tri.entityId;
      segments[outIdx].valid = 1u;
    }
  }
`;
