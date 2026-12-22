// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Recovering an opening's oriented frame and box-ness from its face normals.

use super::super::cutter::OpeningFrame;
use super::NORMALIZE_EPSILON;
use super::{extent_along_axis, mesh_point};
use crate::math::v3::V3;
use crate::{Mesh, Point3, Vector3};

/// |cos| above which two facet normals share one cluster (about 11.5 degrees).
/// The merge tolerance of the frame inference, the box test and the wall-normal
/// vote, so the three agree on what counts as a single axis.
pub(in crate::router::voids) const FACE_COS: f64 = 0.98;

/// How far a face, or a corner, of an opening may lie from the box that is cut
/// in its place, in metres: 1 mm. Coarser than float precision but tight enough
/// to distinguish wall positions in any realistic model. A length and not an
/// angle, because the error of a box around a leaning opening grows with the
/// opening: at 1 degree a door 2 m high is 35 mm off at its head.
pub(crate) const BOX_TOL: f64 = 1e-3;

/// One facet: its unit normal, an area-like weight and an anchor point.
pub(crate) struct Facet {
    pub(in crate::router::voids) normal: Vector3<f64>,
    pub(in crate::router::voids) weight: f64,
    pub(in crate::router::voids) anchor: Point3<f64>,
}

/// How a facet joins a cluster whose axis it matches.
#[derive(Clone, Copy)]
pub(crate) enum Merge {
    /// The axis stays the first normal seen (the box test and the prism
    /// detector, which only ask WHICH cluster a facet is in).
    FirstSeen,
    /// The axis becomes the weight-averaged direction, flipped to the
    /// cluster's side (the frame inference and the wall-normal vote).
    Weighted,
}

/// The facets of `mesh` in index order: unit normal (`NORMALIZE_EPSILON`
/// floor), weight `|cross|` (twice the area; 0 unless `merge` is weighted) and
/// first vertex. Triangles with
/// an out-of-range index or a degenerate normal are skipped.
pub(in crate::router::voids) fn mesh_facets(
    mesh: &Mesh,
    merge: Merge,
) -> impl Iterator<Item = Facet> + '_ {
    mesh.indices.chunks_exact(3).filter_map(move |tri| {
        let (p0, p1, p2) = (
            mesh_point(mesh, tri[0])?,
            mesh_point(mesh, tri[1])?,
            mesh_point(mesh, tri[2])?,
        );
        let raw = (p1 - p0).cross(&(p2 - p0));
        // Only the weighted merge reads the weight.
        let weight = if let Merge::Weighted = merge {
            raw.norm()
        } else {
            0.0
        };
        let normal = raw.try_normalize(NORMALIZE_EPSILON)?;
        Some(Facet {
            normal,
            weight,
            anchor: p0,
        })
    })
}

/// Greedy first-fit clustering of facet normals, sign-free: a facet joins the
/// FIRST cluster whose axis has `|normal . axis| > cos_tol`, else it opens a new
/// one (ROUTER-9: shared by box classification, opening frames and the wall-normal vote).
///
/// `assigned(cluster, axis, anchor)` is called for every facet once it has a
/// cluster, with that cluster's axis as it stands. Returns `None` as soon as a
/// facet would open a cluster past `max_clusters` (`usize::MAX` for no cap), so
/// a curved mesh stops at the cap instead of clustering to the end.
#[inline]
pub(crate) fn cluster_face_normals(
    facets: impl IntoIterator<Item = Facet>,
    cos_tol: f64,
    merge: Merge,
    max_clusters: usize,
    mut assigned: impl FnMut(usize, &Vector3<f64>, Point3<f64>),
) -> Option<Vec<(Vector3<f64>, f64)>> {
    let mut clusters: Vec<(Vector3<f64>, f64)> = Vec::new();
    for Facet {
        mut normal,
        weight,
        anchor,
    } in facets
    {
        let hit = clusters
            .iter()
            .position(|(axis, _)| normal.dot(axis).abs() > cos_tol);
        let index = match hit {
            Some(index) => {
                if let Merge::Weighted = merge {
                    let (axis, axis_weight) = &mut clusters[index];
                    if normal.dot(axis) < 0.0 {
                        normal = -normal;
                    }
                    if let Some(merged) =
                        (*axis * *axis_weight + normal * weight).try_normalize(NORMALIZE_EPSILON)
                    {
                        *axis = merged;
                        *axis_weight += weight;
                    }
                }
                index
            }
            None => {
                if clusters.len() >= max_clusters {
                    return None;
                }
                clusters.push((normal, weight));
                clusters.len() - 1
            }
        };
        assigned(index, &clusters[index].0, anchor);
    }
    Some(clusters)
}

