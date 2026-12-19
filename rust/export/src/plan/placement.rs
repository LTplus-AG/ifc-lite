// SPDX-License-Identifier: MPL-2.0
//! Placement patch: rewrite a product's `IfcLocalPlacement`
//! `RelativePlacement` from a caller-supplied 4x4, relative to whatever
//! `PlacementRelTo` already names — that attribute is never touched, so the
//! parent relationship the source encoded stays exactly as it was.
//!
//! The new `Location`/`Axis`/`RefDirection` are written as fresh
//! `IfcCartesianPoint`/`IfcDirection` records rather than edited in place,
//! even when the old ones are unshared: `IfcAxis2Placement3D` is itself
//! usually unshared but its `Location`/`Axis` sub-records occasionally are
//! (two placements at the same origin), and this executor has no per-slot
//! sharing check finer than the placement record itself. Always appending
//! keeps that case from silently repointing someone else's origin.
//!
//! The old chain does not just sit there unreferenced: [`sweep_orphans`]
//! walks forward from the one edge this patch actually removed
//! (`RelativePlacement` no longer names the old `IfcAxis2Placement3D`) and
//! prunes whatever that leaves with no OTHER live referrer, cascading into
//! the old point/directions the same way. It starts from that one known
//! edge, not from a whole-file walk, so it can only ever remove something
//! this patch orphaned, together with what the plan already removed (an
//! earlier move's old chain sharing the point, a deleted object's
//! placement; see [`Released`]): a record still used elsewhere keeps a
//! referrer and stops the walk, and a record that was already unreferenced
//! in the source is never visited at all.

use std::collections::{HashMap, HashSet, VecDeque};

use ifc_lite_geometry::math::v3::{cross, dot};

use crate::step_ids::IdAllocator;

use super::attrs::attribute_index;
use super::index::FileIndex;
use super::types::PlacementPatch;

#[derive(Debug)]
pub(crate) struct PlacementWrite {
    /// New records to append, in order, already STEP-serialized without a
    /// trailing newline.
    pub(crate) new_records: Vec<(u32, String)>,
    /// The existing `IfcLocalPlacement`'s `RelativePlacement` attribute
    /// index and its new value (a `#ref` to the freshly appended
    /// `IfcAxis2Placement3D`).
    pub(crate) repoint: (u32, usize, String),
    /// Records this patch's OWN redirect leaves with no referrer at all,
    /// found by [`sweep_orphans`] — the caller drops these from the output.
    pub(crate) orphaned: HashSet<u32>,
}

/// [`resolve_placement_in`] for a patch alone in its plan: nothing removed
/// yet, nothing released.
#[cfg(test)]
pub(crate) fn resolve_placement(
    index: &FileIndex,
    file_schema: &str,
    object_id: u32,
    patch: &PlacementPatch,
    ids: &mut IdAllocator,
) -> Result<PlacementWrite, String> {
    resolve_placement_in(index, file_schema, object_id, patch, ids, (&HashSet::new(), &mut Released::default()))
}

