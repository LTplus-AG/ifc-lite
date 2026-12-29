// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for the 2D opening-subtraction eligibility logic
//! ([`super`]). Split into a `*_tests.rs` file (module-size-ratchet exempt) and
//! attached to the parent via `#[path]` so it keeps access to the parent's
//! private helpers.

use super::*;
use crate::GeometryRouter;
use super::super::probe::ExtrudedSolidInfo as ExtrudedSolidLike;
use nalgebra::{Point3, Rotation3};

// Host: extruded +Z over [0, 4] in its own profile frame, placed in the world
// by a translation and a rotation about Z.
//
// The host placement is deliberately NOT the identity. With `host_m == I` the
// host frame coincides with world, `hm_inv` is the identity, and production's
// `let to_host = hm_inv * op.m;` (bool2d_path.rs) is indistinguishable from
// `let to_host = op.m;` — the inverse that the real caller passes
// (`host.m.try_inverse()`) is then never exercised by any test in the crate.
const HZ_MIN: f64 = 0.0;
const HZ_MAX: f64 = 4.0;

/// The host's object placement: translate to (3, -2, 5), rotated 30° about Z.
/// Rotating about Z keeps the host's extrusion direction on world +Z (see
/// [`host_axis`]) while making the host frame differ from world in every
/// component the footprint projection reads.
fn host_m() -> Matrix4<f64> {
    Matrix4::new_translation(&Vector3::new(3.0, -2.0, 5.0))
        * Rotation3::from_axis_angle(&Vector3::z_axis(), 30.0_f64.to_radians()).to_homogeneous()
}

/// The inverse the real caller computes (`host.m.try_inverse()`,
/// bool2d_path.rs) — a genuine inverse of [`host_m`], not the identity.
fn hm_inv() -> Matrix4<f64> {
    let m = host_m();
    m.try_inverse().expect("host placement is invertible")
}

/// The host extrusion direction in WORLD space, as production derives it
/// (`host_rot * (0, 0, dir_sign)`). [`host_m`]'s rotation is about Z, so this
/// stays +Z even though the placement is non-identity.
fn host_axis() -> Vector3<f64> {
    Vector3::new(0.0, 0.0, 1.0)
}

/// A unit-square opening solid at `center` (host-local XY), swept `depth`
/// along `axis` (host-local), with `dir_sign`.
///
/// The returned placement is in WORLD space — `host_m() * (host-local
/// placement)` — exactly as `opening.m` reaches production from the decoder.
/// The same host-local footprint is therefore recovered only if
/// `opening_solid_footprint` really applies `hm_inv`.
fn opening(
    center: (f64, f64, f64),
    axis: Vector3<f64>,
    depth: f64,
    dir_sign: f64,
) -> ExtrudedSolidLike {
    // Rotate the profile's local +Z onto `axis`, then translate to `center`.
    let z = Vector3::new(0.0, 0.0, 1.0);
    let rot = Rotation3::rotation_between(&z, &axis)
        .unwrap_or_else(Rotation3::identity)
        .to_homogeneous();
    let m = host_m() * Matrix4::new_translation(&Vector3::new(center.0, center.1, center.2)) * rot;
    let profile = Profile2D::new(vec![
        Point2::new(-0.5, -0.5),
        Point2::new(0.5, -0.5),
        Point2::new(0.5, 0.5),
        Point2::new(-0.5, 0.5),
    ]);
    ExtrudedSolidLike {
        profile,
        depth,
        dir_sign,
        m,
    }
}

#[test]
fn parallel_through_opening_is_eligible() {
    // +Z, full host depth: a clean through-cut → footprint recovered.
    let op = opening((1.0, 1.0, 0.0), host_axis(), HZ_MAX, 1.0);
    let fp = opening_solid_footprint(&op, &hm_inv(), &host_axis(), HZ_MIN, HZ_MAX, 0.04);
    assert!(
        fp.is_some(),
        "a parallel full-depth opening must be eligible"
    );
    let fp = fp.unwrap();
    assert_eq!(fp.len(), 4);
    // The footprint must come back in HOST-LOCAL coordinates: the unit square
    // around the host-local centre (1, 1). Without `hm_inv` it would still be
    // in world space, carrying the host's 30° rotation and (3, -2) offset.
    let expected = [(0.5, 0.5), (1.5, 0.5), (1.5, 1.5), (0.5, 1.5)];
    for (i, (ex, ey)) in expected.iter().enumerate() {
        assert!(
            (fp[i].x - ex).abs() < 1e-9 && (fp[i].y - ey).abs() < 1e-9,
            "footprint vertex {i}: {:?} != ({ex}, {ey})",
            fp[i]
        );
    }
}