/// Candidate directions for the stepped-prism detector (ROUTER-9, #7781).
/// Keep its already-normalized vectors verbatim: `mesh_facets` has a different
/// normalization policy. First representatives stay unweighted and in input
/// order. The old `len() > 64` check BEFORE pushing allows 65 clusters.
/// `Vector3<f64>::dot` uses the same left-to-right three products as `v3::dot`.
pub(in crate::router::voids) fn cluster_prism_directions(
    normals: &[Option<V3>],
) -> Option<Vec<V3>> {
    let facets = normals.iter().flatten().map(|&normal| Facet {
        normal: normal.into(),
        weight: 0.0,
        anchor: Point3::origin(),
    });
    let clusters = cluster_face_normals(facets, 0.999, Merge::FirstSeen, 65, |_, _, _| {})?;
    Some(clusters.into_iter().map(|(axis, _)| axis.into()).collect())
}

/// Whether the axis-aligned bounds of a clean box mesh are the box itself:
/// every corner of the bounds is a vertex of the mesh, up to f32 storage
/// noise. The caller has already established that the mesh is a box, and a
/// box whose eight corners are the corners of its bounds is those bounds.
///
/// The `Rectangular` kind keeps only those bounds, and every rule after it
/// (the recess test, the flush extension, the rectangle cut) reads them as
/// the box. [`OpeningFrame::is_axis_aligned`] cannot vouch for that: it
/// compares directions against `cos(1°)`, and a box turned by `θ` gains
/// `size · sin θ` on its bounds, 8.7 mm for a 1 m recess at 0.5°. That moved a
/// flush recess off the face it starts on and extended it through the core
/// (#11321). A turned box has no vertex on a corner of its bounds. Testing
/// corners rather than every vertex keeps a box whose faces carry extra
/// vertices, such as a profile with a collinear point, on the axes. It reads
/// positions only, never the winding.
pub(crate) fn bounds_are_the_box(mesh: &Mesh) -> bool {
    bounds_reach_the_box(mesh, 0.0)
}

/// Whether the bounds of a clean box mesh may be cut in its place: every corner
/// of the bounds has a vertex of the mesh within [`BOX_TOL`] on each axis.
///
/// [`is_rectangular_box_mesh`] and [`OpeningFrame::is_axis_aligned`] compare
/// directions only. They admit an opening that leans, tapers or is turned by
/// up to about a degree, and its bounds are then wider than the opening by its
/// size times that angle.
pub(crate) fn bounds_can_replace_the_box(mesh: &Mesh) -> bool {
    bounds_reach_the_box(mesh, BOX_TOL as f32)
}

fn bounds_reach_the_box(mesh: &Mesh, slack: f32) -> bool {
    let (min, max) = mesh.bounds();
    // A box authored on the axes lands every vertex of a face on the same
    // float; one f32 step at the stored magnitude absorbs a near-axis
    // direction that rounds either way. Anything wider admits a turn whose
    // bounds gain, carried along the host, exceeds the recess tolerance.
    // Each axis is compared with its own bounds only, so the step is that
    // axis's: a box far out along x stores y as finely as one at the origin.
    // Each bit represents a corner (x, y, z are its three binary digits).
    // A thin axis can match both extrema, so keep both sets of corners.
    let axis_corners = |value: f32, low: f32, high: f32, low_corners: u8| {
        let tolerance = slack.max(f32::EPSILON * low.abs().max(high.abs()).max(1.0));
        let low_matches = if (value - low).abs() <= tolerance { low_corners } else { 0 };
        let high_matches = if (value - high).abs() <= tolerance { !low_corners } else { 0 };
        low_matches | high_matches
    };
    let mut corners = 0u8;
    mesh.positions.chunks_exact(3).any(|p| {
        corners |= axis_corners(p[0], min.x, max.x, 0x55)
            & axis_corners(p[1], min.y, max.y, 0x33)
            & axis_corners(p[2], min.z, max.z, 0x0f);
        corners == u8::MAX
    })
}

