// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression tests for coplanar host/cutter faces in the analytic prism cut
//! (#14671, #14573):
//! - stepped-reveal window openings whose interior step caps lie flush with a
//!   rotated wall's front and back faces (`issue_098_wall_V5C.ifc`,
//!   `issue_098_wall_W.ifc`),
//! - a sloped-roof wall cut by a flush acute-angle triangular opening whose
//!   hypotenuse lies on the roof clip plane (the geometry of `dental_clinic.ifc`
//!   #1757 and #1673).

use std::sync::Mutex;

use ifc_lite_geometry::local_frame_set_enabled_override;
#[cfg(any(feature = "observability", feature = "csg-capture"))]
use ifc_lite_geometry::take_prism_stats;
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_processing::{process, ProcessingRequest};
use ifc_lite_testkit::mesh::signed_volume;
use ifc_lite_testkit::step::step_file;

static FRAME: Mutex<()> = Mutex::new(());

fn in_both_frames(mut work: impl FnMut(bool)) {
    let _guard = FRAME.lock().unwrap_or_else(|p| p.into_inner());
    for local in [false, true] {
        local_frame_set_enabled_override(Some(local));
        work(local);
    }
    local_frame_set_enabled_override(None);
}

fn surface(positions: &[f32], indices: &[u32]) -> f64 {
    let p = |i: u32| -> [f64; 3] {
        std::array::from_fn(|k| f64::from(positions[i as usize * 3 + k]))
    };
    indices
        .chunks_exact(3)
        .map(|t| {
            let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
            let u: [f64; 3] = std::array::from_fn(|k| b[k] - a[k]);
            let v: [f64; 3] = std::array::from_fn(|k| c[k] - a[k]);
            let n = [
                u[1] * v[2] - u[2] * v[1],
                u[2] * v[0] - u[0] * v[2],
                u[0] * v[1] - u[1] * v[0],
            ];
            0.5 * n.iter().map(|x| x * x).sum::<f64>().sqrt()
        })
        .sum()
}

fn open_edges(positions: &[f32], indices: &[u32], key: VertexKey) -> usize {
    EdgeLedger::build_raw(positions, indices, key, Degenerate::SkipTriangle)
        .unbalanced()
        .count()
}

fn assert_closed_with_exact_measure(
    label: &str,
    ifc: &[u8],
    express_id: u32,
    expected_vol: f64,
    expected_area: f64,
) {
    in_both_frames(|local| {
        #[cfg(any(feature = "observability", feature = "csg-capture"))]
        let _ = take_prism_stats();
        let result = process(ifc, &ProcessingRequest::full_pass(), &mut ());
        #[cfg(any(feature = "observability", feature = "csg-capture"))]
        {
            let (prism_hosts, _, _) = take_prism_stats();
            assert!(
                prism_hosts >= 1,
                "{label} (local={local}): expected prism_cut to handle the opening"
            );
        }
        let mesh = result
            .meshes
            .iter()
            .find(|m| m.express_id == express_id)
            .unwrap_or_else(|| panic!("{label} (local={local}): missing #{express_id}"));
        let vol = signed_volume(&mesh.positions, &mesh.indices);
        let area = surface(&mesh.positions, &mesh.indices);
        let open_grid = open_edges(&mesh.positions, &mesh.indices, VertexKey::GridMul(1.0e4));
        let open_exact = open_edges(&mesh.positions, &mesh.indices, VertexKey::BitsZeroFolded);
        assert_eq!(
            open_grid, 0,
            "{label} (local={local}): {open_grid} open edges on 0.1 mm grid (area={area:.4}, vol={vol:.4})"
        );
        assert_eq!(
            open_exact, 0,
            "{label} (local={local}): {open_exact} open edges at exact f32 (area={area:.4}, vol={vol:.4})"
        );
        assert!(
            (vol - expected_vol).abs() < 0.01,
            "{label} (local={local}): volume {vol:.4} != expected {expected_vol:.4}"
        );
        assert!(
            (area - expected_area).abs() < 0.02,
            "{label} (local={local}): surface area {area:.4} != expected {expected_area:.4}"
        );
    });
}

