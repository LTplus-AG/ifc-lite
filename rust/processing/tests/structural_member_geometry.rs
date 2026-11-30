// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Structural analysis members mesh from their own attributes: a curve
//! member's edge is a square tube framed by its `Axis` (IFC4 and later; IFC2X3
//! has none), 0.1 m wide at any length unit, and a surface member's face is a
//! slab of its `Thickness`, centred on the face.

use ifc_lite_processing::{process_geometry, MeshData};
use ifc_lite_testkit::mesh::{bbox, open_edges, signed_volume, Key};
use ifc_lite_testkit::step_file;
use std::collections::BTreeSet;

const MILLIMETRE: &str = "IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)";
const METRE: &str = "IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)";

/// Project, context and the given length unit; ids 1 to 6.
fn project(unit: &str) -> Vec<String> {
    vec![
        "#1=IFCCARTESIANPOINT((0.,0.,0.));".into(),
        "#2=IFCAXIS2PLACEMENT3D(#1,$,$);".into(),
        "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);".into(),
        format!("#4={unit};"),
        "#5=IFCUNITASSIGNMENT((#4));".into(),
        "#6=IFCPROJECT('0000000000000000000000',$,'Structural',$,$,$,$,(#3),#5);".into(),
    ]
}

struct Curve<'a> {
    schema: &'a str,
    unit: &'a str,
    length: f64,
    /// `IfcDirection` ratios of the member's `Axis`; unused for IFC2X3.
    axis: &'a str,
    /// `IfcAxis2Placement3D` of the member's placement.
    placement: &'a str,
}

const CURVE: Curve = Curve {
    schema: "IFC4",
    unit: METRE,
    length: 4.0,
    axis: "(0.,0.,1.)",
    placement: "IFCAXIS2PLACEMENT3D(#1,$,$)",
};

/// One curve member, #20, along its placement's x axis.
fn curve_member(curve: &Curve) -> String {
    let Curve { schema, unit, length, axis, placement } = curve;
    let mut lines = project(unit);
    lines.extend([
        "#10=IFCCARTESIANPOINT((0.,0.,0.));#11=IFCVERTEXPOINT(#10);".into(),
        format!("#12=IFCCARTESIANPOINT(({length:?},0.,0.));#13=IFCVERTEXPOINT(#12);"),
        "#14=IFCEDGE(#11,#13);".into(),
        "#15=IFCTOPOLOGYREPRESENTATION(#3,'Reference','Edge',(#14));".into(),
        "#16=IFCPRODUCTDEFINITIONSHAPE($,$,(#15));".into(),
        format!("#17={placement};#18=IFCLOCALPLACEMENT($,#17);"),
        format!("#19=IFCDIRECTION({axis});"),
    ]);
    lines.push(if schema.starts_with("IFC2X3") {
        "#20=IFCSTRUCTURALCURVEMEMBER('0000000000000000000001',$,'Beam',$,$,#18,#16,.RIGID_JOINED_MEMBER.);".into()
    } else {
        "#20=IFCSTRUCTURALCURVEMEMBER('0000000000000000000001',$,'Beam',$,$,#18,#16,.RIGID_JOINED_MEMBER.,#19);".into()
    });
    step_file(schema, &lines)
}

