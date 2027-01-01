// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Pure geometry predicates and frame transforms for void subtraction.
//! GeometryRouter-free helpers shared by the void orchestrator and probe.

use super::NORMALIZE_EPSILON;
use crate::{Error, Mesh, Point3, Result, Vector3};
use nalgebra::Matrix4;

// The closure / pairing / volume checks live in `mesh_check`; these are the
// names the void path has always called them by.
pub(super) use crate::mesh_check::directed_closed_exact as mesh_is_closed_exact;
pub(super) use crate::mesh_check::undirected_defect_count as topology_defect_count;
pub(crate) use crate::mesh_check::{
    signed_volume as mesh_signed_volume, signed_volume_about as mesh_signed_volume_about,
    volume_reference,
};

/// Order indexed samples by parameter or distance. Keep insertion order on ties.
pub(super) fn sort_by_value(samples: &mut [(f64, usize)]) {
    crate::math::stable_sort_by(samples, |a, b| a.0.total_cmp(&b.0));
}

/// Extract rotation columns from a 4x4 transform matrix.
pub(crate) fn extract_rotation_columns(m: &Matrix4<f64>) -> (Vector3<f64>, Vector3<f64>, Vector3<f64>) {
    (
        Vector3::new(m[(0, 0)], m[(1, 0)], m[(2, 0)]),
        Vector3::new(m[(0, 1)], m[(1, 1)], m[(2, 1)]),
        Vector3::new(m[(0, 2)], m[(1, 2)], m[(2, 2)]),
    )
}

/// Apply rotation from columns to a direction and normalize.
pub(crate) fn rotate_and_normalize(
    rot: &(Vector3<f64>, Vector3<f64>, Vector3<f64>),
    dir: &Vector3<f64>,
) -> Result<Vector3<f64>> {
    (rot.0 * dir.x + rot.1 * dir.y + rot.2 * dir.z)
        .try_normalize(NORMALIZE_EPSILON)
        .ok_or_else(|| Error::geometry("Zero-length direction vector".to_string()))
}

/// Pick a unit-vector along the wall's thinnest AABB axis. Used as a
/// last-ditch extrusion direction for the issue #635 AABB fallback when
/// the opening doesn't carry an explicit `IfcDirection`.
#[inline]
pub(super) fn wall_thinnest_axis_dir(wall_min: &Point3<f64>, wall_max: &Point3<f64>) -> Vector3<f64> {
    let ext = [
        (wall_max.x - wall_min.x).abs(),
        (wall_max.y - wall_min.y).abs(),
        (wall_max.z - wall_min.z).abs(),
    ];
    let mut axis = 0;
    for i in 1..3 {
        if ext[i] < ext[axis] {
            axis = i;
        }
    }
    match axis {
        0 => Vector3::new(1.0, 0.0, 0.0),
        1 => Vector3::new(0.0, 1.0, 0.0),
        _ => Vector3::new(0.0, 0.0, 1.0),
    }
}

/// Penetration (depth) axis for a box opening that carries no authored
/// extrusion direction. The cut axis is the one the opening pierces
/// transversally: it extends PAST the host on at least one side. A deep
/// FreeCAD-style cutter is far deeper than the wall is thick, so its THINNEST
/// AABB axis is NOT the depth — picking thinnest there points the through-host
/// cap-flush extension along an in-plane axis, where it latches onto a
/// neighbouring void's reveal facet and grows the hole (issue #1337). Falls
/// back to the thinnest axis (the classic flush wall-thickness cutter that sits
/// inside the host on every axis), preserving prior behaviour for those.
pub(super) fn infer_box_penetration_dir(
    open_min: &Point3<f64>,
    open_max: &Point3<f64>,
    host_min: &Point3<f64>,
    host_max: &Point3<f64>,
) -> Vector3<f64> {
    let o = [
        (open_min.x, open_max.x),
        (open_min.y, open_max.y),
        (open_min.z, open_max.z),
    ];
    let h = [
        (host_min.x, host_max.x),
        (host_min.y, host_max.y),
        (host_min.z, host_max.z),
    ];
    let mut best_axis = usize::MAX;
    let mut best_past = 1.0e-6;
    for a in 0..3 {
        // How far the opening pokes past the host on either side along axis `a`.
        let past = (h[a].0 - o[a].0).max(0.0) + (o[a].1 - h[a].1).max(0.0);
        if past > best_past {
            best_past = past;
            best_axis = a;
        }
    }
    match best_axis {
        0 => Vector3::new(1.0, 0.0, 0.0),
        1 => Vector3::new(0.0, 1.0, 0.0),
        2 => Vector3::new(0.0, 0.0, 1.0),
        // Inside the host on every axis ⇒ flush cutter ⇒ classic thinnest-axis.
        _ => wall_thinnest_axis_dir(open_min, open_max),
    }
}

