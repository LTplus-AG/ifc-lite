// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #821: a half-space cut removes exactly what the file says.
//!
//! TallBuilding.ifc is a Revit IFC2x3 export. Its Level 1 "Outside wall"
//! instances (e.g. #615) are authored as
//!
//! ```text
//! #601 = IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE., #597, #600)
//! #597 = IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE., #576, #596)
//! #576 = IFCEXTRUDEDAREASOLID(...)   ; 8200 × 200 × 3850 wall body
//! #596 = IFCPOLYGONALBOUNDEDHALFSPACE(plane, .T., position, polygon)
//! #600 = IFCHALFSPACESOLID(plane, .T.)
//! ```
//!
//! The cutters ride the top and bottom of the wall body and remove nothing.
//! The walls once vanished because bounded cutters were built on the wrong
//! side of their plane. The first fix ignored any cut that emptied a host
//! near its own faces; the real one builds the cutters on the
//! `AgreementFlag` side. The first test pins those walls at full extent. The
//! others pin the exact result on both sides of such a plane, so a cut that
//! does cover the host leaves nothing.
//!
//! Fixture: `tests/models/issues/821_TallBuilding.ifc`.

use ifc_lite_core::{EntityDecoder, IfcSchema, IfcType};
use ifc_lite_geometry::{
    BoolFailure, BoolFailureReason, BooleanClippingProcessor, GeometryProcessor, GeometryRouter, Mesh,
    TessellationQuality,
};

const FIXTURE: &str = "issues/821_TallBuilding.ifc";

// Outside walls on Level 1 (#140). All three are the same pattern: an
// 8200×200×3850 (or rotated) extruded body with two clipping ops along its
// own faces.
const BROKEN_OUTSIDE_WALLS: &[u32] = &[615, 1297, 2401];

fn read_fixture() -> Option<String> {
    ifc_lite_testkit::fixture_text(FIXTURE)
}

#[test]
fn level_1_outside_walls_are_not_emptied_by_top_trim_clips() {
    let Some(content) = read_fixture() else {
        return;
    };

    let entity_index = ifc_lite_core::build_entity_index(&content);
    let mut decoder = EntityDecoder::with_index(&content, entity_index);
    let router = GeometryRouter::new();

    for &wall_id in BROKEN_OUTSIDE_WALLS {
        let wall = decoder
            .decode_by_id(wall_id)
            .unwrap_or_else(|e| panic!("decode wall #{} ({})", wall_id, e));
        assert_eq!(
            wall.ifc_type,
            IfcType::IfcWallStandardCase,
            "expected IfcWallStandardCase at #{}",
            wall_id,
        );

        let mesh = router
            .process_element(&wall, &mut decoder)
            .unwrap_or_else(|e| panic!("process wall #{}: {}", wall_id, e));

        assert!(
            !mesh.positions.is_empty() && !mesh.indices.is_empty(),
            "wall #{} produced an empty mesh — issue #821: the polygonal cutters \
             must clip on the correct AgreementFlag side, leaving the wall at \
             full extent",
            wall_id,
        );

        // Sanity: the wall body is an 8200×200×3850 (or rotated) extrusion, and
        // IfcOpenShell keeps it at exactly that extent (the trims clip to
        // nothing). Verifying the Z-span survived at full height proves the
        // cutters clipped correctly rather than removing the wall.
        let mut min = [f32::INFINITY; 3];
        let mut max = [f32::NEG_INFINITY; 3];
        for p in mesh.positions.chunks_exact(3) {
            for axis in 0..3 {
                if p[axis] < min[axis] {
                    min[axis] = p[axis];
                }
                if p[axis] > max[axis] {
                    max[axis] = p[axis];
                }
            }
        }
        let span_z = max[2] - min[2];
        assert!(
            (span_z - 3850.0).abs() < 1.0,
            "wall #{} Z-span {:.1} mm — expected 3850 (full wall height)",
            wall_id,
            span_z,
        );
        let plan_max = (max[0] - min[0]).max(max[1] - min[1]);
        let plan_min = (max[0] - min[0]).min(max[1] - min[1]);
        // Long edge is 7800–8200 depending on the wall (Revit profile
        // lengths vary slightly with their corner trims). Just verify
        // it's clearly a wall-scale span, not a sliver.
        assert!(
            plan_max > 7000.0 && plan_max < 9000.0,
            "wall #{} long edge {:.1} mm — expected ~7800-8200",
            wall_id,
            plan_max,
        );
        assert!(
            (plan_min - 200.0).abs() < 1.0,
            "wall #{} short edge {:.1} mm — expected 200 (wall thickness)",
            wall_id,
            plan_min,
        );
    }
}

