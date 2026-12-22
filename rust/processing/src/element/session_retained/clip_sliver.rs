// SPDX-License-Identifier: MPL-2.0
//! #7955: a plain halfspace clip that leaves a removable sliver on its removed side. Close
//! to a parallel end cap the kernel treats the plane as coincident and keeps the wedge
//! (ISSUE_129 #271772: 4.9 µm deep, +2.4e-5 volume). A product whose published mesh still
//! holds more material beyond one of its plane clips than the frozen volume limit allows is
//! refused, never trimmed. Rounding-sized overshoot of a clean cut is far below that limit.
use super::runtime::ReceiptEvidence;
use super::*;
use ifc_lite_geometry::{document::{retained_wire, PrismRole}, program::transactions::relative_frame, BoolOp};

const IDENTITY: [f64; 16] = [1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.];

/// Volume of a closed mesh beyond z = 0 in `plane_from_part` coordinates, whose +Z is the
/// clip's removed side. By the divergence theorem with the field (0, 0, z) the cap on z = 0
/// contributes nothing, so only the triangles' parts with z > 0 are integrated.
pub fn volume_beyond(positions: &[f64], indices: &[u32], plane_from_part: &[f64; 16]) -> Option<f64> {
    let m = plane_from_part;
    let point = |index: u32| -> Option<[f64; 3]> {
        let at = usize::try_from(index).ok()?.checked_mul(3)?;
        let p: &[f64] = positions.get(at..at.checked_add(3)?)?;
        let q: [f64; 3] = std::array::from_fn(|i| m[i] * p[0] + m[i + 4] * p[1] + m[i + 8] * p[2] + m[i + 12]);
        // A non-finite corner fails every `> 0.` test: it would read as nothing beyond the plane.
        q.iter().all(|v| v.is_finite()).then_some(q)
    };
    let mut volume = 0.;
    let mut polygon: Vec<[f64; 3]> = Vec::with_capacity(4);
    for triangle in indices.chunks_exact(3) {
        let corners = [point(triangle[0])?, point(triangle[1])?, point(triangle[2])?];
        if corners.iter().all(|c| c[2] <= 0.) { continue; }
        polygon.clear();
        for i in 0..3 {
            let (a, b) = (corners[i], corners[(i + 1) % 3]);
            if a[2] > 0. { polygon.push(a); }
            if (a[2] > 0.) != (b[2] > 0.) {
                let t = a[2] / (a[2] - b[2]);
                polygon.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), 0.]);
            }
        }
        for i in 1..polygon.len().saturating_sub(1) {
            let (a, b, c) = (polygon[0], polygon[i], polygon[i + 1]);
            let projected = ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2.;
            volume += projected * (a[2] + b[2] + c[2]) / 3.;
        }
    }
    volume.is_finite().then_some(volume.abs())
}

/// Whether the material beyond a clip plane is within the frozen volume limit of the part.
pub fn within_clip_limit(beyond: f64, part_volume: f64, curved: bool) -> bool {
    beyond <= super::layer_caps::relative_tolerance(curved) * part_volume
}

/// Every plain halfspace on the host spine of this Boolean result, as (entity, plane <- result).
/// Later Differences only remove, so an earlier plane still bounds the result. Any other
/// operator can add material back beyond it, and ends the walk.
fn spine_planes<R: NumericalReceipt>(root: &RuntimeRealization<R>) -> Vec<(u32, [f64; 16])> {
    let mut planes = Vec::new();
    let mut from_part = IDENTITY;
    for node in root.host_spine() {
        let ReceiptEvidence::Boolean { operation, world_from_left, world_from_right, world_from_evaluation, .. } = node.kind.evidence() else { break };
        let [Some(_), Some(right)] = &node._inputs else { break };
        match operation {
            BoolOp::Difference => {
                if right.is_prism(PrismRole::HalfSpace) {
                    if let (Ok(frame), ReceiptEvidence::Construction(c)) = (relative_frame(*world_from_right, *world_from_evaluation), right.kind.evidence()) {
                        planes.push((c.request().recipe().solid_id(), retained_wire::multiply(frame, from_part)));
                    }
                }
            }
            BoolOp::Intersection if right.is_prism(PrismRole::LayerRegion) => {}
            _ => break,
        }
        // The walk continues into the left input, which `host_spine` yields next.
        let Ok(frame) = relative_frame(*world_from_left, *world_from_evaluation) else { break };
        from_part = retained_wire::multiply(frame, from_part);
    }
    planes
}