#[test]
fn stepped_reveal_walls_close_without_doubled_faces_14671() {
    const V5C: &[u8] = include_bytes!("../../geometry/tests/fixtures/issue_098_wall_V5C.ifc");
    const WALL_W: &[u8] = include_bytes!("../../geometry/tests/fixtures/issue_098_wall_W.ifc");
    assert_closed_with_exact_measure("issue_098_wall_V5C", V5C, 1512699, 31.4208, 164.8719);
    assert_closed_with_exact_measure("issue_098_wall_W", WALL_W, 928204, 32.4191, 169.1071);
}

#[test]
fn sloped_roof_wall_with_flush_acute_triangular_opening_closes_14671() {
    // Wall 15.2095 x 0.267 x 2.544328 m clipped by a roof plane, cut by a
    // flush 0.267 m triangular opening whose hypotenuse lies on the clip plane
    // (3.69 deg corner, sin = 0.0643 < 0.1). Exact area: 62.326578 m2,
    // exact volume: 7.054946 m3.
    let lines: Vec<String> = [
        "#1=IFCCARTESIANPOINT((0.,0.,0.));",
        "#2=IFCDIRECTION((0.,0.,1.));",
        "#3=IFCDIRECTION((1.,0.,0.));",
        "#4=IFCDIRECTION((-1.,0.,0.));",
        "#5=IFCDIRECTION((0.,1.,0.));",
        "#6=IFCDIRECTION((0.,-1.,0.));",
        "#7=IFCAXIS2PLACEMENT3D(#1,#2,#3);",
        "#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-9,#7,$);",
        "#9=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#10=IFCUNITASSIGNMENT((#9));",
        "#11=IFCPROJECT('0SlopedAcute000000001',$,'Project',$,$,$,$,(#8),#10);",
        // Wall placement shifted and rotated 180 deg in plan, matching building coords.
        "#20=IFCCARTESIANPOINT((0.113,27.626596,3.4865));",
        "#21=IFCAXIS2PLACEMENT3D(#20,#2,#4);",
        "#22=IFCLOCALPLACEMENT($,#21);",
        // Wall body: rectangle 15.2095 x 0.267 extruded 2.544328165803833 m,
        // clipped by sloped roof half-space.
        "#30=IFCCARTESIANPOINT((7.60475,0.));",
        "#31=IFCDIRECTION((-1.,0.));",
        "#32=IFCAXIS2PLACEMENT2D(#30,#31);",
        "#33=IFCRECTANGLEPROFILEDEF(.AREA.,$,#32,15.2095,0.267);",
        "#34=IFCEXTRUDEDAREASOLID(#33,#7,#2,2.544328165803833);",
        "#35=IFCCARTESIANPOINT((13.733,0.,2.544328165803833));",
        "#36=IFCDIRECTION((-0.06432603687433941,0.,0.9979289358366362));",
        "#37=IFCAXIS2PLACEMENT3D(#35,#36,#5);",
        "#38=IFCPLANE(#37);",
        "#39=IFCHALFSPACESOLID(#38,.F.);",
        "#40=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#34,#39);",
        "#41=IFCSHAPEREPRESENTATION(#8,'Body','Clipping',(#40));",
        "#42=IFCPRODUCTDEFINITIONSHAPE($,$,(#41));",
        "#50=IFCWALLSTANDARDCASE('0SlopedAcute000000002',$,'Wall',$,$,#22,#42,$,$);",
        // Opening: flush 0.267 m triangular extrusion whose long edge lies on #38.
        "#60=IFCCARTESIANPOINT((9.11083333333292,0.1335,1.94844272193691));",
        "#61=IFCAXIS2PLACEMENT3D(#60,$,$);",
        "#62=IFCLOCALPLACEMENT(#22,#61);",
        "#63=IFCDIRECTION((-0.9979289358366362,0.,-0.06432603687433941));",
        "#64=IFCAXIS2PLACEMENT3D(#1,#6,#63);",
        "#65=IFCCARTESIANPOINT((-4.650924811961099,-0.2973256634393047));",
        "#66=IFCCARTESIANPOINT((9.244353200369602,-0.2973256634393824));",
        "#67=IFCCARTESIANPOINT((-4.5934283884085,0.5946513268786827));",
        "#68=IFCPOLYLINE((#65,#66,#67,#65));",
        "#69=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#68);",
        "#70=IFCEXTRUDEDAREASOLID(#69,#64,#2,0.267);",
        "#71=IFCSHAPEREPRESENTATION(#8,'Body','SweptSolid',(#70));",
        "#72=IFCPRODUCTDEFINITIONSHAPE($,$,(#71));",
        "#80=IFCOPENINGELEMENT('0SlopedAcute000000003',$,'Opening',$,'Opening',#62,#72,$,.OPENING.);",
        "#81=IFCRELVOIDSELEMENT('0SlopedAcute000000004',$,$,$,#50,#80);",
    ]
    .map(String::from)
    .to_vec();
    let ifc = step_file("IFC4", &lines);
    assert_closed_with_exact_measure(
        "sloped_roof_flush_acute_opening",
        ifc.as_bytes(),
        50,
        7.054946,
        62.326578,
    );
}