#[test]
fn opening_outside_the_host_span_in_host_local_defers() {
    // The through-cut span gate is evaluated in the HOST-LOCAL frame against
    // [HZ_MIN, HZ_MAX]. This opening is full-depth and parallel, but sits at
    // host-local z in [-5, -1] — entirely below the host — so it must defer.
    //
    // The host is translated +5 in Z, so in WORLD space this same solid spans
    // exactly [0, 4]: dropping `hm_inv` (`let to_host = op.m;`) makes the span
    // gate pass and this opening wrongly eligible. That is the point of the
    // fixture — an `is_none()` case that the missing inverse can actually flip.
    let op = opening((1.0, 1.0, -5.0), host_axis(), HZ_MAX, 1.0);
    assert!(
        opening_solid_footprint(&op, &hm_inv(), &host_axis(), HZ_MIN, HZ_MAX, 0.04).is_none(),
        "an opening outside the host's own extrusion span must defer"
    );
}

#[test]
fn perpendicular_opening_defers() {
    // Swept along +X (through the host thickness): perpendicular to the host
    // axis → ineligible (the exact kernel handles it).
    let op = opening((1.0, 1.0, 2.0), Vector3::new(1.0, 0.0, 0.0), 1.0, 1.0);
    assert!(
        opening_solid_footprint(&op, &hm_inv(), &host_axis(), HZ_MIN, HZ_MAX, 0.04).is_none(),
        "a perpendicular opening must defer"
    );
}

#[test]
fn partial_depth_opening_defers() {
    // Parallel but only 1 m of the 4 m host depth (a recess/pocket) → defer.
    let op = opening((1.0, 1.0, 0.0), host_axis(), 1.0, 1.0);
    assert!(
        opening_solid_footprint(&op, &hm_inv(), &host_axis(), HZ_MIN, HZ_MAX, 0.04).is_none(),
        "a partial-depth opening must defer"
    );
}

#[test]
fn near_parallel_oblique_opening_defers() {
    // A ~1° tilt from the host axis: the OLD 0.9995 dot threshold (≈1.8°) marked
    // this eligible and re-extruded the base contour STRAIGHT through the host —
    // but the real cutter sweeps ~70 mm sideways across the 4 m depth
    // (far corner ≠ base corner in host-XY), so the flat cut is wrong. Both the
    // tightened parallelism gate and the zero-lateral-sweep gate now defer it to
    // the exact kernel.
    let theta = 1.0_f64.to_radians();
    let axis = Vector3::new(theta.sin(), 0.0, theta.cos());
    // Anchor so the tilted sweep still spans the full host depth [0, 4] (it would
    // have passed the OLD through-cut + interior gates).
    let op = opening((1.0, 1.0, 0.5 * theta.sin()), axis, 4.0, 1.0);
    assert!(
        opening_solid_footprint(&op, &hm_inv(), &host_axis(), HZ_MIN, HZ_MAX, 0.04).is_none(),
        "a near-parallel oblique opening must defer to the exact kernel"
    );
}

