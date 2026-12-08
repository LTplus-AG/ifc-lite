// SPDX-License-Identifier: MPL-2.0
//! Cancel exactly coincident interface patches before decomposing a torn recess (#11604).

use super::cut::cut_prism;
use super::driver::finish_prism;
use super::frame::PrismFrame;
use super::kit::V3;
use super::ptri::{ptris_from_mesh, PTri};
use crate::kernel::{predicates::orient3d_explicit, Sign};
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use crate::router::voids::aligned_bodies::shell;
use crate::Mesh;
use rustc_hash::FxHashSet;

const EXACT: VertexKey = VertexKey::BitsZeroFolded;
const MM: VertexKey = VertexKey::GridMul(1e3);

pub(super) fn recut(host: &Mesh, torn: &Mesh, pf: &PrismFrame, boxes: &[(V3, V3)]) -> Option<Mesh> {
    if ![MM, EXACT].into_iter().all(|key| {
        EdgeLedger::build(torn, key, Degenerate::SkipTriangle).has_unbalanced_shared_edge()
    }) {
        return None;
    }
    let skin = without_shared_quad(host)?;
    let tris = cut_prism(&skin, pf, [None; 2]).ok()?;
    let (recut, _) = finish_prism(host, &tris, boxes, true).ok()?;
    if !super::checks::result_volume_within_bounds(host, &recut, pf.volume()) {
        return None;
    }
    [EXACT, MM].into_iter().all(|key| {
        EdgeLedger::build(&recut, key, Degenerate::SkipTriangle).strictly_paired()
    }).then_some(recut)
}

/// Two closed shells must meet at exactly four stored corners. Removing
/// their coplanar faces must leave every exterior edge paired once each
/// way. Together these checks prove the removed patch has zero oriented
/// boundary and lies in a single plane, regardless of its diagonals.
fn without_shared_quad(host: &Mesh) -> Option<Vec<PTri>> {
    let ranges = EdgeLedger::closed_shell_ranges(host)?;
    let [first, second] = ranges.as_slice() else { return None };
    let point = |i: u32| -> [f32; 3] {
        std::array::from_fn(|k| host.positions[3 * i as usize + k])
    };
    let first_points: FxHashSet<_> = host.indices[first.clone()].iter()
        .map(|&i| EXACT.point(point(i))).collect();
    let mut shared = Vec::new();
    for &index in &host.indices[second.clone()] {
        let p = point(index);
        if first_points.contains(&EXACT.point(p)) && !shared.contains(&p) {
            shared.push(p);
            if shared.len() > 4 { return None; }
        }
    }
    let corners: [[f32; 3]; 4] = shared.try_into().ok()?;
    let [a, b, c, d] = corners.map(|p| p.map(f64::from));
    if orient3d_explicit(a, b, c, d) != Sign::Zero {
        return None;
    }
    let mut exterior = Vec::with_capacity(host.indices.len());
    for range in ranges {
        let mut removed = 0;
        for tri in host.indices[range].chunks_exact(3) {
            if tri.iter().all(|&i| corners.contains(&point(i))) {
                removed += 1;
            } else {
                exterior.extend_from_slice(tri);
            }
        }
        if removed != 2 { return None; }
    }
    if !EdgeLedger::build_raw(&host.positions, &exterior, EXACT, Degenerate::Reject).strictly_paired() {
        return None;
    }
    ptris_from_mesh(&shell(host, &exterior))
}