#[test]
fn shallow_acute_edge_preserves_thin_non_flush_ligament() {
    // Host box [-1, 3] x [-1, 0.00015] x [0, 0.25] has a real 0.15 mm ligament
    // above y = 0. Through-triangle opening (0, 0), (0, -0.1), (2, 0) has a
    // ~2.86 deg corner (sin ~ 0.05 < 0.1) along y = 0. The shallow sweep uses
    // flush_band_at (~0.061 mm), so it detects the 0.15 mm ligament and does
    // not break through it.
    // Exact host volume = 4.0 * 1.00015 * 0.25 = 1.00015 m3.
    // Exact opening intersection volume = (0.5 * 2.0 * 0.1) * 0.25 = 0.025 m3.
    // Remaining volume = 0.97515 m3.
    // Surface: host 2*(4*1.00015) + 2*(4+1.00015)*0.25 = 10.501275,
    // minus 2*(0.1) = 0.20 on z=0/0.25 caps, plus opening perimeter
    // (0.1 + 2.0 + hypot(2.0, 0.1)) * 0.25 = 4.10249844 * 0.25 = 1.0256246
    // => 11.3269 m2 (if the 0.15 mm ligament were broken, area would drop by ~0.5 m2
    // because the 2 m x 0.25 m top wall face and opening reveal would both vanish).
    let lines: Vec<String> = [
        "#1=IFCCARTESIANPOINT((0.,0.,0.));",
        "#2=IFCDIRECTION((0.,0.,1.));",
        "#3=IFCDIRECTION((1.,0.,0.));",
        "#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);",
        "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-7,#4,$);",
        "#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#7=IFCUNITASSIGNMENT((#6));",
        "#8=IFCPROJECT('0ThinLigament00000001',$,'Project',$,$,$,$,(#5),#7);",
        "#10=IFCLOCALPLACEMENT($,#4);",
        // Extrude along +X (host axis != opening Z axis, so Bool2d skips and
        // prism_cut runs directly). Local Z = +X, local X = +Y, local Y = +Z.
        "#15=IFCDIRECTION((0.,1.,0.));",
        "#16=IFCCARTESIANPOINT((-1.,0.,0.));",
        "#17=IFCAXIS2PLACEMENT3D(#16,#3,#15);",
        "#20=IFCCARTESIANPOINT((-0.499925,0.125));",
        "#21=IFCAXIS2PLACEMENT2D(#20,$);",
        "#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,1.00015,0.25);",
        "#23=IFCEXTRUDEDAREASOLID(#22,#17,#2,4.0);",
        "#24=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#23));",
        "#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));",
        "#30=IFCSLAB('0ThinLigament00000002',$,'Slab',$,$,#10,#25,$,.FLOOR.);",
        "#40=IFCCARTESIANPOINT((0.,0.,-0.1));",
        "#41=IFCAXIS2PLACEMENT3D(#40,#2,#3);",
        "#42=IFCLOCALPLACEMENT(#10,#41);",
        "#43=IFCCARTESIANPOINT((0.,0.));",
        "#44=IFCCARTESIANPOINT((0.,-0.1));",
        "#45=IFCCARTESIANPOINT((2.,0.));",
        "#46=IFCPOLYLINE((#43,#44,#45,#43));",
        "#47=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#46);",
        "#48=IFCEXTRUDEDAREASOLID(#47,#4,#2,0.45);",
        "#49=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#48));",
        "#50=IFCPRODUCTDEFINITIONSHAPE($,$,(#49));",
        "#60=IFCOPENINGELEMENT('0ThinLigament00000003',$,'Opening',$,'Opening',#42,#50,$,.OPENING.);",
        "#61=IFCRELVOIDSELEMENT('0ThinLigament00000004',$,$,$,#30,#60);",
    ]
    .map(String::from)
    .to_vec();
    let ifc = step_file("IFC4", &lines);
    assert_closed_with_exact_measure(
        "shallow_acute_0.15mm_ligament",
        ifc.as_bytes(),
        30,
        0.97515,
        11.3269,
    );
}