/// World-axis along the opening MESH's THINNEST AABB extent — the depth direction
/// used to extend a cutter through the host when the opening carries no explicit
/// extrusion direction. (A box opening's thinnest axis is its depth.)
pub(super) fn opening_mesh_thinnest_axis_dir(opening_mesh: &Mesh) -> Vector3<f64> {
    let (mn, mx) = opening_mesh.bounds();
    wall_thinnest_axis_dir(
        &Point3::new(mn.x as f64, mn.y as f64, mn.z as f64),
        &Point3::new(mx.x as f64, mx.y as f64, mx.z as f64),
    )
}

/// Count the disjoint spatial clusters formed by a set of per-item void AABBs.
///
/// Two AABBs join the same cluster when they overlap or touch on every axis
/// (within `TOUCH_EPS`, so adjacent wall-leaf halves of one window count as one
/// cluster); AABBs separated by a real gap on any axis stay in different
/// clusters. Used by `program::openings::classify` to tell a row of SEPARATE window voids
/// (many clusters → subtract per item) from one void split into touching parts
/// (one cluster → keep merged). See the call site for the #1367 / FZK-Haus
/// rationale. O(n²) union-find; `n` is the void-body count of a single opening
/// (tiny in practice).
pub(crate) fn spatial_cluster_count(
    bounds: &[(Point3<f64>, Point3<f64>, Option<Vector3<f64>>)],
) -> usize {
    const TOUCH_EPS: f64 = 1.0e-3; // 1 mm: adjacent faces count as connected
    let n = bounds.len();
    if n <= 1 {
        return n;
    }
    let mut parent: Vec<usize> = (0..n).collect();
    fn find(p: &mut [usize], x: usize) -> usize {
        let mut r = x;
        while p[r] != r {
            r = p[r];
        }
        let mut c = x;
        while p[c] != r {
            let nxt = p[c];
            p[c] = r;
            c = nxt;
        }
        r
    }
    let overlaps = |a: &(Point3<f64>, Point3<f64>, Option<Vector3<f64>>),
                    b: &(Point3<f64>, Point3<f64>, Option<Vector3<f64>>)| {
        a.0.x <= b.1.x + TOUCH_EPS
            && b.0.x <= a.1.x + TOUCH_EPS
            && a.0.y <= b.1.y + TOUCH_EPS
            && b.0.y <= a.1.y + TOUCH_EPS
            && a.0.z <= b.1.z + TOUCH_EPS
            && b.0.z <= a.1.z + TOUCH_EPS
    };
    for i in 0..n {
        for j in (i + 1)..n {
            if overlaps(&bounds[i], &bounds[j]) {
                let (ri, rj) = (find(&mut parent, i), find(&mut parent, j));
                parent[ri] = rj;
            }
        }
    }
    (0..n).filter(|&i| find(&mut parent, i) == i).count()
}