/// How the file writes the half-space.
#[derive(Clone, Copy, Debug)]
enum Cutter {
    /// The plane alone.
    Unbounded,
    /// Limited to a 20 m square around the origin.
    Bounded,
    /// That square with its right side at this x, in metres.
    BoundedTo(f64),
    /// `IfcPolygonalBoundedHalfSpace` whose boundary is missing.
    BoundaryMissing,
}

/// `solid - half-space` in a file whose length unit is `1 / unit` metres.
/// `profile` is a closed ring in the XZ plane in metres, extruded 0.2 m along
/// Y; the plane is horizontal at `plane_z` metres. `.T.` removes what lies
/// below it, `.F.` what lies above.
fn clip(profile: &[[f64; 2]], plane_z: f64, agreement: &str, cutter: Cutter, unit: f64) -> (Mesh, Vec<BoolFailure>) {
    let ring: String = (0..=profile.len())
        .map(|i| profile[i % profile.len()])
        .map(|[x, z]| format!("({:?},{:?})", x * unit, z * unit))
        .collect::<Vec<_>>()
        .join(",");
    let (t, z, r) = (0.2 * unit, plane_z * unit, 10.0 * unit);
    let right = if let Cutter::BoundedTo(x) = cutter { x * unit } else { r };
    let cutter = match cutter {
        Cutter::Unbounded => format!("IFCHALFSPACESOLID(#11,.{agreement}.)"),
        Cutter::Bounded | Cutter::BoundedTo(_) => format!("IFCPOLYGONALBOUNDEDHALFSPACE(#11,.{agreement}.,#13,#14)"),
        Cutter::BoundaryMissing => format!("IFCPOLYGONALBOUNDEDHALFSPACE(#11,.{agreement}.,#13,$)"),
    };
    let content = ifc_lite_testkit::step_file(
        "IFC4",
        &[
            format!("#1=IFCINDEXEDPOLYCURVE(#2,$,.F.);\n#2=IFCCARTESIANPOINTLIST2D(({ring}));"),
            "#3=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#1);".into(),
            // Profile x along X, profile y along Z, extrusion along Y.
            "#4=IFCCARTESIANPOINT((0.,0.,0.));\n#5=IFCDIRECTION((0.,-1.,0.));".into(),
            "#6=IFCDIRECTION((1.,0.,0.));\n#7=IFCAXIS2PLACEMENT3D(#4,#5,#6);".into(),
            "#8=IFCDIRECTION((0.,0.,1.));".into(),
            format!("#9=IFCEXTRUDEDAREASOLID(#3,#7,#8,{t:?});"),
            format!("#10=IFCCARTESIANPOINT((0.,0.,{z:?}));"),
            "#11=IFCPLANE(#12);\n#12=IFCAXIS2PLACEMENT3D(#10,#8,#6);".into(),
            "#13=IFCAXIS2PLACEMENT3D(#4,#8,#6);\n#14=IFCPOLYLINE((#15,#16,#17,#18,#15));".into(),
            format!("#15=IFCCARTESIANPOINT(({:?},{:?}));\n#16=IFCCARTESIANPOINT(({right:?},{:?}));", -r, -r, -r),
            format!("#17=IFCCARTESIANPOINT(({right:?},{r:?}));\n#18=IFCCARTESIANPOINT(({:?},{r:?}));", -r),
            format!("#19={cutter};"),
            "#20=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#9,#19);".into(),
        ],
    );
    let mut decoder = EntityDecoder::with_index(&content, ifc_lite_core::build_entity_index(&content));
    let boolean = BooleanClippingProcessor::new();
    let item = decoder.decode_by_id(20).expect("decode the clipping result");
    let mesh = boolean
        .process(&item, &mut decoder, &IfcSchema::new(), TessellationQuality::Medium)
        .expect("process the clipping result");
    (mesh, boolean.take_failures())
}