pub(super) fn admit<R: NumericalReceipt>(witness: &witness::RuntimeProductWitness<R>)
    -> Result<(), RetainedExecutionError> {
    witness.resources.with_scope(|| {
        for value in witness.plan.values() {
            let (_, node) = witness.ledger.iter().find(|(v, _)| v.as_ref().definition() == value.definition())
                .ok_or_else(|| protocol(ReceiptFailure::UndischargedDefinition))?;
            let (base, _) = super::affine_final::chain(node, witness.ledger.len())?;
            let Some(mesh) = base.kind.mesh() else { continue };
            let planes = spine_planes(base);
            if planes.is_empty() { continue; }
            admit_part(mesh.positions, mesh.indices, &planes, super::publication::host_curved(base))?;
        }
        Ok(())
    })
}

/// Measure one published part against every clip plane on its host spine. A mesh
/// the measurement cannot evaluate (non-finite or out-of-bounds corners) is
/// refused at the plane it was measured for, never admitted as a clean cut.
fn admit_part(positions: &[f64], indices: &[u32], planes: &[(u32, [f64; 16])], curved: bool)
    -> Result<(), RetainedExecutionError> {
    let Some(&(first, _)) = planes.first() else { return Ok(()) };
    let part_volume = super::chordal::mesh_volume(positions, indices)
        .ok_or(RetainedExecutionError::ClipSliver { entity: Some(first) })?;
    for &(entity, plane) in planes {
        resource::charge(resource::Cost { work: (indices.len() as u64) / 3, ..Default::default() })
            .map_err(RetainedExecutionError::Stopped)?.retain();
        let measured = volume_beyond(positions, indices, &plane);
        if !measured.is_some_and(|beyond| within_clip_limit(beyond, part_volume, curved)) {
            return Err(RetainedExecutionError::ClipSliver { entity: Some(entity) });
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{admit_part, RetainedExecutionError, IDENTITY};

    /// A unit cube; the plane z' = z - 1 is its top face, so a clean cut leaves nothing beyond.
    fn cube() -> (Vec<f64>, Vec<u32>, [f64; 16]) {
        let positions = (0..8).flat_map(|i| [(i & 4) as f64 / 4., (i & 2) as f64 / 2., (i & 1) as f64]).collect();
        let indices = vec![0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3];
        let mut top = IDENTITY;
        top[14] = -1.;
        (positions, indices, top)
    }

    // #14048: an unmeasurable part or plane was skipped, admitting geometry that was never measured.
    #[test]
    fn unmeasurable_clip_geometry_refuses_at_its_plane() {
        let (positions, indices, top) = cube();
        assert!(admit_part(&positions, &indices, &[(9, top)], false).is_ok());
        let mut poisoned = positions.clone();
        poisoned[0] = f64::NAN;
        assert!(matches!(admit_part(&poisoned, &indices, &[(9, top)], false),
            Err(RetainedExecutionError::ClipSliver { entity: Some(9) })));
        let mut unmeasured = top;
        unmeasured[14] = f64::NAN;
        assert!(matches!(admit_part(&positions, &indices, &[(9, top), (11, unmeasured)], false),
            Err(RetainedExecutionError::ClipSliver { entity: Some(11) })));
        // No plane on the spine: nothing to measure, so nothing refuses.
        assert!(admit_part(&poisoned, &indices, &[], false).is_ok());
    }
}