/// Whether a mesh is a clean axis-aligned (in its own frame) rectangular box —
/// i.e. exactly 6 planar faces forming a bounding parallelepiped. Curved or
/// arched openings produce many distinct triangle normals; rectilinear but
/// non-rectangular openings (e.g. an L-shaped shaft) share the same three axes
/// as a box but split their faces across more than two parallel planes per
/// axis. Both cases must go through full CSG rather than the AABB cutters.
///
/// Matches the anti-parallel merge tolerance used by `infer_opening_frame` so
/// the two helpers agree on what counts as a single axis.
pub(crate) fn is_rectangular_box_mesh(mesh: &Mesh) -> bool {
    let mut tri_axes: Vec<(usize, f64)> = Vec::with_capacity(mesh.indices.len() / 3);
    // At most three axes: a fourth is already not a box. The signed offset
    // along the merged axis is taken against the first normal seen for that
    // cluster, so opposite faces produce offsets of opposite sign.
    let Some(clusters) = cluster_face_normals(
        mesh_facets(mesh, Merge::FirstSeen),
        FACE_COS,
        Merge::FirstSeen,
        3,
        |index, axis, anchor| tri_axes.push((index, anchor.coords.dot(axis))),
    ) else {
        return false;
    };
    let axes: [Vector3<f64>; 3] = match clusters.as_slice() {
        [(a, _), (b, _), (c, _)] => [*a, *b, *c],
        _ => return false,
    };

    // The 3 distinct face normals must be mutually orthogonal — otherwise a
    // shape like a trapezoid extrusion (front/back + top/bottom + two slanted
    // sides whose normals are anti-parallel and merge into one axis) would
    // pass with 3 "axes" but not actually be a box. A trapezoid's slanted
    // axis is not perpendicular to the top/bottom axis. Tolerance 0.02 rad
    // matches the 0.98 dot tolerance used above for anti-parallel merging.
    const ORTHOGONAL_DOT_TOL: f64 = 0.02;
    for i in 0..3 {
        for j in (i + 1)..3 {
            if axes[i].dot(&axes[j]).abs() > ORTHOGONAL_DOT_TOL {
                return false;
            }
        }
    }

    // For each axis, the triangle offsets must cluster around exactly 2 values
    // (the two opposite faces of the box). More than 2 distinct planes means
    // the footprint is rectilinear-but-not-rectangular (e.g. an L-shape).
    for axis_index in 0..3 {
        let mut planes: Vec<f64> = Vec::with_capacity(3);
        for (idx, offset) in &tri_axes {
            if *idx != axis_index {
                continue;
            }
            if !planes.iter().any(|p| (p - offset).abs() < BOX_TOL) {
                planes.push(*offset);
                if planes.len() > 2 {
                    return false;
                }
            }
        }
        if planes.len() != 2 {
            return false;
        }
    }
    true
}

pub(crate) fn infer_opening_frame(
    mesh: &Mesh,
    extrusion_dir: Option<&Vector3<f64>>,
) -> Option<OpeningFrame> {
    let axes = cluster_face_normals(
        mesh_facets(mesh, Merge::Weighted),
        FACE_COS,
        Merge::Weighted,
        usize::MAX,
        |_, _, _| {},
    )?;

    if axes.len() < 3 {
        return extrusion_dir.and_then(|dir| OpeningFrame::from_depth(*dir));
    }

    let depth_index =
        if let Some(dir) = extrusion_dir.and_then(|d| d.try_normalize(NORMALIZE_EPSILON)) {
            axes.iter()
                .enumerate()
                .max_by(|(_, (a, _)), (_, (b, _))| a.dot(&dir).abs().total_cmp(&b.dot(&dir).abs()))
                .map(|(index, _)| index)?
        } else {
            axes.iter()
                .enumerate()
                .filter_map(|(index, (axis, _))| extent_along_axis(mesh, axis).map(|e| (index, e)))
                .min_by(|(_, a), (_, b)| a.total_cmp(b))
                .map(|(index, _)| index)?
        };

    let mut depth = axes[depth_index].0;
    if let Some(dir) = extrusion_dir {
        if depth.dot(dir) < 0.0 {
            depth = -depth;
        }
    }

    let mut cross_candidates: Vec<Vector3<f64>> = axes
        .iter()
        .enumerate()
        .filter_map(|(index, (axis, _))| {
            (index != depth_index && axis.dot(&depth).abs() < 0.25).then_some(*axis)
        })
        .collect();

    if cross_candidates.len() < 2 {
        let mut frame = OpeningFrame::from_depth(depth)?;
        frame.depth_is_authored = extrusion_dir.is_some();
        return Some(frame);
    }

    let mut cross_a = cross_candidates.remove(0);
    cross_a = (cross_a - depth * cross_a.dot(&depth)).try_normalize(NORMALIZE_EPSILON)?;
    let mut cross_b = depth.cross(&cross_a).try_normalize(NORMALIZE_EPSILON)?;
    if cross_b.dot(&cross_candidates[0]) < 0.0 {
        cross_b = -cross_b;
    }

    Some(OpeningFrame {
        depth,
        cross_a,
        cross_b,
        depth_is_authored: extrusion_dir.is_some(),
        aligned_bodies: None,
    })
}

#[cfg(test)]
#[path = "opening_frame_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "prism_direction_tests.rs"]
mod prism_direction_tests;