/// A wall 4 m long and 3 m high.
const WALL: [[f64; 2]; 4] = [[0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [0.0, 3.0]];
/// Millimetres, metres and feet.
const UNITS: [f64; 3] = [1000.0, 1.0, 1.0 / 0.3048];

fn reasons(failures: &[BoolFailure]) -> Vec<&BoolFailureReason> {
    failures.iter().map(|f| &f.reason).collect()
}

fn volume_m3(mesh: &Mesh, unit: f64) -> f64 {
    ifc_lite_testkit::mesh::signed_volume(&mesh.positions, &mesh.indices) / unit.powi(3)
}

/// The shape of the #821 walls, without the fixture: a trim along the wall's
/// own top whose material lies above it. It removes nothing.
#[test]
fn a_trim_along_the_top_with_its_material_above_keeps_the_wall() {
    for unit in UNITS {
        for cutter in [Cutter::Unbounded, Cutter::Bounded] {
            let (mesh, failures) = clip(&WALL, 3.0, "F", cutter, unit);
            let volume = volume_m3(&mesh, unit);
            assert!((volume - 2.4).abs() < 1e-6, "unit {unit}, {cutter:?}: {volume} m3, exact 2.4");
            assert!(failures.is_empty(), "unit {unit}, {cutter:?}: {failures:?}");
        }
    }
}

/// A plane above the wall with the material below covers it, so nothing is
/// left. The wall used to stay whole up to 5 mm above its top (0.1 % of its
/// diagonal).
#[test]
fn a_half_space_that_covers_the_wall_leaves_nothing() {
    for unit in UNITS {
        for cutter in [Cutter::Unbounded, Cutter::Bounded] {
            for above in [0.0001, 0.004, 0.010, 1.0] {
                let (mesh, failures) = clip(&WALL, 3.0 + above, "T", cutter, unit);
                let what = format!("unit {unit}, {cutter:?}, plane {above} m above the wall");
                assert_eq!(mesh.triangle_count(), 0, "{what}");
                // Only the kernel's cut can take a strip with it, so only that is on record.
                match cutter {
                    Cutter::Bounded => {
                        assert_eq!(reasons(&failures), [&BoolFailureReason::DifferenceEmptiedHost], "{what}");
                    }
                    _ => assert!(failures.is_empty(), "{what}: an exact cut is no failure: {failures:?}"),
                }
            }
        }
    }
}

/// With the plane exactly on the wall's top nothing solid is left either. An
/// unbounded half-space still leaves the top itself behind, as a flat sheet.
#[test]
fn a_half_space_up_to_the_walls_top_leaves_no_volume() {
    for unit in UNITS {
        for cutter in [Cutter::Unbounded, Cutter::Bounded] {
            let (mesh, _) = clip(&WALL, 3.0, "T", cutter, unit);
            let volume = volume_m3(&mesh, unit);
            assert!(volume.abs() < 1e-6, "unit {unit}, {cutter:?}: {volume} m3");
            if matches!(cutter, Cutter::Bounded) {
                assert_eq!(mesh.triangle_count(), 0, "unit {unit}");
            }
        }
    }
}

/// 2^-18 m below the top a layer of 3.8 micrometres is left, 16 steps of an f32
/// at 3 m; along the top nothing is. Whether the bounded cut leaves the layer or
/// the plane stands in for it, an empty result must not count for it.
#[test]
fn a_thin_layer_above_a_bounded_cut_is_not_dropped() {
    let below = 2.0_f64.powi(-18);
    for unit in [1.0, 1000.0] {
        let (along_the_top, _) = clip(&WALL, 3.0, "T", Cutter::Bounded, unit);
        assert_eq!(along_the_top.triangle_count(), 0, "unit {unit}: along the top");

        let (mesh, _) = clip(&WALL, 3.0 - below, "T", Cutter::Bounded, unit);
        let z = |pick: fn(f32, f32) -> f32| mesh.positions.chunks_exact(3).map(|p| p[2]).reduce(pick);
        let (lo, hi) = (z(f32::min).expect("a layer is left"), z(f32::max).expect("a layer is left"));
        assert_eq!(f64::from(hi), 3.0 * unit, "unit {unit}: the wall's own top");
        let height = (f64::from(hi) - f64::from(lo)) / unit;
        assert!((height - below).abs() < 1e-6, "unit {unit}: from {lo} to {hi}, exact height {below} m");
    }
}

/// 2^-19 m, 1.9 micrometres, is within the rounding of a cutter that reaches 10 m, so
/// the bounded cut leaves nothing on the finer grid either. The plane has the layer,
/// and that it stood in for the bounded cut is on record.
#[test]
fn a_layer_within_the_rounding_comes_from_the_plane_on_record() {
    let below = 2.0_f64.powi(-19);
    let (mesh, failures) = clip(&WALL, 3.0 - below, "T", Cutter::Bounded, 1.0);
    let z = |pick: fn(f32, f32) -> f32| mesh.positions.chunks_exact(3).map(|p| p[2]).reduce(pick);
    let (lo, hi) = (
        z(f32::min).expect("a layer is left"),
        z(f32::max).expect("a layer is left"),
    );
    assert_eq!(f64::from(hi), 3.0, "the wall's own top");
    let height = f64::from(hi) - f64::from(lo);
    assert!(
        (height - below).abs() < 0.5e-6,
        "from {lo} to {hi}, exact height {below} m"
    );
    assert_eq!(
        reasons(&failures),
        [&BoolFailureReason::PolygonalBoundedHalfSpaceFallback]
    );
}

/// The kernel takes a side beyond the wall's end and one less than the operands'
/// rounding before it for the same side, so nothing is left of the wall in either
/// case. The second should leave a strip of 0.95 micrometres: both are on record.
#[test]
fn a_wall_that_reaches_past_the_boundary_does_not_go_without_a_record() {
    let step = 2.0_f64.powi(-20);
    for right in [4.0 + step, 4.0 - step] {
        let (mesh, failures) = clip(&WALL, 3.0001, "T", Cutter::BoundedTo(right), 1.0);
        assert_eq!(mesh.triangle_count(), 0, "right side at {right}");
        assert_eq!(reasons(&failures), [&BoolFailureReason::DifferenceEmptiedHost], "right side at {right}");
    }
}

/// Without its boundary nothing says how far the half-space reaches, so the
/// plane that stands in for it must not delete the wall, however far above the
/// wall it lies. The loss is on record. The wall used to vanish from 5 mm on.
#[test]
fn a_half_space_whose_boundary_is_missing_does_not_delete_the_wall() {
    for unit in UNITS {
        for above in [0.0, 0.004, 0.010, 1.0] {
            let (mesh, failures) = clip(&WALL, 3.0 + above, "T", Cutter::BoundaryMissing, unit);
            let volume = volume_m3(&mesh, unit);
            assert!((volume - 2.4).abs() < 1e-6, "unit {unit}, plane {above} m above: {volume} m3, the wall has 2.4");
            assert!(
                failures.iter().any(|f| f.reason == BoolFailureReason::PolygonalBoundedHalfSpaceFallback),
                "unit {unit}, plane {above} m above: {failures:?}",
            );
        }
    }
}

/// The other side of it: the boundary is there but covers only 3 m of the wall,
/// and the cut fails. The plane alone would take the last metre too, so the wall
/// stays whole, on record. The cut fails because the wall's end is rounded in
/// 100 steps: the box that is right has too few triangles beside that.
#[test]
fn a_failed_cut_with_a_partial_boundary_does_not_delete_the_wall() {
    let rounded = (0..=100).map(|i| std::f64::consts::PI * f64::from(i) / 100.0);
    let end = rounded.map(|a| [1.5 - 1.5 * a.sin(), 1.5 + 1.5 * a.cos()]);
    let wall: Vec<[f64; 2]> = [[4.0, 0.0], [4.0, 3.0]].into_iter().chain(end).collect();
    let area: f64 = (0..wall.len())
        .map(|i| (wall[i], wall[(i + 1) % wall.len()]))
        .map(|([ax, az], [bx, bz])| (ax * bz - bx * az) / 2.0)
        .sum();
    for unit in UNITS {
        for above in [0.0, 0.004, 0.010, 1.0] {
            let (mesh, failures) = clip(&wall, 3.0 + above, "T", Cutter::BoundedTo(3.0), unit);
            let (volume, whole) = (volume_m3(&mesh, unit), 0.2 * area);
            assert!((volume - whole).abs() < 1e-5, "unit {unit}, plane {above} m above: {volume} m3 of {whole}");
            assert!(
                failures.iter().any(|f| f.reason == BoolFailureReason::PolygonalBoundedHalfSpaceFallback),
                "unit {unit}, plane {above} m above: {failures:?}",
            );
        }
    }
}

/// Two separate triangles as an open sheet, the boundary around the first only.
/// One triangle is left of it, and that is right: too few triangles say nothing
/// about a host that encloses no volume. The sheet does not vanish.
#[test]
fn a_boundary_around_one_part_of_a_sheet_does_not_delete_the_other() {
    let content = ifc_lite_testkit::step_file(
        "IFC4",
        &[
            "#1=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(5.,0.,0.),(6.,0.,0.),(5.,1.,0.)));".to_string(),
            "#2=IFCTRIANGULATEDFACESET(#1,$,.F.,((1,2,3),(4,5,6)),$);".into(),
            "#3=IFCCARTESIANPOINT((0.,0.,10.));\n#4=IFCAXIS2PLACEMENT3D(#3,$,$);\n#5=IFCPLANE(#4);".into(),
            "#6=IFCCARTESIANPOINT((0.,0.,0.));\n#7=IFCAXIS2PLACEMENT3D(#6,$,$);".into(),
            "#8=IFCPOLYLINE((#9,#10,#11,#12,#9));\n#9=IFCCARTESIANPOINT((-6.,-6.));".into(),
            "#10=IFCCARTESIANPOINT((3.,-6.));\n#11=IFCCARTESIANPOINT((3.,6.));".into(),
            "#12=IFCCARTESIANPOINT((-6.,6.));".into(),
            "#13=IFCPOLYGONALBOUNDEDHALFSPACE(#5,.T.,#7,#8);\n#14=IFCBOOLEANRESULT(.DIFFERENCE.,#2,#13);".into(),
        ],
    );
    let mut decoder = EntityDecoder::with_index(&content, ifc_lite_core::build_entity_index(&content));
    let item = decoder.decode_by_id(14).expect("decode the boolean result");
    let mesh = BooleanClippingProcessor::new()
        .process(&item, &mut decoder, &IfcSchema::new(), TessellationQuality::Medium)
        .expect("process the boolean result");
    let far = mesh.positions.chunks_exact(3).filter(|p| p[0] >= 5.0).count();
    assert!(far >= 3, "the triangle outside the boundary is gone: {} triangles left", mesh.triangle_count());
}
