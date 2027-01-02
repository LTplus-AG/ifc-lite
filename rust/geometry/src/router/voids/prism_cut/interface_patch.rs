// SPDX-License-Identifier: MPL-2.0
//! Cancel exactly coincident interface patches before decomposing a torn recess (#11604).

use super::cut::cut_prism;
use super::checks::result_volume_within_bounds;
use super::driver::{finish_prism, PrismCut};
use crate::program::openings::execute::Execution;
use crate::router::voids::VoidContext;
use super::frame::PrismFrame;
use super::kit::V3;
use super::ptri::ptris_from_mesh;
use crate::kernel::{predicates::orient3d_explicit, Sign};
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use crate::router::voids::aligned_bodies::shell;
use crate::Mesh;
use rustc_hash::{FxHashMap, FxHashSet};

const EXACT: VertexKey = VertexKey::BitsZeroFolded;
const MM: VertexKey = VertexKey::GridMul(1e3);

pub(super) fn recut(host: &Mesh, torn: &Mesh, pf: &PrismFrame, boxes: &[(V3, V3)]) -> Option<Mesh> {
    if ![MM, EXACT].into_iter().all(|key| {
        EdgeLedger::build(torn, key, Degenerate::SkipTriangle).has_unbalanced_shared_edge()
    }) {
        return None;
    }
    let skin = ptris_from_mesh(&without_shared_quad(host)?)?;
    let tris = cut_prism(&skin, pf, [None; 2]).ok()?;
    let (recut, _) = finish_prism(host, &tris, boxes, true).ok()?;
    if !result_volume_within_bounds(host, &recut, pf.volume()) {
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
pub(in crate::router::voids) fn without_shared_quad(host: &Mesh) -> Option<Mesh> {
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
    Some(shell(host, &exterior))
}

impl PrismCut {
    /// A directed-closed cut can still carry both sides of the internal
    /// interface. Only retry a single completed opening on a proven shared
    /// quad. A partial pass must keep its residual and telemetry intact.
    pub(in crate::router::voids) fn repair_interface(
        execution: &Execution,
        host: &Mesh,
        cut: &Mesh,
        ctx: &VoidContext,
    ) -> Option<Mesh> {
        let outer = without_shared_quad(host)?;
        let ledger = |key| EdgeLedger::build(cut, key, Degenerate::SkipTriangle);
        let mm = ledger(MM);
        let exact = ledger(EXACT);
        if !mm.directed_closed() || !exact.directed_closed() {
            return None;
        }
        // Two touching solids can legitimately use a shared edge four times.
        // A fifth use means a shell also touches itself. A narrow wedge can
        // instead put two distinct stored edges into one rounded cell.
        let max_uses = |edges: &EdgeLedger| {
            edges.edges().map(|(a, b)| {
                let (f, r) = edges.directed_uses(a, b);
                f + r
            }).max().unwrap_or(0)
        };
        let rounded_uses = max_uses(&mm);
        if rounded_uses <= 4 {
            if rounded_uses != 4 || max_uses(&exact) != 4
                || mm.multiplicity_defects().over_used <= exact.multiplicity_defects().over_used
            {
                return None;
            }
            return cancel_cut_interface(cut);
        }

        // Run the same guarded prism pass on the exterior. Its telemetry
        // belongs to an internal retry, not a second authored opening.
        let (retry, _telemetry) = crate::telemetry_transaction::capture(|| {
            execution.try_prism_cut_guarded(&outer, ctx, false)
        });
        let Self::Direct(recut, None) = retry? else { return None };
        (result_volume_within_bounds(cut, &recut, 0.0)
            && [EXACT, MM].into_iter().all(|key| {
                EdgeLedger::build(&recut, key, Degenerate::SkipTriangle).strictly_paired()
            }))
        .then_some(recut)
    }
}

/// #14853: at a grazing jamb the exposed floor can overlap an internal
/// pair of faces. Cancel only reverse copies with identical stored corners.
/// This preserves the oriented volume and every distinct skin vertex.
fn cancel_cut_interface(cut: &Mesh) -> Option<Mesh> {
    let point = |i: u32| EXACT.point(std::array::from_fn(|k| cut.positions[3 * i as usize + k]));
    let mut unmatched = FxHashMap::<_, usize>::default();
    let mut keep = vec![true; cut.indices.len() / 3];
    for (index, tri) in cut.indices.chunks_exact(3).enumerate() {
        let mut face = [point(tri[0])?, point(tri[1])?, point(tri[2])?];
        if face[0] == face[1] || face[1] == face[2] || face[0] == face[2] {
            return None;
        }
        let first = (0..3).min_by_key(|&i| face[i])?;
        face.rotate_left(first);
        let [a, b, c] = face;
        if let Some(other) = unmatched.remove(&[a, c, b]) {
            keep[other] = false;
            keep[index] = false;
        } else if unmatched.insert(face, index).is_some() {
            return None;
        }
    }
    if unmatched.is_empty() || unmatched.len() == keep.len() {
        return None;
    }
    let indices: Vec<_> = cut.indices.chunks_exact(3).zip(keep)
        .filter_map(|(tri, retain)| retain.then_some(tri)).flatten().copied().collect();
    if !EdgeLedger::build_raw(&cut.positions, &indices, EXACT, Degenerate::Reject).strictly_paired()
        || !EdgeLedger::build_raw(&cut.positions, &indices, MM, Degenerate::SkipTriangle).directed_closed()
    {
        return None;
    }
    let exterior = shell(cut, &indices);
    result_volume_within_bounds(cut, &exterior, 0.0).then_some(exterior)
}