#[test]
fn slightly_oblique_short_opening_defers_on_parallelism_alone() {
    // Isolates the parallelism gate (`host_axis.dot(op_axis).abs() < 1 -
    // 1e-6`) from the zero-lateral-sweep gate, which normally dominates: a
    // through-cut opening's depth is forced close to the host span, so its
    // lateral drift (depth * sin(theta)) almost always breaches `lat_tol`
    // before the parallelism threshold does. Here `z_tol` is deliberately
    // large (span check made vacuous) so a very SHORT, 3°-tilted opening can
    // satisfy the lateral-drift gate (drift = 0.005 * sin(3°) ≈ 2.6e-4 <
    // lat_tol ≈ 4.0e-4) while still being far outside the parallelism
    // threshold (cos(3°) ≈ 0.99863 < 1 - 1e-6). Only the parallelism gate can
    // reject this input.
    let theta = 3.0_f64.to_radians();
    let axis = Vector3::new(theta.sin(), 0.0, theta.cos());
    let op = opening((1.0, 1.0, 0.0), axis, 0.005, 1.0);
    assert!(
        opening_solid_footprint(&op, &hm_inv(), &host_axis(), HZ_MIN, HZ_MAX, 10.0).is_none(),
        "a 3-degree tilt must be rejected by the parallelism gate even when \
         the lateral-drift and through-cut-span gates are too loose to catch it"
    );
}

#[test]
fn degenerate_zero_area_footprint_defers() {
    // A collinear (zero-area) footprint must be rejected — `area_abs` can
    // never be negative (it is a `.abs()`), so the guard's only reachable
    // branch is the exact `== 0.0` case; weakening `<= 0.0` to `< 0.0` turns
    // it into dead code that never fires.
    let z = Vector3::new(0.0, 0.0, 1.0);
    // World placement, like `opening()`: host frame composed on the outside.
    let m = host_m() * Matrix4::new_translation(&Vector3::new(1.0, 1.0, 0.0));
    let profile = Profile2D::new(vec![
        Point2::new(0.0, 0.0),
        Point2::new(1.0, 0.0),
        Point2::new(2.0, 0.0),
    ]);
    let op = ExtrudedSolidLike {
        profile,
        depth: HZ_MAX,
        dir_sign: 1.0,
        m: m * Matrix4::new_translation(&Vector3::new(0.0, 0.0, 0.0))
            * Rotation3::rotation_between(&z, &host_axis())
                .unwrap_or_else(Rotation3::identity)
                .to_homogeneous(),
    };
    assert!(
        opening_solid_footprint(&op, &hm_inv(), &host_axis(), HZ_MIN, HZ_MAX, 0.04).is_none(),
        "a zero-area (collinear) footprint must defer to the exact kernel"
    );
}

#[test]
fn reconcile_solid_rejects_volume_ratio_outside_tolerance() {
    // Host: unit square extruded to depth 1 -> volume 1, bounds [0,1]^3.
    let host_profile = Profile2D::new(vec![
        Point2::new(0.0, 0.0),
        Point2::new(1.0, 0.0),
        Point2::new(1.0, 1.0),
        Point2::new(0.0, 1.0),
    ]);
    let host = extrude_profile(&host_profile, 1.0, None).expect("host extrude");

    // Solid: same [0,1]^2 bounding box, but with a 0.5 x 0.1 notch cut into
    // the top edge (not touching the corners), so the AABB is UNCHANGED while
    // the volume drops to 0.95 (5% below the host) -> the ratio (0.95) lands
    // outside the real 0.97..1.03 tolerance but inside a loosened one, so
    // only the ratio check (not the bounds check) can reject it.
    let notched_profile = Profile2D::new(vec![
        Point2::new(0.0, 0.0),
        Point2::new(1.0, 0.0),
        Point2::new(1.0, 1.0),
        Point2::new(0.7, 1.0),
        Point2::new(0.7, 0.9),
        Point2::new(0.2, 0.9),
        Point2::new(0.2, 1.0),
        Point2::new(0.0, 1.0),
    ]);
    let solid = extrude_profile(&notched_profile, 1.0, None).expect("solid extrude");

    assert!(
        !reconcile_solid(&host, &solid),
        "a 5% volume-ratio discrepancy (0.95) must be rejected by the \
         0.97..1.03 tolerance even though the AABB matches exactly"
    );
}

#[test]
fn annular_opening_defers() {
    // An opening whose own profile carries a hole can't reduce to one
    // subtracted footprint → defer.
    let mut op = opening((1.0, 1.0, 0.0), host_axis(), HZ_MAX, 1.0);
    op.profile.add_hole(vec![
        Point2::new(-0.2, -0.2),
        Point2::new(-0.2, 0.2),
        Point2::new(0.2, 0.2),
        Point2::new(0.2, -0.2),
    ]);
    assert!(
        opening_solid_footprint(&op, &hm_inv(), &host_axis(), HZ_MIN, HZ_MAX, 0.04).is_none(),
        "an annular opening must defer"
    );
}

