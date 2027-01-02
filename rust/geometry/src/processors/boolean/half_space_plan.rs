// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Owned source-space plane of an `IfcHalfSpaceSolid`: the preflight half of
//! the plane clip. Reading the entity (and every default/refusal it carries)
//! happens here; the mesh numerics consume the owned plan afterwards.

use super::half_space_own_face::clip_contact;
use super::halfspace_cap::cap_clipped_section;
use crate::csg::{ClippingProcessor, Plane};
use crate::placement::Axis2Placement;
use crate::{Error, Mesh, Point3, Result, Vector3};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

/// A half-space's clipping plane, in the representation item's local,
/// pre-placement, pre-scale coordinates (the element's `ObjectPlacement` is
/// folded in later by `apply_placement`).
#[derive(Debug, Clone, Copy)]
pub(crate) struct HalfSpacePlan {
    pub(crate) point: Point3<f64>,
    pub(crate) normal: Vector3<f64>,
    /// `AgreementFlag`, defaulting to `true`: the material is on the negative
    /// side of the surface normal.
    pub(crate) agreement: bool,
}

impl HalfSpacePlan {
    /// Read `IfcHalfSpaceSolid.BaseSurface` (an `IfcPlane`) and its Position.
    pub(crate) fn lower(half_space: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<Self> {
        // IfcHalfSpaceSolid attributes: BaseSurface, AgreementFlag.
        let surface_attr = half_space
            .get(slot::IfcHalfSpaceSolid::BASE_SURFACE.index())
            .ok_or_else(|| Error::geometry("HalfSpaceSolid missing BaseSurface".to_string()))?;

        let surface = decoder
            .resolve_ref(surface_attr)?
            .ok_or_else(|| Error::geometry("Failed to resolve BaseSurface".to_string()))?;

        let agreement = half_space
            .get_bool(slot::IfcHalfSpaceSolid::AGREEMENT_FLAG.index())
            .unwrap_or(true);

        if surface.ifc_type != IfcType::IfcPlane {
            return Err(Error::geometry(format!(
                "Expected IfcPlane for HalfSpaceSolid, got {}",
                surface.ifc_type
            )));
        }

        let position_attr = surface
            .get(slot::IfcPlane::POSITION.index())
            .ok_or_else(|| Error::geometry("IfcPlane missing Position".to_string()))?;

        let position = decoder
            .resolve_ref(position_attr)?
            .ok_or_else(|| Error::geometry("Failed to resolve Plane position".to_string()))?;

        // Location = plane point; Z-axis (Axis) = plane normal.
        let transform = Axis2Placement::read_3d(&position, decoder)?.matrix();
        let point = Point3::new(transform[(0, 3)], transform[(1, 3)], transform[(2, 3)]);
        let normal =
            Vector3::new(transform[(0, 2)], transform[(1, 2)], transform[(2, 2)]).normalize();

        Ok(Self {
            point,
            normal,
            agreement,
        })
    }

    pub(crate) fn new(point: Point3<f64>, normal: Vector3<f64>, agreement: bool) -> Self {
        Self {
            point,
            normal,
            agreement,
        }
    }

    /// The same plane with `rtc_file_units` subtracted from its point in f64.
    pub(crate) fn in_rtc_frame(mut self, rtc_file_units: Option<(f64, f64, f64)>) -> Self {
        if let Some((x, y, z)) = rtc_file_units {
            self.point -= Vector3::new(x, y, z);
        }
        self
    }

    /// DIFFERENCE with this half-space on an owned mesh. `clip_mesh` KEEPS the
    /// +`clip_normal` side (`csg/plane_eps.rs`). AgreementFlag .T. puts the
    /// half-space material on the NEGATIVE side of the surface normal, .F. on
    /// the positive side (as in the prism builder and `halfspace_cap.rs`), and
    /// the material is what gets removed.
    pub(crate) fn clip(self, mesh: &Mesh) -> Result<Mesh> {
        let clip_normal = if self.agreement {
            self.normal
        } else {
            -self.normal
        };

        let plane = Plane::new(self.point, clip_normal);
        let processor = ClippingProcessor::new();
        // The clip below keeps a face on the plane even where all its material
        // goes (#15161).
        let clip_eps = processor.clip_eps(mesh, &plane);
        if let Some(result) = clip_contact(&processor, mesh, &plane, clip_eps) {
            return result;
        }
        let mut clipped = processor.clip_mesh_at(mesh, &plane, clip_eps);
        let _capped = cap_clipped_section(&mut clipped, self.point, clip_normal, clip_eps);
        Ok(clipped)
    }

    /// False when no corner of `mesh` lies further on the kept side than f32
    /// rounding can lift it. A corner is rounded twice: in the solid's own
    /// system, where its coordinates are about the solid's size, and in place.
    /// A profile that lies far from its own origin and is moved back by the
    /// position is recentred before the first rounding when it is extruded,
    /// plain or tapered (`center_returned_profiles`, #15208). Not covered: one
    /// that is not recentred, because another corner of the solid lies near the
    /// origin or because it is swept another way. It is rounded more coarsely
    /// than this, and nothing in `mesh` tells.
    pub(crate) fn leaves_a_solid(self, mesh: &Mesh) -> bool {
        let Some(normal) = self.normal.try_normalize(1e-12) else {
            return true;
        };
        let kept = if self.agreement { normal } else { -normal };
        let half_step = |c: f32| 0.5 * f64::from(c.abs().next_up() - c.abs());
        let (min, max) = mesh.bounds();
        let own = 3.0_f64.sqrt() * half_step((max - min).norm());
        mesh.indices.iter().any(|&i| {
            let at = i as usize * 3;
            mesh.positions.get(at..at + 3).is_some_and(|p| {
                let (mut height, mut slack) = (0.0, own);
                for axis in 0..3 {
                    height += (f64::from(p[axis]) - self.point[axis]) * kept[axis];
                    slack += half_step(p[axis]) * kept[axis].abs();
                }
                height > slack
            })
        })
    }

    pub(crate) fn components(self) -> (Point3<f64>, Vector3<f64>, bool) {
        (self.point, self.normal, self.agreement)
    }
}