#[test]
fn non_convex_step_cap_does_not_shrink_across_notch() {
    // Stepped 2-slab Brep opening: low slab [0.5, 3.5]^2 at z = 0..1; high slab
    // [0, 4]^2 with a concave notch x = 1..3, y = 1..4 open to the top at
    // z = 1..1.2. Every corner of the low slab lies inside the high slab, yet
    // the low slab's top edge crosses the notch. Host box [1.8, 2.2] x [2, 5]
    // x [-0.1, 1.5] intersects the low slab in [1.8, 2.2] x [2, 3.5] x [0, 1]
    // (0.6 m3 removed from 0.4 * 3.0 * 1.6 = 1.92 m3 => 1.32 m3 remaining).
    // Moving the z = 1 step down to 0.75 would leave 0.15 m3 uncut (1.47 m3).
    let lines: Vec<String> = [
        "#1=IFCCARTESIANPOINT((0.,0.,0.));",
        "#2=IFCDIRECTION((0.,0.,1.));",
        "#3=IFCDIRECTION((1.,0.,0.));",
        "#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);",
        "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-7,#4,$);",
        "#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#7=IFCUNITASSIGNMENT((#6));",
        "#8=IFCPROJECT('0NotchStep00000000001',$,'Project',$,$,$,$,(#5),#7);",
        "#10=IFCLOCALPLACEMENT($,#4);",
        // Host box [1.8, 2.2] x [2, 5] x [-0.1, 1.5], extruded along +X so
        // Bool2d skips and prism_cut merges the two stepped openings into a
        // 2-slab prism (local Z = +X, local X = +Y, local Y = +Z).
        "#15=IFCDIRECTION((0.,1.,0.));",
        "#16=IFCCARTESIANPOINT((1.8,0.,0.));",
        "#17=IFCAXIS2PLACEMENT3D(#16,#3,#15);",
        "#20=IFCCARTESIANPOINT((3.5,0.7));",
        "#21=IFCAXIS2PLACEMENT2D(#20,$);",
        "#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,3.0,1.6);",
        "#25=IFCEXTRUDEDAREASOLID(#22,#17,#2,0.4);",
        "#26=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#25));",
        "#27=IFCPRODUCTDEFINITIONSHAPE($,$,(#26));",
        "#30=IFCSLAB('0NotchStep00000000002',$,'Slab',$,$,#10,#27,$,.FLOOR.);",
        // Opening: two glued extrusions (low [0.5,3.5]^2 z=0..1, high U-shape z=1..1.2)
        "#40=IFCCARTESIANPOINT((2.0,2.0));",
        "#41=IFCAXIS2PLACEMENT2D(#40,$);",
        "#42=IFCRECTANGLEPROFILEDEF(.AREA.,$,#41,3.0,3.0);",
        "#43=IFCEXTRUDEDAREASOLID(#42,#4,#2,1.0);",
        // Chamfer the distant (0, 0) outer corner slightly so +Z is the unique
        // prism depth axis (otherwise an axis-aligned U-shape also reads as a
        // 3-slab prism along +X and won't merge with the +Z low slab).
        "#50=IFCCARTESIANPOINT((0.1,0.));",
        "#51=IFCCARTESIANPOINT((4.,0.));",
        "#52=IFCCARTESIANPOINT((4.,4.));",
        "#53=IFCCARTESIANPOINT((3.,4.));",
        "#54=IFCCARTESIANPOINT((3.,1.));",
        "#55=IFCCARTESIANPOINT((1.,1.));",
        "#56=IFCCARTESIANPOINT((1.,4.));",
        "#57=IFCCARTESIANPOINT((0.,4.));",
        "#570=IFCCARTESIANPOINT((0.,0.1));",
        "#58=IFCPOLYLINE((#50,#51,#52,#53,#54,#55,#56,#57,#570,#50));",
        "#59=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#58);",
        "#60=IFCCARTESIANPOINT((0.,0.,1.0));",
        "#61=IFCAXIS2PLACEMENT3D(#60,#2,#3);",
        "#62=IFCEXTRUDEDAREASOLID(#59,#61,#2,0.2);",
        "#63=IFCBOOLEANRESULT(.UNION.,#43,#62);",
        "#64=IFCSHAPEREPRESENTATION(#5,'Body','CSG',(#63));",
        "#65=IFCPRODUCTDEFINITIONSHAPE($,$,(#64));",
        "#70=IFCOPENINGELEMENT('0NotchStep00000000003',$,'Opening',$,'Opening',#10,#65,$,.OPENING.);",
        "#71=IFCRELVOIDSELEMENT('0NotchStep00000000004',$,$,$,#30,#70);",
    ]
    .map(String::from)
    .to_vec();
    let ifc = step_file("IFC4", &lines);
    // Remaining volume = 1.92 - 0.60 = 1.32 m3.
    // Remaining surface:
    //   Host box 0.4 x 3.0 x 1.6 has faces 2*(0.4*3.0) + 2*(0.4*1.6) + 2*(3.0*1.6) = 2.4 + 1.28 + 9.6 = 13.28 m2
    //   Subtracting [1.8, 2.2] x [2, 3.5] x [0, 1] removes:
    //     two x-faces (each 1.5 * 1.0 = 1.5 -> -3.0) and y=2 face (0.4 * 1.0 = -0.4)
    //   and adds:
    //     y=3.5 reveal (0.4 * 1.0 = +0.4) and z=0, z=1 reveals (2 * 0.4 * 1.5 = +1.2)
    //   Total area = 13.28 - 3.4 + 1.6 = 11.48 m2.
    assert_closed_with_exact_measure("non_convex_step_notch", ifc.as_bytes(), 30, 1.32, 11.48);
}

