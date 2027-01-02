// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #4692: the sequential void loop took "did the single-cutter subtract cut
//! the host" from the result's triangle count and a 0.1 % volume test, not
//! from the kernel.

use super::*;
use crate::mesh::Mesh;

/// A vertical triangular prism over `(x, y)` corners, from `z0` to `z1`,
/// wound outward.
fn triangular_prism(corners: [(f32, f32); 3], z0: f32, z1: f32) -> Mesh {
    let mut m = Mesh::new();
    let n = [0.0, 0.0, 1.0];
    for &(x, y) in &corners {
        m.positions.extend_from_slice(&[x, y, z0]);
        m.normals.extend_from_slice(&n);
    }
    for &(x, y) in &corners {
        m.positions.extend_from_slice(&[x, y, z1]);
        m.normals.extend_from_slice(&n);
    }
    // Corners are counter-clockwise seen from +Z: bottom reversed, top as is.
    m.indices.extend_from_slice(&[0, 2, 1, 3, 4, 5]);
    for i in 0..3u32 {
        let j = (i + 1) % 3;
        m.indices.extend_from_slice(&[i, j, 3 + j, i, 3 + j, 3 + i]);
    }
    m
}

/// What the mitre removes, bounded loosely around 1/512 m³ and well under
/// the 0.1 % band (0.004 m³). The #635 box fallback removes the wedge's whole
/// x extent through the wall, 0.0078 m³, and pulls the +X edge in from 8.
fn removed_is_the_mitre(removed: f64) -> bool {
    (0.0015..0.003).contains(&removed)
}

/// An 8 x 0.25 x 2 m wall mitred at its +X end by a wedge that removes
/// 1/512 m³ of 4 m³ (0.05 %).
/// The mitred wall is still six planar quads, so the kernel's cut has the
/// host's triangle count, and the volume it removed is under the 0.1 % noise
/// band. On origin/main the loop read that real cut as "no change", threw it
/// away, and the fallback's engulf guard then left the wall un-cut.
#[test]
fn a_same_count_cut_under_the_volume_band_is_kept_4692() {
    let host =
        GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(8.0, 0.25, 2.0));
    // The mitre runs from (8, 0) to (8 - 1/128, 0.25), extended past both faces.
    let wedge = triangular_prism(
        [(8.007_812_5, -0.25), (8.5, 0.5), (7.984_375, 0.5)],
        -1.0,
        3.0,
    );
    let (mn, mx) = wedge.bounds();
    let (mn, mx) = (
        Point3::new(mn.x as f64, mn.y as f64, mn.z as f64),
        Point3::new(mx.x as f64, mx.y as f64, mx.z as f64),
    );

    // Premise, on the kernel alone: the cut keeps the count and moves the
    // volume by under 0.1 %.
    let GroupCut::Cut(direct) = ClippingProcessor::new().subtract_mesh(&host, &wedge) else {
        panic!("premise: the kernel cuts the mitre");
    };
    assert_eq!(
        direct.triangle_count(),
        host.triangle_count(),
        "premise: same triangle count"
    );
    assert!(crate::mesh_check::directed_closed(&direct), "the mitre cap must meet both sides");
    let removed = mesh_signed_volume(&host).abs() - mesh_signed_volume(&direct).abs();
    assert!(
        removed_is_the_mitre(removed),
        "premise: the wedge removes about 1/512 m³, got {removed}"
    );

    let openings = vec![CutterKind::NonRectangular(
        wedge,
        mn,
        mx,
        Some(Vector3::new(0.0, 0.0, 1.0)),
    )];
    let ctx = VoidContext {
        merged_openings: openings.clone(),
        openings,
        param: None,
        bool2d: None,
    };
    let router = GeometryRouter::new();
    let bounds = world_host_bounds(&host);
    let out = router.cut_in_frame(host.clone(), &ctx, 7, bounds, false);

    let removed = mesh_signed_volume(&host).abs() - mesh_signed_volume(&out).abs();
    let (_, hi) = out.bounds();
    assert!(
        removed_is_the_mitre(removed) && hi.x == 8.0,
        "the mitre must be the wedge the kernel cut (about 1/512 m³ removed, +X edge still at 8), \
         got {removed} m³ removed and max x {}",
        hi.x
    );
}

