// SPDX-License-Identifier: MPL-2.0

//! A Boolean may be triangulated again after the operand repair. Test
//! incidence on the stored metre coordinates, after placement or the last
//! opening. A triangle pair on each of two skins can share a projected
//! edge even when every exact edge is used just once each way (#14671).

use super::coarse::{grids_strictly_paired, split_pair, split_pair_at, FINE, MILLIMETRE};
use super::{
    is_watertight, shell_count, signed_volume, strict_closed_mesh, surface_area, FxHashMap, Mesh,
    MAX_FACES, SNAP_GRID,
};
use crate::csg::ClippingProcessor;

impl ClippingProcessor {
    pub(crate) fn small_skin_mesh(mesh: &Mesh) -> bool {
        mesh.triangle_count() <= MAX_FACES && mesh.vertex_count() <= 3 * MAX_FACES
    }

    /// Only retain small hosts with distinct corners sharing a projected cell.
    pub(crate) fn has_close_skins(mesh: &Mesh) -> bool {
        Self::small_skin_mesh(mesh) && nearby_skins(mesh, false)
    }

    /// Only for finished untextured solids. Never modify a cut input, an
    /// instance, a tagged needle or a genuinely open shell in this pass.
    pub(crate) fn separate_skin_edges(mesh: &mut Mesh) {
        Self::separate_placed(mesh, false);
    }

    /// Only after placing a finished Boolean. Never retessellate an opening
    /// operand or change the final cut's choice of subdivisions here.
    pub(crate) fn separate_uncut_skin_edges(mesh: &mut Mesh) {
        Self::separate_placed(mesh, true);
    }

    #[inline(never)]
    fn separate_placed(mesh: &mut Mesh, uncut: bool) {
        if mesh.triangle_count() + 2 > MAX_FACES
            || mesh.vertex_count() > 3 * MAX_FACES
            || (!uncut && (mesh.instance_meta.is_some() || !mesh.restored_needles.is_empty()))
            || mesh.normals.len() != mesh.positions.len()
            || !nearby_skins(mesh, uncut)
            || !strict_closed_mesh(mesh)
        {
            return;
        }
        if let Some(mut candidate) = separate(mesh, uncut) {
            // Placement can collapse two projected edges on just one
            // occurrence. Only its new triangulation leaves the template.
            candidate.instance_meta = None;
            *mesh = candidate;
        }
    }
}

// Hard edges carry duplicate positions. Only distinct stored corners
// can create an alias. On the uncut board even points separated by more
// than one fine step can occupy the same millimetre cell.
#[inline(never)]
fn nearby_skins(mesh: &Mesh, uncut: bool) -> bool {
    let mut seen = FxHashMap::default();
    let pts = mesh.positions.as_chunks::<3>().0;
    for &p in pts {
        if ClippingProcessor::key_point_entry(&mut seen, FINE.point(p), p, false).unwrap_or(p) != p {
            return true;
        }
    }
    seen.clear();
    for &p in pts {
        let q = ClippingProcessor::key_point_entry(&mut seen, MILLIMETRE.point(p), p, false).unwrap_or(p);
        if p != q
            && (uncut
                || ((f64::from(p[0]) - f64::from(q[0])).abs() * 1e4 <= 1.0
                    && (f64::from(p[1]) - f64::from(q[1])).abs() * 1e4 <= 1.0
                    && (f64::from(p[2]) - f64::from(q[2])).abs() * 1e4 <= 1.0))
        {
            return true;
        }
    }
    false
}

#[cold]
#[inline(never)]
fn separate(mesh: &Mesh, uncut: bool) -> Option<Mesh> {
    const FRACTIONS: [f64; 7] = [0.5, 0.25, 0.75, 0.375, 0.625, 0.125, 0.875];
    let mut changed = None;
    for grid in [FINE, MILLIMETRE] {
        let mut ledger = grid.ledger(changed.as_ref().unwrap_or(mesh), 1.0);
        if ledger.is_empty() || !ledger.directed_closed() {
            return None;
        }
        while !ledger.strictly_paired() {
            let next = changed.get_or_insert_with(|| mesh.clone());
            if next.triangle_count() + 2 > MAX_FACES {
                return None;
            }
            // Preserve the first valid constant-normal midpoint. When
            // blocked, try both sides of the edge in a fixed order.
            let mut split = split_pair(next, 1.0, grid, &ledger);
            if !split && uncut {
                for t in FRACTIONS {
                    if split_pair_at(next, 1.0, grid, &ledger, Some(t)) {
                        split = true;
                        break;
                    }
                }
            }
            if !split {
                return None;
            }
            ledger = grid.ledger(next, 1.0);
        }
    }
    let mut next = changed?;
    // Local subdivisions cannot discard an isolated component. Keep all
    // shells of a finished product, and the single-shell rule after a cut.
    let expected = if uncut { shell_count(mesh) } else { 1 };
    if !strict_closed_mesh(&next)
        || shell_count(&next) != expected
        || !is_watertight(&next)
        || !grids_strictly_paired(&next, 1.0, &[FINE, MILLIMETRE])
    {
        return None;
    }
    // Every edit is a retriangulation with the same oriented perimeter.
    // Check the aggregate as well, using the stored f32 precision.
    if preserves_measure(mesh, &next, f64::from(f32::EPSILON), None) {
        next.welded_in_object_frame = false;
        return Some(next);
    }
    None
}

#[cold] #[inline(never)]
pub(super) fn find_directed_edge(
    points: &[[f32; 3]], faces: &[[u32; 3]], start: usize, from: [f32; 3], to: [f32; 3], skip: &[usize],
) -> Option<(usize, [u32; 3])> {
    for (j, &face) in faces.iter().enumerate().skip(start) {
        if skip.contains(&j) { continue; }
        if let Some(pos) = face.iter().position(|&k| points[k as usize] == from) {
            let mut rotated = face;
            rotated.rotate_left(pos);
            if points[rotated[1] as usize] == to { return Some((j, rotated)); }
        }
    }
    None
}

#[cold] #[inline(never)]
pub(super) fn preserves_measure(raw: &Mesh, candidate: &Mesh, relative: f64, scale: Option<f64>) -> bool {
    let (Some(area), Some(next_area)) = (surface_area(raw), surface_area(candidate)) else { return false };
    let volume = signed_volume(raw);
    let budget = match scale {
        Some(s) => (area * SNAP_GRID / s).min(volume.abs() * relative),
        None => volume * relative,
    };
    volume > 0.0
        && (next_area - area).abs() <= area * relative
        && (signed_volume(candidate) - volume).abs() <= budget
}

// A welded endpoint may carry a different normal. Use each incident
// face's own interpolation, rejecting a cancelling or non-finite blend.
// The operand and final-cut paths only accept constant endpoint normals.
#[cold]
#[inline(never)]
pub(super) fn split_normal(a: [f32; 3], b: [f32; 3], fraction: Option<f64>) -> Option<[f32; 3]> {
    if a == b {
        return Some(a);
    }
    let t = fraction?;
    let w = 1.0 - t;
    let blended = [
        f64::from(a[0]) * w + f64::from(b[0]) * t,
        f64::from(a[1]) * w + f64::from(b[1]) * t,
        f64::from(a[2]) * w + f64::from(b[2]) * t,
    ];
    crate::math::v3::normalize(blended, 0.0).map(|n| [n[0] as f32, n[1] as f32, n[2] as f32])
}