#[test]
fn non_convex_step_notch_cuts_full_lower_slab() {
    // Lower step [-2, 2] x [2, 3], z = -0.4..0.0; upper U-shape [-3, 3] x [0, 4]
    // minus (-1.5, 1.5) x [1, 4], z = 0.0..0.4. Host [-0.5, 0.5] x [1.6, 3.5]
    // x [-1, 1] (3.8 m3). Intersection with the opening is [-0.5, 0.5] x [2, 3]
    // x [-0.4, 0.0] = 0.4 m3 removed => 3.4 m3 remaining.
    // Surface: host 2*(1.0*1.9 + 1.0*2.0 + 1.9*2.0) = 15.40 m2, minus two x-faces
    // (2 * 1.0 * 0.4 = 0.80), plus 4 inner tunnel faces (2 * 1.0 * 0.4 + 2 * 1.0 * 1.0 = 2.80)
    // => 17.40 m2.
    let lines: Vec<String> = [
        "#1=IFCCARTESIANPOINT((0.,0.,0.));",
        "#2=IFCDIRECTION((0.,0.,1.));",
        "#3=IFCDIRECTION((1.,0.,0.));",
        "#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);",
        "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-7,#4,$);",
        "#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#7=IFCUNITASSIGNMENT((#6));",
        "#8=IFCPROJECT('0NotchFull00000000001',$,'Project',$,$,$,$,(#5),#7);",
        "#10=IFCLOCALPLACEMENT($,#4);",
        // Host box [-0.5, 0.5] x [1.6, 3.5] x [-1, 1], extruded along +X so
        // Bool2d skips and prism_cut merges the two stepped openings into a
        // 2-slab prism (local Z = +X, local X = +Y, local Y = +Z).
        "#15=IFCDIRECTION((0.,1.,0.));",
        "#16=IFCCARTESIANPOINT((-0.5,0.,0.));",
        "#17=IFCAXIS2PLACEMENT3D(#16,#3,#15);",
        "#20=IFCCARTESIANPOINT((2.55,0.0));",
        "#21=IFCAXIS2PLACEMENT2D(#20,$);",
        "#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,1.9,2.0);",
        "#25=IFCEXTRUDEDAREASOLID(#22,#17,#2,1.0);",
        "#26=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#25));",
        "#27=IFCPRODUCTDEFINITIONSHAPE($,$,(#26));",
        "#30=IFCSLAB('0NotchFull00000000002',$,'Slab',$,$,#10,#27,$,.FLOOR.);",
        "#40=IFCCARTESIANPOINT((0.,2.5));",
        "#41=IFCAXIS2PLACEMENT2D(#40,$);",
        "#42=IFCRECTANGLEPROFILEDEF(.AREA.,$,#41,4.0,1.0);",
        "#43=IFCCARTESIANPOINT((0.,0.,-0.4));",
        "#44=IFCAXIS2PLACEMENT3D(#43,#2,#3);",
        "#45=IFCEXTRUDEDAREASOLID(#42,#44,#2,0.4);",
        // Chamfer the distant (-3, 0) outer corner slightly so +Z is the unique
        // prism depth axis and try_merge_prisms merges low+high into one 2-slab prism.
        "#50=IFCCARTESIANPOINT((-2.9,0.));",
        "#51=IFCCARTESIANPOINT((3.,0.));",
        "#52=IFCCARTESIANPOINT((3.,4.));",
        "#53=IFCCARTESIANPOINT((1.5,4.));",
        "#54=IFCCARTESIANPOINT((1.5,1.));",
        "#55=IFCCARTESIANPOINT((-1.5,1.));",
        "#56=IFCCARTESIANPOINT((-1.5,4.));",
        "#57=IFCCARTESIANPOINT((-3.,4.));",
        "#570=IFCCARTESIANPOINT((-3.,0.1));",
        "#58=IFCPOLYLINE((#50,#51,#52,#53,#54,#55,#56,#57,#570,#50));",
        "#59=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#58);",
        "#60=IFCEXTRUDEDAREASOLID(#59,#4,#2,0.4);",
        "#61=IFCBOOLEANRESULT(.UNION.,#45,#60);",
        "#62=IFCSHAPEREPRESENTATION(#5,'Body','CSG',(#61));",
        "#63=IFCPRODUCTDEFINITIONSHAPE($,$,(#62));",
        "#70=IFCOPENINGELEMENT('0NotchFull00000000003',$,'Opening',$,'Opening',#10,#63,$,.OPENING.);",
        "#71=IFCRELVOIDSELEMENT('0NotchFull00000000004',$,$,$,#30,#70);",
    ]
    .map(String::from)
    .to_vec();
    let ifc = step_file("IFC4", &lines);
    assert_closed_with_exact_measure("non_convex_step_notch_full", ifc.as_bytes(), 30, 3.4, 17.40);
}