/// Whether the unit `dir` points along a world axis to within 1°.
///
/// This is about the direction only. It says nothing about a box that lies
/// along `dir`: the bounds of a box turned by `θ` gain `size · sin θ`, 17 mm
/// for a 1 m opening at 1° and 0.17 mm at 0.01°, so no fixed angle keeps that
/// error small. Whether an opening may be cut as its bounds is decided by the
/// box itself, in [`bounds_are_the_box`] and [`box_in_frame`] (#14569).
///
/// The callers ask which axis a cutter points along, or whether an opening is
/// turned far enough to choose the wall's frame by itself. The limit was 18°
/// once, which cut the openings of a façade a few degrees off the project grid
/// as their bounds, tens of centimetres too large (#1167).
#[inline]
pub(crate) fn is_axis_aligned_direction(dir: &Vector3<f64>) -> bool {
    // cos(1°).
    const AXIS_THRESHOLD: f64 = 0.999_847_695;
    dir.x.abs().max(dir.y.abs()).max(dir.z.abs()) > AXIS_THRESHOLD
}

#[inline]
pub(super) fn mesh_point(mesh: &Mesh, index: u32) -> Option<Point3<f64>> {
    let base = index as usize * 3;
    Some(Point3::new(
        *mesh.positions.get(base)? as f64,
        *mesh.positions.get(base + 1)? as f64,
        *mesh.positions.get(base + 2)? as f64,
    ))
}

pub(super) fn extent_along_axis(mesh: &Mesh, axis: &Vector3<f64>) -> Option<f64> {
    let mut min = f64::INFINITY;
    let mut max = f64::NEG_INFINITY;
    for chunk in mesh.positions.chunks_exact(3) {
        let p = Vector3::new(chunk[0] as f64, chunk[1] as f64, chunk[2] as f64);
        let projection = p.dot(axis);
        min = min.min(projection);
        max = max.max(projection);
    }
    min.is_finite().then_some(max - min)
}

pub(crate) use frame_rotate::signed_permutation_map;
pub(super) use frame_rotate::{
    rotate_mesh_from_frame, rotate_mesh_into_frame, rotate_point, thin_axis,
};
pub(crate) use opening_frame::{bounds_are_the_box, infer_opening_frame, is_rectangular_box_mesh};
pub(super) use opening_frame::box_in_frame;
pub(super) use parity::{
    enclosing_winding_agreed, opening_engulfs_host_solid, opening_redundant_with_host,
    point_inside_mesh_agreed, point_outside_mesh_agreed,
};
// The shard sweep now asks two rays; tests still probe with one.
#[cfg(test)]
pub(super) use parity::point_inside_mesh;

#[path = "frame_project.rs"]
mod frame_project;
pub(in crate::router::voids) use frame_project::{
    mesh_to_frame, project_aabb_in_frame, wall_frame_from_depth,
};

#[path = "frame_rotate.rs"]
mod frame_rotate;
#[path = "opening_frame.rs"]
pub(super) mod opening_frame;
#[path = "parity.rs"]
pub(super) mod parity;

/// Whether a shrinking no-cut re-tessellation (`GroupCut::Retessellated`)
/// degrades edge multiplicity on a host that is already directed-closed, at
/// either bit-exact vertices or the 1 mm census grid (#14763).
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::router::voids) fn retessellation_degrades_multiplicity(
    candidate: &Mesh,
    host: &Mesh,
) -> bool {
    use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};

    if candidate.triangle_count() >= host.triangle_count() {
        return false;
    }
    [VertexKey::BitsZeroFolded, VertexKey::GridMul(1.0e3)]
        .into_iter()
        .any(|key| {
            let before = EdgeLedger::build(host, key, Degenerate::SkipTriangle);
            if before.is_empty() || !before.directed_closed() {
                return false;
            }
            let after = EdgeLedger::build(candidate, key, Degenerate::SkipTriangle)
                .multiplicity_defects();
            let before = before.multiplicity_defects();
            after.over_used > before.over_used || after.same_direction > before.same_direction
        })
}