/// One surface member, #40: a `size` square face in the xy plane with a
/// centred hole of half its size, and the given `Thickness` (`$` for none).
fn surface_member(schema: &str, unit: &str, size: f64, thickness: &str) -> String {
    let (a, b, c) = (size / 4.0, size * 3.0 / 4.0, size);
    let mut lines = project(unit);
    lines.extend([
        format!("#20=IFCCARTESIANPOINT((0.,0.,0.));#21=IFCCARTESIANPOINT(({c:?},0.,0.));"),
        format!("#22=IFCCARTESIANPOINT(({c:?},{c:?},0.));#23=IFCCARTESIANPOINT((0.,{c:?},0.));"),
        "#24=IFCPOLYLOOP((#20,#21,#22,#23));#25=IFCFACEOUTERBOUND(#24,.T.);".into(),
        format!("#26=IFCCARTESIANPOINT(({a:?},{a:?},0.));#27=IFCCARTESIANPOINT(({a:?},{b:?},0.));"),
        format!("#28=IFCCARTESIANPOINT(({b:?},{b:?},0.));#29=IFCCARTESIANPOINT(({b:?},{a:?},0.));"),
        "#30=IFCPOLYLOOP((#26,#27,#28,#29));#31=IFCFACEBOUND(#30,.T.);".into(),
        "#32=IFCPLANE(#2);#33=IFCFACESURFACE((#25,#31),#32,.T.);".into(),
        "#34=IFCTOPOLOGYREPRESENTATION(#3,'Reference','Face',(#33));".into(),
        "#35=IFCPRODUCTDEFINITIONSHAPE($,$,(#34));#36=IFCLOCALPLACEMENT($,#2);".into(),
        format!("#40=IFCSTRUCTURALSURFACEMEMBER('0000000000000000000002',$,'Slab',$,$,#36,#35,.SHELL.,{thickness});"),
    ]);
    step_file(schema, &lines)
}

fn only_mesh(source: &str, id: u32) -> MeshData {
    let result = process_geometry(source);
    let mut meshes: Vec<_> = result.meshes.into_iter().filter(|mesh| mesh.express_id == id).collect();
    assert_eq!(meshes.len(), 1, "#{id} must emit one mesh");
    meshes.pop().unwrap()
}

/// World-space bounds, min and max per axis.
fn world_bounds(mesh: &MeshData) -> ([f64; 3], [f64; 3]) {
    let (min, max) = bbox(&mesh.positions);
    let world = |v: [f32; 3]| [0, 1, 2].map(|axis| v[axis] as f64 + mesh.origin[axis]);
    (world(min), world(max))
}

fn assert_bounds(mesh: &MeshData, min: [f64; 3], max: [f64; 3]) {
    let (got_min, got_max) = world_bounds(mesh);
    for axis in 0..3 {
        assert!((got_min[axis] - min[axis]).abs() < 1e-5, "min {got_min:?}, expected {min:?}");
        assert!((got_max[axis] - max[axis]).abs() < 1e-5, "max {got_max:?}, expected {max:?}");
    }
}

/// The distinct vertex normals, rounded to 1e-4.
fn normals(mesh: &MeshData) -> BTreeSet<[i64; 3]> {
    mesh.normals.chunks_exact(3).map(|n| [0, 1, 2].map(|axis| (n[axis] as f64 * 1e4).round() as i64)).collect()
}

fn rounded(normal: [f64; 3]) -> [i64; 3] {
    normal.map(|c| (c * 1e4).round() as i64)
}

/// The tube's side normals are exactly ±y and ±z of the member's local frame,
/// plus ±x on the end caps.
fn assert_frame(mesh: &MeshData, x: [f64; 3], y: [f64; 3], z: [f64; 3]) {
    let neg = |v: [f64; 3]| v.map(|c| -c);
    let expected: BTreeSet<_> = [x, neg(x), y, neg(y), z, neg(z)].into_iter().map(rounded).collect();
    assert_eq!(normals(mesh), expected);
}

fn assert_closed_outward(mesh: &MeshData) {
    assert_eq!(open_edges(&mesh.positions, &mesh.indices, Key::Grid(1e-6)), 0, "mesh must be closed");
    assert!(signed_volume(&mesh.positions, &mesh.indices) > 0.0, "mesh must wind outward");
}

#[test]
fn curve_member_tube_follows_axis() {
    let r = std::f64::consts::FRAC_1_SQRT_2;
    let mesh = only_mesh(&curve_member(&Curve { axis: "(0.,1.,1.)", ..CURVE }), 20);
    assert_closed_outward(&mesh);
    // z = Axis, y = z × x.
    assert_frame(&mesh, [1., 0., 0.], [0., r, -r], [0., r, r]);

    let upright = only_mesh(&curve_member(&CURVE), 20);
    assert_frame(&upright, [1., 0., 0.], [0., 1., 0.], [0., 0., 1.]);
    assert_bounds(&upright, [0., -0.05, -0.05], [4., 0.05, 0.05]);
}