#[test]
fn shallow_acute_edge_preserves_015mm_bottom_strip() {
    // Host [0, 4] x [0, 3] x [0, 0.3] extruded along +X so prism_cut runs
    // directly. Triangular opening z = -0.1..0.4 with XY (1, 0.00015),
    // (3, 0.00015), (1, 0.10015): 0.15 mm strip along y = 0..0.00015 must stay.
    // Host vol = 3.6 m3, triangle area = 0.1 m2, removed vol = 0.03 m3 => 3.57 m3.
    // Surface: host 2*(12 + 1.2 + 0.9) = 28.20, minus 2*0.10 = 0.20, plus
    // opening perimeter (2.0 + 0.1 + hypot(2.0, 0.1)) * 0.3 = 4.10249844 * 0.3 = 1.23075
    // => 29.23075 m2.
    let lines: Vec<String> = [
        "#1=IFCCARTESIANPOINT((0.,0.,0.));",
        "#2=IFCDIRECTION((0.,0.,1.));",
        "#3=IFCDIRECTION((1.,0.,0.));",
        "#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);",
        "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-7,#4,$);",
        "#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#7=IFCUNITASSIGNMENT((#6));",
        "#8=IFCPROJECT('0ThinStrip00000000001',$,'Project',$,$,$,$,(#5),#7);",
        "#10=IFCLOCALPLACEMENT($,#4);",
        "#15=IFCDIRECTION((0.,1.,0.));",
        "#16=IFCAXIS2PLACEMENT3D(#1,#3,#15);",
        "#20=IFCCARTESIANPOINT((1.5,0.15));",
        "#21=IFCAXIS2PLACEMENT2D(#20,$);",
        "#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,3.0,0.3);",
        "#23=IFCEXTRUDEDAREASOLID(#22,#16,#2,4.0);",
        "#24=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#23));",
        "#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));",
        "#30=IFCSLAB('0ThinStrip00000000002',$,'Slab',$,$,#10,#25,$,.FLOOR.);",
        "#40=IFCCARTESIANPOINT((0.,0.,-0.1));",
        "#41=IFCAXIS2PLACEMENT3D(#40,#2,#3);",
        "#42=IFCLOCALPLACEMENT(#10,#41);",
        "#43=IFCCARTESIANPOINT((1.,0.00015));",
        "#44=IFCCARTESIANPOINT((3.,0.00015));",
        "#45=IFCCARTESIANPOINT((1.,0.10015));",
        "#46=IFCPOLYLINE((#43,#44,#45,#43));",
        "#47=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#46);",
        "#48=IFCEXTRUDEDAREASOLID(#47,#4,#2,0.5);",
        "#49=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#48));",
        "#50=IFCPRODUCTDEFINITIONSHAPE($,$,(#49));",
        "#60=IFCOPENINGELEMENT('0ThinStrip00000000003',$,'Opening',$,'Opening',#42,#50,$,.OPENING.);",
        "#61=IFCRELVOIDSELEMENT('0ThinStrip00000000004',$,$,$,#30,#60);",
    ]
    .map(String::from)
    .to_vec();
    let ifc = step_file("IFC4", &lines);
    assert_closed_with_exact_measure(
        "shallow_acute_0.15mm_bottom_strip",
        ifc.as_bytes(),
        30,
        3.57,
        29.23075,
    );
}

