// SPDX-License-Identifier: MPL-2.0

//! A Boolean may be triangulated again after the operand repair. Test
//! incidence on the stored metre coordinates, after placement or the last
//! opening. A triangle pair on each of two skins can share a projected
//! edge even when every exact edge is used just once each way (#14671).

use super::coarse::{split_pair, split_pair_at, FINE, MILLIMETRE};
use super::{
    is_watertight, shell_count, signed_volume, strict_closed_mesh, surface_area, FxHashMap, Mesh,
    MAX_FACES,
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
fn nearby_skins(mesh: &Mesh, uncut: bool) -> bool {
    let mut fine = FxHashMap::default();
    let mut first = FxHashMap::default();
    for &p in mesh.positions.as_chunks::<3>().0 {
        if *fine.entry(FINE.point(p)).or_insert(p) != p {
            return true;
        }
        let q = *first.entry(MILLIMETRE.point(p)).or_insert(p);
        if p != q
            && (uncut || (0..3).all(|k| (f64::from(p[k]) - f64::from(q[k])).abs() * 1e4 <= 1.0))
        {
            return true;
        }
    }
    false
}

fn separate(mesh: &Mesh, uncut: bool) -> Option<Mesh> {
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
            let split = split_pair(next, 1.0, grid, &ledger)
                || (uncut
                    && [0.5, 0.25, 0.75, 0.375, 0.625, 0.125, 0.875]
                        .into_iter()
                        .any(|t| split_pair_at(next, 1.0, grid, &ledger, Some(t))));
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
        || ![FINE, MILLIMETRE].into_iter().all(|grid| {
            let ledger = grid.ledger(&next, 1.0);
            !ledger.is_empty() && ledger.strictly_paired()
        })
    {
        return None;
    }
    // Every edit is a retriangulation with the same oriented perimeter.
    // Check the aggregate as well, using the stored f32 precision.
    let area = surface_area(mesh)?;
    let volume = signed_volume(mesh);
    let relative = f64::from(f32::EPSILON);
    if volume > 0.0
        && (signed_volume(&next) - volume).abs() <= volume * relative
        && (surface_area(&next)? - area).abs() <= area * relative
    {
        next.welded_in_object_frame = false;
        return Some(next);
    }
    None
}

// A welded endpoint may carry a different normal. Use each incident
// face's own interpolation, rejecting a cancelling or non-finite blend.
// The operand and final-cut paths only accept constant endpoint normals.
pub(super) fn split_normal(a: [f32; 3], b: [f32; 3], fraction: Option<f64>) -> Option<[f32; 3]> {
    if a == b {
        return Some(a);
    }
    let t = fraction?;
    let blended = std::array::from_fn(|k| f64::from(a[k]) * (1.0 - t) + f64::from(b[k]) * t);
    crate::math::v3::normalize(blended, 0.0).map(|n| n.map(|x| x as f32))
}