#[test]
fn footprint_interior_gates_boundary_breach() {
    let profile = Profile2D::new(vec![
        Point2::new(0.0, 0.0),
        Point2::new(10.0, 0.0),
        Point2::new(10.0, 10.0),
        Point2::new(0.0, 10.0),
    ]);
    let interior = vec![
        Point2::new(2.0, 2.0),
        Point2::new(3.0, 2.0),
        Point2::new(3.0, 3.0),
        Point2::new(2.0, 3.0),
    ];
    let breaching = vec![
        Point2::new(-1.0, 2.0),
        Point2::new(3.0, 2.0),
        Point2::new(3.0, 3.0),
        Point2::new(-1.0, 3.0),
    ];
    assert!(footprint_interior(&interior, &profile));
    assert!(!footprint_interior(&breaching, &profile));
}

pub(super) fn mixed_overlap_fixture() -> (Mesh, VoidContext) {
    let rect = |x0, y0, x1, y1| vec![
        Point2::new(x0, y0), Point2::new(x1, y0),
        Point2::new(x1, y1), Point2::new(x0, y1),
    ];
    let profile = Profile2D::new(rect(0.0, 0.0, 10.0, 10.0));
    let residual_opening = super::super::CutterKind::Rectangular(
        Point3::new(1.0, 1.0, -1.0), Point3::new(3.0, 3.0, 0.5),
        Some(Vector3::z()),
    );
    let residual = VoidContext {
        openings: vec![residual_opening.clone()],
        merged_openings: vec![residual_opening.clone()],
        param: None,
        bool2d: None,
    };
    let cut = Bool2dCut {
        host_profile: profile.clone(), depth: 1.0, dir_sign: 1.0,
        wt: Matrix4::identity(),
        footprints: vec![rect(2.0, 2.0, 4.0, 4.0), rect(2.0, 2.0, 4.0, 4.0), rect(6.0, 6.0, 8.0, 8.0)],
        residual: Some(Box::new(residual)),
    };
    let host = extrude_profile_watertight(&profile, 1.0, None).unwrap();
    let through_opening = |x0, y0, x1, y1| super::super::CutterKind::Rectangular(
        Point3::new(x0, y0, -1.0), Point3::new(x1, y1, 2.0), Some(Vector3::z()),
    );
    let openings = vec![
        through_opening(2.0, 2.0, 4.0, 4.0),
        through_opening(2.0, 2.0, 4.0, 4.0),
        through_opening(6.0, 6.0, 8.0, 8.0),
        residual_opening,
    ];
    let context = VoidContext {
        merged_openings: GeometryRouter::merge_rectangular_openings(&openings),
        openings,
        param: None,
        bool2d: Some(cut),
    };
    (host, context)
}

/// #4617: duplicate footprints cancel in the staged precursor, so this case
/// cannot pass by merely returning the precursor or by checking its closure.
#[test]
fn mixed_duplicate_footprints_apply_mandatory_union_correction_4617() {
    let (host, context) = mixed_overlap_fixture();
    let router = GeometryRouter::new();
    // Exercise the existing production entry point, including the mandatory
    // correction call. Reverting production still compiles this test and exposes
    // the former parity result (94), rather than failing at a new private API.
    let result = router.apply_void_context(host, &context, 4617);
    // Two distinct four-unit footprints remove 8, and the half-depth residual
    // removes 2 minus its 0.5 overlap with the corrected through-opening.
    assert!((mesh_signed_volume(&result).abs() - 90.5).abs() < 1e-5);
    assert!(crate::mesh_check::closed_or_hairline(&result));
}