#[test]
fn own_origin_extended_prism_with_overlapping_residual_stays_closed() {
    // Wall rotated by ~10 deg and placed away from origin so own-origin storage
    // (`local_frame = true`) carries a non-zero per-element origin. Contains
    // one flush acute-angle triangular opening (triggers extended prism edge
    // extension, `used_ext = true`) plus two staggered overlapping through-cuts
    // (vetoed in `prism_cut` and subtracted as residuals through the guarded
    // partial path).
    let lines: Vec<String> = [
        "#1=IFCCARTESIANPOINT((0.,0.,0.));",
        "#2=IFCDIRECTION((0.,0.,1.));",
        "#3=IFCDIRECTION((1.,0.,0.));",
        "#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);",
        "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-7,#4,$);",
        "#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#7=IFCUNITASSIGNMENT((#6));",
        "#8=IFCPROJECT('0OwnOriginRes00000001',$,'Project',$,$,$,$,(#5),#7);",
        "#9=IFCCARTESIANPOINT((35.,-55.,20.));",
        "#10=IFCDIRECTION((0.984807753012208,0.17364817766693033,0.));",
        "#11=IFCAXIS2PLACEMENT3D(#9,#2,#10);",
        "#12=IFCLOCALPLACEMENT($,#11);",
        // Wall 10 m x 0.30 m x 3.0 m (vol = 9.0 m3), extruded along local +X
        // (orthogonal to the -Y openings) so Bool2d skips and prism_cut runs.
        "#15=IFCDIRECTION((0.,-1.,0.));",
        "#150=IFCDIRECTION((0.,1.,0.));",
        "#16=IFCAXIS2PLACEMENT3D(#1,#3,#150);",
        "#20=IFCCARTESIANPOINT((0.15,1.5));",
        "#21=IFCAXIS2PLACEMENT2D(#20,$);",
        "#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,0.3,3.0);",
        "#23=IFCEXTRUDEDAREASOLID(#22,#16,#2,10.0);",
        "#24=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#23));",
        "#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));",
        "#30=IFCWALLSTANDARDCASE('0OwnOriginRes00000002',$,'Wall',$,$,#12,#25,$);",
        // Opening 1: flush acute triangle (6,0)-(8,0)-(6,0.1) through y=[-0.1,0.4].
        // Edge along z=0 is flush with wall bottom and has acute sin ~= 0.05 < 0.1.
        "#39=IFCCARTESIANPOINT((0.,0.4,0.));",
        "#40=IFCAXIS2PLACEMENT3D(#39,#15,#3);",
        "#41=IFCCARTESIANPOINT((6.0,0.0));",
        "#42=IFCCARTESIANPOINT((8.0,0.0));",
        "#43=IFCCARTESIANPOINT((6.0,0.1));",
        "#44=IFCPOLYLINE((#41,#42,#43,#41));",
        "#45=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#44);",
        "#46=IFCEXTRUDEDAREASOLID(#45,#40,#2,0.5);",
        "#47=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#46));",
        "#48=IFCPRODUCTDEFINITIONSHAPE($,$,(#47));",
        "#49=IFCOPENINGELEMENT('0OwnOriginRes00000003',$,'AcuteFlush',$,'Opening',#12,#48,$,.OPENING.);",
        "#490=IFCRELVOIDSELEMENT('0OwnOriginRes00000004',$,$,$,#30,#49);",
        // Openings 2 & 3: staggered overlapping through-cuts:
        // OpA x=[1.0,2.2], z=[0.4,1.8]; OpB x=[1.8,3.0], z=[0.9,2.2].
        "#50=IFCCARTESIANPOINT((1.6,1.1));",
        "#51=IFCAXIS2PLACEMENT2D(#50,$);",
        "#52=IFCRECTANGLEPROFILEDEF(.AREA.,$,#51,1.2,1.4);",
        "#55=IFCEXTRUDEDAREASOLID(#52,#40,#2,0.5);",
        "#56=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#55));",
        "#57=IFCPRODUCTDEFINITIONSHAPE($,$,(#56));",
        "#58=IFCOPENINGELEMENT('0OwnOriginRes00000005',$,'OpA',$,'Opening',#12,#57,$,.OPENING.);",
        "#59=IFCRELVOIDSELEMENT('0OwnOriginRes00000006',$,$,$,#30,#58);",
        "#60=IFCCARTESIANPOINT((2.4,1.55));",
        "#61=IFCAXIS2PLACEMENT2D(#60,$);",
        "#62=IFCRECTANGLEPROFILEDEF(.AREA.,$,#61,1.2,1.3);",
        "#63=IFCEXTRUDEDAREASOLID(#62,#40,#2,0.5);",
        "#64=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#63));",
        "#65=IFCPRODUCTDEFINITIONSHAPE($,$,(#64));",
        "#66=IFCOPENINGELEMENT('0OwnOriginRes00000007',$,'OpB',$,'Opening',#12,#65,$,.OPENING.);",
        "#67=IFCRELVOIDSELEMENT('0OwnOriginRes00000008',$,$,$,#30,#66);",
    ]
    .map(String::from)
    .to_vec();
    let ifc = step_file("IFC4", &lines);
    assert_closed_with_exact_measure(
        "own_origin_extended_prism_with_residual",
        ifc.as_bytes(),
        30,
        8.106,
        64.15075,
    );
}

