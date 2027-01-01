// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Project reconciled cutter caps and extrude the contributing footprints
//! over the exact depth intervals they span.

use super::{mesh_is_closed_exact, mesh_signed_volume, snap, union3d, UnionCand, NORMALIZE_EPSILON};
use crate::bool2d::union_contours_to_shapes;
use crate::extrusion::{apply_transform, extrude_profile_watertight};
use crate::math::tol::MIN_SIN_THETA;
use crate::mesh::Mesh;
use crate::program::openings::execute::Execution;
use crate::router::GeometryRouter;
use nalgebra::{Matrix4, Point2, Vector3};

/// A cutter's cap footprint (in the shared frame's ⟂ plane) plus its depth span
/// along the axis. Only cutters that pass `cutter_footprint`'s prism reconciliation
/// (`area × depth ≈ |mesh volume|`) are represented here.
pub(super) struct Footprint {
    pub(super) contours: Vec<Vec<Point2<f64>>>,
    pub(super) z_lo: f64,
    pub(super) z_hi: f64,
}

impl Execution {
    /// Build the pairwise-disjoint re-extruded prisms for a COAXIAL cluster via
    /// 2.5D depth-slicing along `axis`: the depth axis is cut at every cutter's
    /// prepared z-boundary, and within each depth SLAB the footprints of the
    /// cutters that FULLY SPAN it are unioned (one i_overlay pass) and re-extruded
    /// over exactly that slab. A cutter never contributes outside its prepared
    /// [z_lo, z_hi], so a partial-depth / blind cutter is cut faithfully — never
    /// stretched to a through-cut. Slabs are Z-disjoint (they share only boundary
    /// planes, which the conforming N-ary subtract dissolves). Returns `None`
    /// (defer to `union_many`) when a footprint can't be recovered, the cluster has
    /// too many distinct depths, a re-extrude/watertight check fails, or the prisms
    /// of several slabs are too large to fuse (#14136).
    ///
    /// The third tuple element lists the `members`-relative indices that fed ≥ 1
    /// emitted slab prism; a cutter below the geometry epsilon spans no slab
    /// and is absent, so the caller leaves it for the exact path (never dropped).
    ///
    /// The fourth tuple element is an UPPER BOUND on the volume this cut may remove
    /// from the host: Σ over contributing cutters of `footprint_area × depth`. Since
    /// the true removal is `union(cutters) ∩ host ≤ Σ (cutter ∩ host) ≤ Σ area·depth`,
    /// A subtract removing more is rejected by `subtract_prisms`, which defers
    /// the cluster to the exact 3D union.
    pub(super) fn build_coaxial_prisms(
        &self,
        result: &Mesh,
        cands: &[UnionCand],
        members: &[usize],
        axis: &Vector3<f64>,
    ) -> Option<(Vec<Mesh>, bool, Vec<usize>, f64)> {
        let (u, v, d) = ortho_frame(axis)?;
        let mut fps: Vec<Footprint> = Vec::with_capacity(members.len());
        let mut cutter_volumes = Vec::with_capacity(members.len());
        for &m in members {
            // Adjust only the original cutter's caps. A depth slice introduces
            // internal seams, not authored exits/jambs: pulling those seams in
            // independently leaves a gap inside a through opening (#6940,
            // rvt01 #6305 at the 12 mm render/core interface).
            let prepared = GeometryRouter::extend_or_keep_opening_mesh(&cands[m].mesh, result, d, cands[m].kept);
            fps.push(cutter_footprint(&prepared, &u, &v, &d)?);
            cutter_volumes.push(mesh_signed_volume(&prepared).abs());
        }

        // Reject an invalid total depth span before constructing source slabs.
        let span_lo = fps.iter().map(|f| f.z_lo).fold(f64::INFINITY, f64::min);
        let span_hi = fps.iter().map(|f| f.z_hi).fold(f64::NEG_INFINITY, f64::max);
        if !span_lo.is_finite() || !span_hi.is_finite() || (span_hi - span_lo) <= NORMALIZE_EPSILON {
            return None;
        }

        // Preserve distinct source depths at the exact kernel's resolution.
        // A model-span tolerance can swallow a real recess (#6940, ISSUE_126),
        // while distinct f32 copies of one face can differ by nanometres (dental
        // #167/#207). Those same-cell limits must not create a degenerate slab.
        let depth_cell = |z: f64| (z / crate::kernel::mesh_bridge::SNAP_GRID).round();
        let mut breaks: Vec<f64> = fps.iter().flat_map(|f| [f.z_lo, f.z_hi]).collect();
        breaks.sort_by(f64::total_cmp);
        let mut coalesced: Vec<f64> = Vec::with_capacity(breaks.len());
        for b in breaks {
            if coalesced.last().is_none_or(|&p| depth_cell(b) != depth_cell(p)) {
                coalesced.push(b);
            }
        }
        // Cap the slab count: a pathological cluster with many distinct depths would
        // fragment into a slab per depth; defer that to `union_many` rather than
        // emitting dozens of stacked prisms.
        if coalesced.len() < 2 || coalesced.len() > 9 {
            return None;
        }
        // Neighbouring cells can straddle a rounding boundary only nanometres
        // apart (#7640, review r4310799293). Do not re-extrude that thin slab
        // or merge its distinct depths: the exact 3D union keeps both original
        // cutters and decides their geometry on the unchanged kernel grid.
        if coalesced.windows(2).any(|w| w[1] - w[0] < crate::kernel::mesh_bridge::SNAP_GRID) {
            return None;
        }

        // Frame → world: local (x, y, z) ↦ x·u + y·v + z·d (orthonormal basis
        // through the origin, so no translation column).
        let m_world = Matrix4::new(
            u.x, v.x, d.x, 0.0, //
            u.y, v.y, d.y, 0.0, //
            u.z, v.z, d.z, 0.0, //
            0.0, 0.0, 0.0, 1.0,
        );

        // `multi_slab` when the depth axis was cut into more than one slab: those
        // prisms share coplanar boundary planes, so the subtract must FUSE them
        // first (see `subtract_prisms`). A single slab yields footprint-disjoint
        // prisms that the N-ary subtract handles directly.
        let multi_slab = coalesced.len() > 2;
        let mut prisms: Vec<Mesh> = Vec::new();
        let mut prism_tris = 0;
        // Which members (by fps/`members` position) contributed to ≥ 1 emitted slab.
        let mut contributed = vec![false; fps.len()];
        for w in coalesced.windows(2) {
            let (slab_lo, slab_hi) = (w[0], w[1]);
            let slab_depth = slab_hi - slab_lo; // distinct source breakpoints
            if slab_depth <= NORMALIZE_EPSILON {
                continue;
            }
            // Cutters must fully span this slab in the same kernel cells used
            // above; record only cutters that actually contribute to a slab.
            let mut contours: Vec<Vec<Point2<f64>>> = Vec::new();
            for (i, f) in fps.iter().enumerate() {
                if depth_cell(f.z_lo) <= depth_cell(slab_lo) && depth_cell(f.z_hi) >= depth_cell(slab_hi) {
                    contours.extend(f.contours.iter().cloned());
                    contributed[i] = true;
                }
            }
            if contours.is_empty() {
                continue; // an empty slab (a gap between depth bands) removes nothing
            }
            // Flush footprints made to coincide first (#8190), then ONE i_overlay
            // union of the slab's footprints (overlaps merge exactly).
            snap::reconcile(&mut contours);
            let shapes = union_contours_to_shapes(&contours);
            if shapes.is_empty() {
                return None;
            }
            let base = Matrix4::new_translation(&Vector3::new(0.0, 0.0, slab_lo));
            for shape in &shapes {
                if shape.outer.len() < 3 || !crate::bool2d::is_valid_contour(&shape.outer) {
                    return None;
                }
                let mut prism = extrude_profile_watertight(shape, slab_depth, Some(base)).ok()?;
                apply_transform(&mut prism, &m_world);
                // Generated seams must stay coincident so adjacent slabs tile
                // the prepared cutter without gaps or extra removed material.
                if !mesh_is_closed_exact(&prism) {
                    return None;
                }
                prism_tris += prism.triangle_count();
                prisms.push(prism);
                if multi_slab && union3d::too_large_to_fuse(prisms.len(), prism_tris) {
                    return None;
                }
            }
        }
        if prisms.is_empty() {
            return None;
        }
        let contributors: Vec<usize> = (0..fps.len()).filter(|&i| contributed[i]).collect();
        // The reconstructed union cannot remove more than the sum of its
        // prepared cutters' volumes; retain the existing 2% f32 slack. Use the
        // same preparations as the footprints, without adjusting a seam again.
        let max_removed = 1.02 * contributors.iter().map(|&i| cutter_volumes[i]).sum::<f64>();
        Some((prisms, multi_slab, contributors, max_removed))
    }
}