/// #7955 C5b: the staged 2D route classifies its residual openings through the
/// owned classifier in QUIET mode. A capture that is later rejected must not
/// have leaked classification statistics or a host diagnostic into the parent,
/// which classifies the full opening set exactly once.
#[test]
fn residual_classification_publishes_nothing_into_the_parent() {
    let source = "#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCDIRECTION((0.,0.,1.));
#5=IFCCARTESIANPOINT((0.,0.));
#6=IFCAXIS2PLACEMENT2D(#5,$);
#4=IFCRECTANGLEPROFILEDEF(.AREA.,$,#6,10.,1.);
#7=IFCEXTRUDEDAREASOLID(#4,#2,#3,3.);
#8=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#7));
#9=IFCPRODUCTDEFINITIONSHAPE($,$,(#8));
#10=IFCWALL('host',$,$,$,$,$,#9,$);
#11=IFCRECTANGLEPROFILEDEF(.AREA.,$,#6,1.,0.4);
#12=IFCCARTESIANPOINT((0.,0.,-1.));
#13=IFCAXIS2PLACEMENT3D(#12,$,$);
#14=IFCEXTRUDEDAREASOLID(#11,#13,#3,5.);
#15=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#14));
#16=IFCPRODUCTDEFINITIONSHAPE($,$,(#15));
#20=IFCOPENINGELEMENT('through',$,$,$,$,$,#16,$);
#30=IFCCARTESIANPOINT((3.,-0.2,-1.));
#31=IFCAXIS2PLACEMENT3D(#30,$,$);
#32=IFCBLOCK(#31,1.,0.4,5.);
#33=IFCSHAPEREPRESENTATION($,'Body','CSG',(#32));
#34=IFCPRODUCTDEFINITIONSHAPE($,$,(#33));
#21=IFCOPENINGELEMENT('block',$,$,$,$,$,#34,$);";
    let router = GeometryRouter::new();
    let mut decoder = ifc_lite_core::EntityDecoder::new(source);
    let host = decoder.decode_by_id(10).unwrap();
    let context = crate::program::openings::context(&host, &[20, 21], &router, &mut decoder).unwrap();
    assert_eq!(context.openings.len(), 2, "the parent classifies the full set");
    let cut = context.bool2d.expect("eligible through-cut");
    assert_eq!(cut.footprints.len(), 1, "only the extruded through-cut is planar");
    let residual = cut.residual.expect("the block opening is residual");
    assert_eq!(residual.openings.len(), 1, "the residual is still classified");
    let counts = router.take_classification_stats();
    assert_eq!(
        counts.rectangular + counts.diagonal + counts.non_rectangular,
        2,
        "only the parent's recording pass counts"
    );
    let diagnostics = router.take_host_opening_diagnostics();
    let openings = &diagnostics[&10].openings;
    assert_eq!(openings.iter().map(|o| o.opening_id).collect::<Vec<_>>(), [20, 21]);
}

/// #14048: the no-hole reconciliation solid was built in absolute f32 world
/// while step (3) folds the host's origin (#1297). A 0.2 m slab 5,000 km out
/// then quantized to zero volume, so the wasm local-frame host always fell
/// off the 2D path. Built in the host's own frame it reconciles and cuts.
#[test]
fn georeferenced_local_frame_host_takes_the_2d_path_14048() {
    let rect = |x0, y0, x1, y1| vec![
        Point2::new(x0, y0), Point2::new(x1, y0),
        Point2::new(x1, y1), Point2::new(x0, y1),
    ];
    let profile = Profile2D::new(rect(-0.1, 0.0, 0.1, 2.0));
    let origin = [5_000_000.0, 0.0, 0.0];
    let mut host = extrude_profile_watertight(&profile, 3.0, None).unwrap();
    host.origin = origin;
    let cut = Bool2dCut {
        host_profile: profile, depth: 3.0, dir_sign: 1.0,
        wt: Matrix4::new_translation(&Vector3::new(origin[0], origin[1], origin[2])),
        footprints: vec![rect(-0.05, 0.5, 0.05, 1.0)],
        residual: None,
    };
    let execution = Execution::new(crate::TessellationQuality::Medium);
    let (out, corrections) = execution.try_bool2d_cut(&host, &cut).expect("2D path must reconcile");
    assert!(corrections.is_empty());
    assert_eq!(out.origin, origin);
    assert!((mesh_signed_volume(&out).abs() - 3.0 * (0.4 - 0.05)).abs() < 1e-4);
}