#[test]
fn issue_098_wall_10185_own_origin_does_not_regress_open_edges() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/models/ara3d/ISSUE_098_R8_F1_MAB_AR_M3_XX_XXX_MO_7000.IFC");
    if !path.exists() {
        assert!(
            std::env::var_os("IFC_LITE_REQUIRE_FIXTURES").is_none(),
            "missing required fixture: {}",
            path.display()
        );
        return;
    }
    let content = std::fs::read_to_string(&path).expect("read ISSUE_098");
    let mut void_index: rustc_hash::FxHashMap<u32, Vec<u32>> = Default::default();
    void_index.insert(10185, vec![10338, 1849846, 1850016, 1850202, 1850388]);
    let rtc = (1507991.4022561687, 5039635.928772694, 0.07);
    in_both_frames(|local| {
        let mut decoder = ifc_lite_core::EntityDecoder::new(&content);
        let mut router = ifc_lite_geometry::GeometryRouter::with_units(&content, &mut decoder);
        router.set_rtc_offset(rtc);
        let ent = decoder.decode_by_id(10185).expect("decode #10185");
        let cut = router
            .process_element_with_voids(&ent, &mut decoder, &void_index)
            .expect("cut #10185");
        let open_01 = open_edges(&cut.positions, &cut.indices, VertexKey::GridDiv(1.0e-4));
        let open_1mm = open_edges(&cut.positions, &cut.indices, VertexKey::GridMul(1.0e3));
        let vol = signed_volume(&cut.positions, &cut.indices);
        let area = surface(&cut.positions, &cut.indices);
        assert!(
            (vol - 28.150).abs() < 0.01,
            "ISSUE_098 #10185 local={local} volume {vol:.4} != 28.150"
        );
        assert!(
            (area - 135.053).abs() < 0.05,
            "ISSUE_098 #10185 local={local} area {area:.4} != 135.053"
        );
        if local {
            assert!(
                open_01 <= 9 && open_1mm <= 9,
                "ISSUE_098 #10185 own-origin regressed open edges: 0.1mm={open_01}, 1mm={open_1mm} (base=9)"
            );
        } else {
            assert_eq!(
                (open_01, open_1mm),
                (0, 0),
                "ISSUE_098 #10185 world mode must remain closed"
            );
        }
    });
}
