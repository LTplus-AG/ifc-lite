// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression tests for #12767: `StartParam 0., EndParam 1.` on an
//! `IfcSurfaceCurveSweptAreaSolid` / `IfcFixedReferenceSweptAreaSolid` whose
//! directrix is an `IfcPolyline` of several segments sweeps the whole
//! directrix. BlenderBIM (IfcOpenShell 0.7, ISSUE_171) and the NIST CIS/2
//! translator (AISC sculpture) both write that range for a whole closed or
//! bent outline; IfcOpenShell ignores both slots on these solids. Read in the
//! polyline's own parametrisation it was the first segment only.
//!
//! Every other range keeps the polyline parametrisation (one unit per
//! segment, #606 / #5566), and so does `IfcSweptDiskSolid` outside the Allplan
//! rule of #7983.

use ifc_lite_core::{DecodedEntity, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use ifc_lite_testkit::{fixture_text, mesh::bbox, step::step_file};

/// Section half-width (m) and the end-cap slack of a square-to-tangent cap.
const HALF: f32 = 0.1;
const TOL_M: f32 = 2e-3;

fn with_element<T>(
    content: &str,
    id: u32,
    process: impl FnOnce(&GeometryRouter, &DecodedEntity, &mut EntityDecoder) -> T,
) -> T {
    let entity_index = ifc_lite_core::build_entity_index(content);
    let mut decoder = EntityDecoder::with_index(content, entity_index);
    let router = GeometryRouter::with_units(content, &mut decoder);
    let element = decoder.decode_by_id(id).expect("decode element");
    process(&router, &element, &mut decoder)
}

fn mesh_element(content: &str, id: u32) -> Mesh {
    with_element(content, id, |router, element, decoder| {
        router.process_element(element, decoder).expect("process element")
    })
}

/// XY bounds of element `id`'s body items `items`, placed as the element.
fn item_bounds(content: &str, id: u32, items: &[u32]) -> ([f32; 3], [f32; 3]) {
    let parts = with_element(content, id, |router, element, decoder| {
        router.process_element_with_submeshes(element, decoder).expect("process element")
    });
    for item in items {
        let meshed = parts.sub_meshes.iter().any(|part| part.geometry_id == *item && !part.mesh.positions.is_empty());
        assert!(meshed, "#{id}: item #{item} meshed nothing");
    }
    let positions: Vec<f32> = parts
        .sub_meshes
        .iter()
        .filter(|part| items.contains(&part.geometry_id))
        .flat_map(|part| part.mesh.positions.iter().copied())
        .collect();
    bbox(&positions)
}

/// `solid` (entity #21) swept along the three-segment polyline #20,
/// (0,0,0) -> (10,0,0) -> (10,10,0) -> (0,10,0) m, in a proxy #24.
fn swept_proxy(solid: &str) -> Mesh {
    let content = step_file(
        "IFC4",
        &[
            "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
            "#2=IFCUNITASSIGNMENT((#1));",
            "#10=IFCCARTESIANPOINT((0.,0.,0.));",
            "#11=IFCAXIS2PLACEMENT3D(#10,$,$);",
            "#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);",
            "#13=IFCPROJECT('0Test00000000000012767',$,'Test',$,$,$,$,(#12),#2);",
            "#14=IFCLOCALPLACEMENT($,#11);",
            "#15=IFCCARTESIANPOINT((10.,0.,0.));",
            "#16=IFCCARTESIANPOINT((10.,10.,0.));",
            "#17=IFCCARTESIANPOINT((0.,10.,0.));",
            "#18=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.2,0.2);",
            "#19=IFCPLANE(#11);",
            "#20=IFCPOLYLINE((#10,#15,#16,#17));",
            solid,
            "#22=IFCSHAPEREPRESENTATION(#12,'Body','AdvancedSweptSolid',(#21));",
            "#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));",
            "#24=IFCBUILDINGELEMENTPROXY('0Test0000000000000Sweep',$,'Sweep',$,$,#14,#23,$,$);",
            "#25=IFCDIRECTION((0.,0.,1.));",
        ],
    );
    let mesh = mesh_element(&content, 24);
    assert!(!mesh.indices.is_empty(), "{solid} swept nothing");
    mesh
}

fn assert_close(label: &str, got: f32, want: f32) {
    assert!((got - want).abs() < TOL_M, "{label}: got {got:.4} m, want {want:.4} m (#12767)");
}

#[test]
fn unit_range_on_a_multi_segment_polyline_sweeps_the_whole_directrix() {
    for solid in [
        "#21=IFCSURFACECURVESWEPTAREASOLID(#18,$,#20,0.,1.,#19);",
        "#21=IFCFIXEDREFERENCESWEPTAREASOLID(#18,$,#20,0.,1.,#25);",
    ] {
        let (min, max) = bbox(&swept_proxy(solid).positions);
        // The first segment alone stops at y = +0.1. The whole outline ends
        // with the third segment's square cap at (0, 10).
        assert_close("max y", max[1], 10.0 + HALF);
        assert_close("min y", min[1], -HALF);
        assert_close("min x", min[0], 0.0);
        // The second segment is sampled only at its two corners. Mitred, it
        // keeps the full section width; square to each corner's bisector it
        // reached x = 10.07 (#13107).
        assert_close("max x", max[0], 10.0 + HALF);
    }
}

#[test]
fn unit_range_matches_omitted_bounds() {
    let unit = swept_proxy("#21=IFCSURFACECURVESWEPTAREASOLID(#18,$,#20,0.,1.,#19);");
    let omitted = swept_proxy("#21=IFCSURFACECURVESWEPTAREASOLID(#18,$,#20,$,$,#19);");
    assert_eq!(unit.positions, omitted.positions);
    assert_eq!(unit.indices, omitted.indices);
}

#[test]
fn other_ranges_keep_the_polyline_parametrisation() {
    // [0.5, 1.5]: from the middle of the first segment to the middle of the
    // second, (5,0,0) -> (10,0,0) -> (10,5,0).
    let (min, max) =
        bbox(&swept_proxy("#21=IFCSURFACECURVESWEPTAREASOLID(#18,$,#20,0.5,1.5,#19);").positions);
    assert_close("min x", min[0], 5.0);
    assert_close("max y", max[1], 5.0);
    // [0, 2]: the first two segments, not the third.
    let (min, max) =
        bbox(&swept_proxy("#21=IFCSURFACECURVESWEPTAREASOLID(#18,$,#20,0.,2.,#19);").positions);
    assert_close("min x", min[0], 0.0);
    assert_close("max y", max[1], 10.0);
    assert!(max[1] < 10.0 + HALF / 2.0, "swept into the third segment: max y {}", max[1]);
}

#[test]
fn swept_disk_unit_range_stays_the_first_segment() {
    // IfcSweptDiskSolid writers (Revit, Tekla) use the curve's own parameter;
    // only an Allplan file reads 0..1 as the whole polyline (#7983).
    let (min, max) = bbox(&swept_proxy("#21=IFCSWEPTDISKSOLID(#20,0.1,$,0.,1.);").positions);
    assert_close("max x", max[0], 10.0);
    assert_close("min y", min[1], -HALF);
    assert!(max[1] < 2.0 * HALF, "swept past the first segment: max y {}", max[1]);
}

/// ISSUE_171 (BlenderBIM): every surface-curve sweep is `0., 1.` on a closed
/// or three-segment polyline. Expected XY bounds are IfcOpenShell 0.9's
/// world-coordinate output for the same elements, to its two decimals. Read
/// as the first segment, each element missed them by 2 m or more on some
/// axis; with unmitred corners it still sat up to 0.26 m inside (#13107).
///
/// IfcOpenShell fails to build the parapet's drip item #2922, so its parapet
/// bounds are those of items #2918 and #2920 alone, and so are these. The
/// drip, under the parapet's outer face, reaches 0.02 m past them.
#[test]
fn issue_171_sweeps_match_ifcopenshell_extent() {
    let Some(content) = fixture_text("ara3d/ISSUE_171_IfcSurfaceCurveSweptAreaSolid.ifc") else {
        eprintln!("skipping: run `pnpm fixtures` for ISSUE_171");
        return;
    };
    const ROUNDING_TOL_M: f32 = 0.006;
    // (element, items to keep, label, XY min, XY max), metres.
    let cases: [(u32, &[u32], &str, [f32; 2], [f32; 2]); 3] = [
        (2837, &[2918, 2920], "IfcWall parapet", [-6.11, -7.15], [-1.51, -0.68]),
        (2671, &[2829], "IfcFooting ground beam", [-6.07, -7.08], [2.76, 1.76]),
        (2591, &[2659, 2661, 2663], "IfcRoof eaves", [-4.46, -5.20], [3.12, 2.12]),
    ];
    for (id, items, label, want_min, want_max) in cases {
        let (min, max) = item_bounds(&content, id, items);
        for axis in 0..2 {
            let (lo, hi) = (min[axis], max[axis]);
            assert!(
                (lo - want_min[axis]).abs() < ROUNDING_TOL_M && (hi - want_max[axis]).abs() < ROUNDING_TOL_M,
                "#{id} {label} axis {axis}: got {lo:.3}..{hi:.3}, IfcOpenShell {:.2}..{:.2} (#12767, #13107)",
                want_min[axis],
                want_max[axis],
            );
        }
    }
    let (min, max) = bbox(&mesh_element(&content, 2837).positions);
    let (drip_min, drip_max) = item_bounds(&content, 2837, &[2922]);
    for axis in 0..2 {
        assert_eq!((min[axis], max[axis]), (drip_min[axis], drip_max[axis]), "drip #2922 is not the outermost item");
        let (lo, hi) = (cases[0].3[axis] - min[axis], max[axis] - cases[0].4[axis]);
        assert!((0.01..0.03).contains(&lo) && (0.01..0.03).contains(&hi), "drip #2922 axis {axis}: {lo:.3}, {hi:.3} past");
    }
}