/// Only a source cap in local host material can justify withholding the
/// refund. A generated slice can extend across unrelated through-openings,
/// and the lowest point of a wedge can be well outside the grid (#15812).
/// On uncertain geometry or exhausted probe work keep the ordinary refund.
pub(super) fn has_interior_cap<'a>(
    host: &Mesh,
    cutters: impl Iterator<Item = &'a UnionCand>,
) -> bool {
    use crate::kernel::mesh_bridge::SNAP_GRID;
    use crate::router::voids::{
        flush::flush_band_at, geom::point_inside_mesh_agreed, sweep::point_mesh_distance_exceeds,
    };

    // Bound this cold check independently of the already spent kernel.
    // Reserve a closure scan and room for at least one pair of parity
    // rays and a surface-distance scan before building the edge ledger.
    const MAX_VISITS: usize = 1 << 18;
    let faces = host.triangle_count();
    if faces > MAX_VISITS / 4 || !mesh_is_closed_exact(host) {
        return false;
    }
    let mut left = MAX_VISITS - faces;
    for cutter in cutters {
        let (points, _) = cutter.mesh.positions.as_chunks::<3>();
        let (tris, _) = cutter.mesh.indices.as_chunks::<3>();
        let scan = 1 + points.len() + tris.len();
        if scan > left {
            return false;
        }
        left -= scan;
        let vector = |p: &[f32; 3]| Vector3::from(p.map(f64::from));
        let cell = |p: Vector3<f64>| (p.dot(&cutter.dir) / SNAP_GRID).round();
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        for p in points {
            let z = cell(vector(p));
            lo = lo.min(z);
            hi = hi.max(z);
        }
        for &tri in tris {
            let [Some(a), Some(b), Some(c)] = tri.map(|i| points.get(i as usize).map(vector))
            else {
                return false;
            };
            let z = cell(a);
            if (z != lo && z != hi) || cell(b) != z || cell(c) != z {
                continue;
            }
            if (b - a).cross(&(c - a)).norm_squared() == 0.0 {
                continue;
            }
            if 3 * faces > left {
                return false;
            }
            left -= 3 * faces;
            let centre = crate::Point3::from((a + b + c) / 3.0);
            if point_inside_mesh_agreed(host, centre) == Some(true)
                && point_mesh_distance_exceeds(host, &centre, flush_band_at(centre.coords.amax()))
            {
                return true;
            }
        }
    }
    false
}