/// Rewrite `object_id`'s local placement to `patch`, sweeping what the
/// redirect leaves unreferenced, given the records the plan has already
/// removed and what earlier patches released (see [`Released`]).
pub(crate) fn resolve_placement_in(
    index: &FileIndex,
    file_schema: &str,
    object_id: u32,
    patch: &PlacementPatch,
    ids: &mut IdAllocator,
    (already_removed, released): (&HashSet<u32>, &mut Released),
) -> Result<PlacementWrite, String> {
    let object_type = index.type_of(object_id).unwrap_or_default();
    let op_idx = attribute_index(file_schema, &object_type, "ObjectPlacement")
        .ok_or_else(|| format!("{object_type} has no ObjectPlacement attribute in {file_schema}"))?;
    let placement_id = index
        .attrs(object_id)
        .and_then(|a| a.get(op_idx).and_then(|a| a.scalar))
        .ok_or("object carries no ObjectPlacement reference to patch")?;
    let placement_type = index.type_of(placement_id).unwrap_or_default();
    if placement_type == "IFCGRIDPLACEMENT" {
        return Err("IfcGridPlacement is grid-relative, not a local transform this executor can rewrite".into());
    }
    if placement_type == "IFCLINEARPLACEMENT" {
        return Err("IfcLinearPlacement is curve-relative, not a local transform this executor can rewrite".into());
    }
    if placement_type != "IFCLOCALPLACEMENT" {
        return Err(format!("ObjectPlacement is {placement_type}, not an IfcLocalPlacement"));
    }

    // Shared when more than one product's OWN ObjectPlacement names this
    // same IfcLocalPlacement — not counting a child's PlacementRelTo chain,
    // which is the normal parent/child shape and not what "shared" means
    // here.
    let sharing_products: HashSet<u32> = index
        .referrers(placement_id)
        .iter()
        .filter(|&&(referrer, idx)| {
            let rtype = index.type_of(referrer).unwrap_or_default();
            attribute_index(file_schema, &rtype, "ObjectPlacement") == Some(idx)
        })
        .map(|&(referrer, _)| referrer)
        .collect();
    if sharing_products.len() > 1 {
        return Err(format!(
            "IfcLocalPlacement #{placement_id} is shared by {} products; refusing rather than moving them together",
            sharing_products.len()
        ));
    }

    let relplacement_idx = attribute_index(file_schema, "IFCLOCALPLACEMENT", "RelativePlacement")
        .ok_or("IFCLOCALPLACEMENT has no RelativePlacement attribute in this schema")?;
    let old_axis_placement = index.attrs(placement_id).and_then(|a| a.get(relplacement_idx).and_then(|a| a.scalar));

    let (new_records, a2p_id) = axis_placement_records(&patch.matrix, ids)?;

    let orphaned = match old_axis_placement {
        Some(old) => sweep_orphans(index, already_removed, released, old),
        None => HashSet::new(),
    };

    Ok(PlacementWrite { new_records, repoint: (placement_id, relplacement_idx, format!("#{a2p_id}")), orphaned })
}

/// How many of its referrers each record has lost to the plan so far: the
/// removed records that named it, and the placements that stopped naming
/// it. One per plan resolution, shared by every placement patch, so a point
/// or an axis placement two moved placements shared goes once neither names
/// it, and so does one a deleted object's placement shared. Seeded from the
/// plan's removals the first time a placement is swept; every record a
/// sweep prunes adds its own references.
#[derive(Default)]
pub(crate) struct Released {
    lost: Option<HashMap<u32, usize>>,
}

/// Walk forward from `to`, the record a redirect just stopped naming: if it
/// has lost every referrer it had ([`Released`]), it is orphaned, so it is
/// pruned and the walk continues from ITS own outgoing references (the old
/// point/directions), each checked the same way. Counted, never listed, so
/// a direction a thousand placements share costs no referrer list and no
/// extra pass. `IfcProject` is the only protected stop; an id the file does
/// not declare names nothing to prune. A record whose count has not been
/// collected yet is treated as still referenced this round.
fn sweep_orphans(index: &FileIndex, already_removed: &HashSet<u32>, released: &mut Released, to: u32) -> HashSet<u32> {
    let lost = released.lost.get_or_insert_with(|| {
        let mut lost: HashMap<u32, usize> = HashMap::new();
        for &r in already_removed {
            for target in index.refs_of(r) {
                *lost.entry(target).or_default() += 1;
            }
        }
        lost
    });
    *lost.entry(to).or_default() += 1;
    let mut pruned = HashSet::new();
    let mut queue: VecDeque<u32> = VecDeque::from([to]);
    while let Some(id) = queue.pop_front() {
        if pruned.contains(&id) || already_removed.contains(&id) || !index.contains(id) {
            continue;
        }
        if index.type_of(id).as_deref() == Some("IFCPROJECT") {
            continue;
        }
        let Some(referrers) = index.referrer_count(id) else { continue };
        if referrers <= lost.get(&id).copied().unwrap_or(0) {
            pruned.insert(id);
            let mut targets: Vec<u32> = index.refs_of(id).into_iter().collect();
            targets.sort_unstable();
            for target in targets {
                *lost.entry(target).or_default() += 1;
                queue.push_back(target);
            }
        }
    }
    pruned
}