/// #14976, #15111: after the element allowance runs out, the #635 box
/// fallback must leave the two skins intact and report the omitted cavity.
#[test]
fn refused_overlapping_cavities_do_not_punch_through_the_slab_14976() {
    use crate::kernel::budget::{
        self,
        incidence_work::{self, ELEMENT_LIMIT, OP_LIMIT},
    };
    use crate::mesh_check::{directed_closed_exact, signed_volume};

    const ID: u32 = 22;
    let slab = GeometryRouter::make_box_mesh(
        Point3::new(-0.55, -0.55, -0.4),
        Point3::new(0.55, 0.55, 0.0),
    );
    // Send the overlapping solids as meshes so the analytic box path cannot
    // answer before the exact cut exhausts its allowance.
    let openings = [(-0.25, 0.05, 0.25), (-0.05, 0.25, 0.2)]
        .into_iter()
        .map(|(left, right, half)| {
            let lo = Point3::new(left, -half, -0.3);
            let hi = Point3::new(right, half, -0.088);
            CutterKind::NonRectangular(
                GeometryRouter::make_box_mesh(lo, hi),
                lo,
                hi,
                Some(Vector3::z()),
            )
        })
        .collect::<Vec<_>>();
    let context = VoidContext {
        merged_openings: openings.clone(),
        openings,
        param: None,
        bool2d: None,
    };
    let execution = Execution::new(Default::default());
    let (result, telemetry) = {
        let _element = budget::enter_element();
        for _ in 0..ELEMENT_LIMIT / OP_LIMIT {
            budget::begin();
            incidence_work::spend(OP_LIMIT as usize).unwrap();
        }
        budget::begin();
        assert!(incidence_work::spend(1).is_err());
        crate::telemetry_transaction::capture(|| execution.cut_in_host_frame(slab, &context, ID))
    };
    let router = GeometryRouter::new();
    let mut decoder =
        ifc_lite_core::EntityDecoder::new("#22=IFCSLAB('slab',$,$,$,$,$,$,$,.FLOOR.);");
    let entity = decoder.decode_by_id(ID).unwrap();
    let effects = execution.finish();
    effects.publish_refusals(&router, &entity);
    effects.publish(&router);
    telemetry.commit();
    let (_, refusals) = router.take_budget_refusal_report();
    assert!(
        refusals.iter().any(|r| r.product_id == Some(ID)
            && r.budget == "incidence work per element"
            && u64::from(r.limit) == ELEMENT_LIMIT
            && r.reached > ELEMENT_LIMIT),
        "{refusals:?}"
    );
    assert!(!router.take_csg_failures()[&ID].is_empty());
    assert!(directed_closed_exact(&result));
    // A reported refusal leaves the whole slab (0.484 m³). A valid cavity
    // would leave 0.43524 m³ and cutting through would leave just 0.392 m³.
    assert!((signed_volume(&result) - 0.484).abs() < 1.0e-5);
}

/// #15450: the same mitre crosses the diagonal of each cap 244 um short of the
/// corner it ends at. One cap ended at that crossing and the side faces at the
/// corner, which left four open edges and removed 17 % too much.
#[test]
fn a_mitre_through_the_end_of_a_face_diagonal_leaves_the_wall_closed_15450() {
    let host =
        GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(8.0, 0.25, 2.0));
    let wedge = triangular_prism(
        [(8.007_812_5, -0.25), (8.5, 0.5), (7.984_375, 0.5)],
        -1.0,
        3.0,
    );
    let GroupCut::Cut(direct) = ClippingProcessor::new().subtract_mesh(&host, &wedge) else {
        panic!("premise: the kernel cuts the mitre");
    };
    assert!(
        crate::exact_topology::strict_closed_mesh(&direct),
        "every edge must pair exactly: {:?} {:?}",
        direct.positions,
        direct.indices
    );
    let removed = mesh_signed_volume(&host).abs() - mesh_signed_volume(&direct).abs();
    assert!((removed - 1.0 / 512.0).abs() < 1.0e-9, "removed {removed} m³, expected 1/512 m³");
}