/// Orthonormal frame `(u, v, d)` with `d` the unit penetration axis. The helper
/// world axis is the one LEAST aligned with `d` (deterministic via `total_cmp`),
/// so `u = normalize(helper × d)` is well-conditioned. `None` for a
/// non-normalisable axis.
pub(super) fn ortho_frame(axis: &Vector3<f64>) -> Option<(Vector3<f64>, Vector3<f64>, Vector3<f64>)> {
    let d = axis.try_normalize(1e-12)?;
    let ax = [d.x.abs(), d.y.abs(), d.z.abs()];
    // Least-aligned world axis: smallest |component|.
    let mut min_i = 0usize;
    for i in 1..3 {
        if ax[i].total_cmp(&ax[min_i]) == std::cmp::Ordering::Less {
            min_i = i;
        }
    }
    let helper = match min_i {
        0 => Vector3::new(1.0, 0.0, 0.0),
        1 => Vector3::new(0.0, 1.0, 0.0),
        _ => Vector3::new(0.0, 0.0, 1.0),
    };
    let u = helper.cross(&d).try_normalize(1e-12)?;
    let v = d.cross(&u);
    if !u.iter().chain(v.iter()).chain(d.iter()).all(|c| c.is_finite()) {
        return None;
    }
    Some((u, v, d))
}

