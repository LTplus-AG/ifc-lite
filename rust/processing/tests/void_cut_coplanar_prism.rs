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
        let result = process(ifc, &ProcessingRequest::full_pass(), &mut ());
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
