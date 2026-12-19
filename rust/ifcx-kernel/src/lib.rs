// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The ifcx-param [`Kernel`] over ifc-lite geometry.
//!
//! `ifcx-param` evaluates a parametric definition to records and bakes them through a
//! [`Kernel`]; this crate is the kernel ifc-lite brings. Callers pass [`IfcLiteKernel`] to
//! `Evaluation::bake` and learn nothing about ifc-lite's profiles or meshes.
//!
//! For `block` and `extrude` the spec fixes the mesh exactly (ifcx-param `spec/ops.md`,
//! Solids) and the bake rejects any other, so the kernel returns the crate's rules mesh. ifc-lite
//! still extrudes the outline first, and a solid it cannot build is rejected. An outline its
//! profile's own frame placed comes with its cap triangulated, which is never clipped again, so
//! ifc-lite does not extrude that one. Nothing here meters work, so no call is left pending.

use ifc_lite_geometry::{ensure_cw, extrude_profile, Point2, Profile2D};
use ifcx_param::kernel::{spec_mesh, Kernel, KernelFailure, Mesh, Outline};

/// The ifc-lite [`Kernel`].
#[derive(Debug, Default, Clone, Copy)]
pub struct IfcLiteKernel;

impl Kernel for IfcLiteKernel {
    fn extrude(&mut self, outline: &Outline, levels: [f64; 2]) -> Result<Mesh, KernelFailure> {
        if matches!(outline, Outline::PlacedPolygon { .. }) {
            return spec_mesh(outline, levels);
        }
        let solid = extrude_profile(&profile(outline)?, levels[1] - levels[0], None)
            .map_err(|e| KernelFailure::Rejected(format!("ifc-lite extrusion: {e}")))?;
        if solid.indices.is_empty() {
            return Err(KernelFailure::Rejected(
                "ifc-lite extrusion gave no triangles".into(),
            ));
        }
        spec_mesh(outline, levels)
    }
}

/// The outline as an ifc-lite profile: a hollow outline's inner ring becomes a clockwise hole.
fn profile(outline: &Outline) -> Result<Profile2D, KernelFailure> {
    let ring = |r: &[[f64; 2]]| {
        r.iter()
            .map(|&[u, v]| Point2::new(u, v))
            .collect::<Vec<_>>()
    };
    Ok(match outline {
        Outline::Polygon(r) | Outline::Circle { ring: r, .. } => Profile2D::new(ring(r)),
        Outline::Hollow { outer, inner } => {
            let mut p = Profile2D::new(ring(outer));
            p.add_hole(ensure_cw(&ring(inner)));
            p
        }
        other => {
            return Err(KernelFailure::Rejected(format!(
                "outline kind not supported: {other:?}"
            )))
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ifc_lite_geometry::compute_signed_area;

    /// The inner ring becomes one clockwise hole whichever way it winds.
    #[test]
    fn a_hollow_inner_ring_is_a_clockwise_hole() {
        let outer = vec![[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]];
        let ccw = vec![[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]];
        let cw: Vec<_> = ccw.iter().rev().copied().collect();
        for inner in [ccw, cw] {
            let p = profile(&Outline::Hollow {
                outer: outer.clone(),
                inner,
            })
            .expect("a profile");
            assert_eq!(p.holes.len(), 1);
            assert!(compute_signed_area(&p.holes[0]) < 0.0);
        }
    }
}