#[test]
fn curve_member_axis_is_relative_to_its_placement() {
    // The placement turns local x to world Y and local y to world -X, so the
    // member runs along Y and Axis (0,1,0) points along world -X.
    let placement = "IFCAXIS2PLACEMENT3D(#1,$,#21);#21=IFCDIRECTION((0.,1.,0.))";
    let mesh = only_mesh(&curve_member(&Curve { axis: "(0.,1.,0.)", placement, ..CURVE }), 20);
    assert_closed_outward(&mesh);
    // z = world -X, y = z × x = -X × Y = -Z.
    assert_frame(&mesh, [0., 1., 0.], [0., 0., -1.], [-1., 0., 0.]);
    assert_bounds(&mesh, [-0.05, 0., -0.05], [0.05, 4., 0.05]);
}

#[test]
fn curve_member_tube_size_is_in_metres_at_any_length_unit() {
    let mesh = only_mesh(&curve_member(&Curve { unit: MILLIMETRE, length: 4000.0, ..CURVE }), 20);
    assert_closed_outward(&mesh);
    assert_bounds(&mesh, [0., -0.05, -0.05], [4., 0.05, 0.05]);
}

#[test]
fn edge_of_any_structural_member_takes_the_metric_tube() {
    // AxisVM types every member topology 'Undefined', so a surface member's
    // representation can hold an edge; it has no Axis.
    let source = curve_member(&Curve { unit: MILLIMETRE, length: 4000.0, ..CURVE })
        .replace("'Reference','Edge'", "'Reference','Undefined'")
        .replace(
            "IFCSTRUCTURALCURVEMEMBER('0000000000000000000001',$,'Beam',$,$,#18,#16,.RIGID_JOINED_MEMBER.,#19)",
            "IFCSTRUCTURALSURFACEMEMBER('0000000000000000000001',$,'Edge only',$,$,#18,#16,.SHELL.,$)",
        );
    let mesh = only_mesh(&source, 20);
    assert_closed_outward(&mesh);
    assert_bounds(&mesh, [0., -0.05, -0.05], [4., 0.05, 0.05]);
}

#[test]
fn ifc2x3_curve_member_has_no_axis_and_takes_the_default_frame() {
    let mesh = only_mesh(&curve_member(&Curve { schema: "IFC2X3", unit: MILLIMETRE, length: 4000.0, ..CURVE }), 20);
    assert_closed_outward(&mesh);
    // The placement's Z up (identity here), y = Z × X = Y.
    assert_frame(&mesh, [1., 0., 0.], [0., 1., 0.], [0., 0., 1.]);
    assert_bounds(&mesh, [0., -0.05, -0.05], [4., 0.05, 0.05]);
}

#[test]
fn ifc4x3_curve_member_follows_axis() {
    let mesh = only_mesh(&curve_member(&Curve { schema: "IFC4X3_ADD2", axis: "(0.,-1.,0.)", ..CURVE }), 20);
    assert_closed_outward(&mesh);
    // z = -Y, y = -Y × X = Z.
    assert_frame(&mesh, [1., 0., 0.], [0., 0., 1.], [0., -1., 0.]);
}

#[test]
fn surface_member_with_thickness_is_a_centred_slab() {
    for (schema, unit, size, thickness) in [
        ("IFC4", METRE, 10.0, "0.2"),
        ("IFC4X3_ADD2", METRE, 10.0, "0.2"),
        ("IFC2X3", MILLIMETRE, 10_000.0, "200."),
    ] {
        let mesh = only_mesh(&surface_member(schema, unit, size, thickness), 40);
        assert_closed_outward(&mesh);
        assert_bounds(&mesh, [0., 0., -0.1], [10., 10., 0.1]);
        // 10 x 10 less the 5 x 5 hole, 0.2 thick.
        let volume = signed_volume(&mesh.positions, &mesh.indices);
        assert!((volume - 75.0 * 0.2).abs() < 1e-3, "{schema}: volume {volume}");
    }
}

#[test]
fn surface_member_without_thickness_stays_a_face() {
    let mesh = only_mesh(&surface_member("IFC4", METRE, 10.0, "$"), 40);
    let (min, max) = world_bounds(&mesh);
    assert_eq!((min[2], max[2]), (0.0, 0.0));
}