/// Refuse a matrix that cannot become an `IfcAxis2Placement3D`: a
/// non-finite entry (not a STEP real), or anything beyond a rotation and a
/// translation. The placement holds only its Z and X axes, so a zero or
/// parallel pair, a reflection, scale, shear or projective row would be
/// dropped without a word.
pub(crate) fn check_matrix(m: &[[f64; 4]; 4]) -> Result<(), String> {
    if m.iter().flatten().any(|v| !v.is_finite()) {
        return Err("placement matrix has a non-finite entry".into());
    }
    let col = |c: usize| [m[0][c], m[1][c], m[2][c]];
    let (x, y, z) = (col(0), col(1), col(2));
    let unit = |v: [f64; 3]| (dot(v, v) - 1.0).abs() <= 1e-6;
    let orthogonal = dot(x, y).abs() <= 1e-6 && dot(y, z).abs() <= 1e-6 && dot(z, x).abs() <= 1e-6;
    let right_handed = dot(cross(x, y), z) > 0.0;
    let affine = (m[3][0].abs() + m[3][1].abs() + m[3][2].abs() + (m[3][3] - 1.0).abs()) <= 1e-9;
    if !(unit(x) && unit(y) && unit(z) && orthogonal && right_handed && affine) {
        return Err("placement matrix is not a rotation and a translation".into());
    }
    Ok(())
}

/// A fresh `IfcAxis2Placement3D` for `matrix` (row-major; translation in
/// the last column, local Z in the third, local X in the first), with its
/// own point and directions. Returns the records in order and the axis
/// placement's id. Shared by the placement patch and by
/// [`super::Disposition::Add`], so there is one reading of the matrix.
pub(crate) fn axis_placement_records(
    m: &[[f64; 4]; 4],
    ids: &mut IdAllocator,
) -> Result<(Vec<(u32, String)>, u32), String> {
    check_matrix(m)?;
    let location = (m[0][3], m[1][3], m[2][3]);
    let axis = (m[0][2], m[1][2], m[2][2]);
    let ref_dir = (m[0][0], m[1][0], m[2][0]);

    let cp_id = ids.allocate().ok_or("id space exhausted while writing a placement")?;
    let axis_id = ids.allocate().ok_or("id space exhausted while writing a placement")?;
    let refdir_id = ids.allocate().ok_or("id space exhausted while writing a placement")?;
    let a2p_id = ids.allocate().ok_or("id space exhausted while writing a placement")?;

    let records = vec![
        (cp_id, format!("#{cp_id}=IFCCARTESIANPOINT(({},{},{}));", fmt(location.0), fmt(location.1), fmt(location.2))),
        (axis_id, format!("#{axis_id}=IFCDIRECTION(({},{},{}));", fmt(axis.0), fmt(axis.1), fmt(axis.2))),
        (refdir_id, format!("#{refdir_id}=IFCDIRECTION(({},{},{}));", fmt(ref_dir.0), fmt(ref_dir.1), fmt(ref_dir.2))),
        (a2p_id, format!("#{a2p_id}=IFCAXIS2PLACEMENT3D(#{cp_id},#{axis_id},#{refdir_id});")),
    ];
    Ok((records, a2p_id))
}

/// The identity 4x4, row-major: no rotation, no translation.
pub const IDENTITY: [[f64; 4]; 4] = [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 1.0]];

/// A STEP real literal always carries a decimal point (`1.` not `1`).
pub(crate) fn fmt(v: f64) -> String {
    let s = format!("{v}");
    if s.contains('.') { s } else { format!("{s}.") }
}

#[cfg(test)]
#[path = "placement_tests.rs"]
mod tests;