/// Recover a prism cutter's cross-section footprint in the `(u, v)` plane and its
/// depth span along `d`. The footprint is the union of the cutter's CAP triangles
/// (facet normal ∥ `d`, |n·d| ≥ 0.985), each projected to `(p·u, p·v)` and
/// oriented CCW so opposing caps accumulate rather than cancel.
///
/// Returns `None` (→ defer to the exact 3D union) when the cutter is NOT provably a
/// prism along `d`: no cap facets (oblique cutter), a side that is not parallel to
/// `d` (|n·d| above [`MIN_SIN_THETA`], about 0.06°), or the recovered cross-section
/// does not reconcile with the cutter's true solid volume
/// (`area × depth ≈ |mesh volume|`). The volume reconciliation rejects tapered,
/// slanted-cap, or otherwise non-extruded cutters whose projected caps would
/// reconstruct a prism that OVER-CUTS the host — the union path must never consume
/// a cutter it cannot reproduce exactly.
pub(super) fn cutter_footprint(
    mesh: &Mesh,
    u: &Vector3<f64>,
    v: &Vector3<f64>,
    d: &Vector3<f64>,
) -> Option<Footprint> {
    let vc = mesh.positions.len() / 3;
    if vc < 3 {
        return None;
    }
    let vat = |i: u32| -> [f64; 3] {
        let b = i as usize * 3;
        [
            mesh.positions[b] as f64,
            mesh.positions[b + 1] as f64,
            mesh.positions[b + 2] as f64,
        ]
    };
    let mut contours: Vec<Vec<Point2<f64>>> = Vec::new();
    let mut z_lo = f64::INFINITY;
    let mut z_hi = f64::NEG_INFINITY;
    for c in mesh.positions.chunks_exact(3) {
        let s = c[0] as f64 * d.x + c[1] as f64 * d.y + c[2] as f64 * d.z;
        z_lo = z_lo.min(s);
        z_hi = z_hi.max(s);
    }
    if !z_lo.is_finite() || !z_hi.is_finite() || (z_hi - z_lo) <= NORMALIZE_EPSILON { // distinct limits remain available to the slab builder
        return None;
    }
    for t in mesh.indices.chunks_exact(3) {
        if (t[0] as usize) >= vc || (t[1] as usize) >= vc || (t[2] as usize) >= vc {
            continue;
        }
        let (a, b, c) = (vat(t[0]), vat(t[1]), vat(t[2]));
        let e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let n = [
            e1[1] * e2[2] - e1[2] * e2[1],
            e1[2] * e2[0] - e1[0] * e2[2],
            e1[0] * e2[1] - e1[1] * e2[0],
        ];
        let nl = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
        if nl < 1e-12 {
            continue;
        }
        // Cap facet: normal parallel to the penetration axis.
        let nd = (n[0] * d.x + n[1] * d.y + n[2] * d.z) / nl;
        if nd.abs() < 0.985 {
            // A sloped side keeps the volume right when the two caps average out,
            // but the union of both caps cuts more than the opening (#15467).
            if nd.abs() > MIN_SIN_THETA {
                return None;
            }
            continue;
        }
        let proj = |p: [f64; 3]| {
            Point2::new(
                p[0] * u.x + p[1] * u.y + p[2] * u.z,
                p[0] * v.x + p[1] * v.y + p[2] * v.z,
            )
        };
        let tri = [proj(a), proj(b), proj(c)];
        // Orient CCW so both caps (opposite winding) accumulate positive coverage
        // under the NonZero union.
        contours.push(crate::bool2d::ensure_ccw(&tri));
    }
    if contours.is_empty() {
        return None;
    }
    // Cross-section area: each CCW cap triangle contributes positive area; a genuine
    // prism has TWO opposing caps that tile the same footprint, so the sum is 2× the
    // cross-section (holes already subtracted — annular caps tessellate the annulus).
    let cap_area_sum: f64 = contours
        .iter()
        .map(|c| crate::bool2d::compute_signed_area(c).abs())
        .sum();
    let area = 0.5 * cap_area_sum;
    let depth = z_hi - z_lo;
    if area <= NORMALIZE_EPSILON || depth <= NORMALIZE_EPSILON { // depth and area guards stay separate
        return None;
    }
    // PRISM RECONCILIATION: a true prism along `d` satisfies `area × depth ==
    // |signed volume|`. A tapered/slanted/non-extruded cutter — or one with only one
    // cap facet ⟂ `d` (the other slanted away and dropped) — fails this, so its
    // projected-cap reconstruction is NOT geometrically equivalent and is deferred to
    // the exact 3D union rather than consumed. 5% relative tolerance absorbs f32
    // quantisation / tessellation noise while catching gross non-prisms (a single
    // recovered cap already misses by ~2×).
    let mesh_vol = mesh_signed_volume(mesh).abs();
    let recon_vol = area * depth;
    if (recon_vol - mesh_vol).abs() > 0.05 * recon_vol.max(mesh_vol) {
        return None;
    }
    Some(Footprint {
        contours,
        z_lo,
        z_hi,
    })
}
