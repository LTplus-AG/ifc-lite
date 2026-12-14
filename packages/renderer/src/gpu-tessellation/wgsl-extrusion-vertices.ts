/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export const wgslExtrusionVertices = /* wgsl */ `
fn readExtrusionVertex(v: u32, lane: u32) -> vec3<f32> {
  let o = v * VERTEX_WORDS + lane;
  return vec3<f32>(bitcast<f32>(outVerts[o]), bitcast<f32>(outVerts[o + 1u]), bitcast<f32>(outVerts[o + 2u]));
}

// Read the cap positions verbatim. Evaluating the same transform again
// in a side-wall loop can round differently after compiler contraction.
fn writeExtrusionSideFromCaps(
  v: u32, bot: u32, top: u32, a: u32, b: u32, n0: vec3<f32>, n1: vec3<f32>, entityId: u32,
) {
  writeVertex(v + 0u, readExtrusionVertex(bot + a, 0u), n0, entityId);
  writeVertex(v + 1u, readExtrusionVertex(bot + b, 0u), n1, entityId);
  writeVertex(v + 2u, readExtrusionVertex(top + b, 0u), n1, entityId);
  writeVertex(v + 3u, readExtrusionVertex(top + a, 0u), n0, entityId);
}

fn extrusionTriangleFacesForward(a: u32, b: u32, c: u32, flip: bool) -> bool {
  let p = readExtrusionVertex(a, 0u);
  let ab = readExtrusionVertex(b, 0u) - p;
  let ac = readExtrusionVertex(c, 0u) - p;
  let alignedArea = dot(cross(ab, ac), readExtrusionVertex(a, 3u)) * select(1.0, -1.0, flip);
  // Check the positions actually stored in the vertex buffer. Large world
  // coordinates can collapse or invert a triangle that was valid in 2D.
  return alignedArea > 0.0 && alignedArea < 3.402823e38;
}


fn extrusionTrianglesFaceForward(first: u32, end: u32) -> bool {
  for (var i = first; i + 2u < end; i += 3u) {
    if (!extrusionTriangleFacesForward(outIndices[i], outIndices[i + 1u], outIndices[i + 2u], false)) {
      return false;
    }
  }
  return true;
}
`;
