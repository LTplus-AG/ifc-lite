// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Meshes whose edge pairing alone decides the winding propagation (#16045).
//!
//! The proof is made on the welded corners of the mesh being oriented, after
//! every transform, merge and cut, so there is no certificate to invalidate.
//! Consistent is not outward: the facing step still runs on such a mesh.

use super::adjacency::EdgeAdjacency;

/// The links of a mesh whose every component is closed and consistently wound:
/// all `3 * triangles` half-edges are in opposed pairs. A collapsed edge is
/// never pushed, and a boundary edge, a same-direction pair or a third
/// incidence leaves a half-edge outside the count, so each refuses the proof.
#[inline]
pub(super) fn links(edges: &EdgeAdjacency, triangles: usize) -> Option<&[u32]> {
    let (links, opposed) = edges.opposed_links()?;
    (triangles > 0 && opposed * 2 == triangles * 3).then_some(links)
}

/// Drain `stack` over certified `links` into `comp`, in the order the winding
/// propagation visits: last found first, each triangle's edges in source order.
/// No flip or contradiction can arise, so none is looked for.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn collect(links: &[u32], visited: &mut [bool], comp: &mut Vec<usize>, stack: &mut Vec<usize>) {
    while let Some(t) = stack.pop() {
        comp.push(t);
        for &link in &links[t * 3..t * 3 + 3] {
            let nb = (link / 3) as usize;
            if !visited[nb] {
                visited[nb] = true;
                stack.push(nb);
            }
        }
    }
}

#[cfg(test)]
#[path = "certified_tests.rs"]
mod tests;
