// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Winding of mirrored and downward geometry in the emitted meshes.
//!
//! The element pipeline turns every closed solid of a product outward, so a
//! wrong winding from the router shows only where that pass does not apply:
//! geometry drawn from a type that has no occurrence, and open surfaces, whose
//! authored side it keeps.

use ifc_lite_processing::{process_geometry, MeshData};

/// Header records, then a map (#44) of the one `item`, whose representation
/// type is `kind`, then `rest`.
fn file(kind: &str, item: &str, rest: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\n\
         FILE_DESCRIPTION((''),'2;1');\n\
         FILE_NAME('t.ifc','2026-12-22T00:00:00',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,(#2),#3);\n\
         #2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);\n\
         #3=IFCUNITASSIGNMENT((#6));\n\
         #4=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #5=IFCAXIS2PLACEMENT3D(#4,$,$);\n\
         #6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #7=IFCDIRECTION((1.,0.,0.));\n\
         #8=IFCDIRECTION((0.,-1.,0.));\n\
         #9=IFCDIRECTION((0.,0.,1.));\n\
         #10=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#7,$,#4,1.,#9);\n\
         #11=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#7,#8,#4,1.,#9);\n\
         #44=IFCREPRESENTATIONMAP(#5,#46);\n\
         #46=IFCSHAPEREPRESENTATION(#2,'Body','{kind}',({item}));\n\
         {rest}ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn corners(mesh: &MeshData) -> impl Iterator<Item = [[f64; 3]; 3]> + '_ {
    let at = |i: u32| [0, 1, 2].map(|k| f64::from(mesh.positions[i as usize * 3 + k]));
    mesh.indices
        .chunks_exact(3)
        .map(move |t| [at(t[0]), at(t[1]), at(t[2])])
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn signed_volume(mesh: &MeshData) -> f64 {
    corners(mesh)
        .map(|[a, b, c]| dot(a, cross(b, c)) / 6.0)
        .sum()
}

fn assert_normals_follow_winding(mesh: &MeshData, what: &str) {
    for (t, [a, b, c]) in mesh.indices.chunks_exact(3).zip(corners(mesh)) {
        let face = cross(
            [0, 1, 2].map(|k| b[k] - a[k]),
            [0, 1, 2].map(|k| c[k] - a[k]),
        );
        for &i in t {
            let n = [0, 1, 2].map(|k| f64::from(mesh.normals[i as usize * 3 + k]));
            assert!(
                dot(n, face) > 0.0,
                "{what}: normal {n:?} against its triangle {face:?}"
            );
        }
    }
}

fn only_mesh(content: &str, id: u32, what: &str) -> MeshData {
    let mut meshes: Vec<MeshData> = process_geometry(content)
        .meshes
        .into_iter()
        .filter(|m| m.express_id == id)
        .collect();
    assert_eq!(meshes.len(), 1, "{what}: one mesh for #{id}");
    meshes.remove(0)
}

/// A type with no occurrence is drawn from its own map.
#[test]
fn a_type_without_occurrences_is_drawn_outward() {
    for (direction, volume) in [
        ("(0.,0.,1.)", 24.0),
        ("(0.,3.,4.)", 19.2),
        ("(0.,0.,-1.)", 24.0),
        ("(0.,3.,-4.)", 19.2),
    ] {
        let solid = format!(
            "#43=IFCBOILERTYPE('2n5ASfQfT84eP9h$zLLJ4A',$,'T',$,$,$,(#44),$,$,.NOTDEFINED.);\n\
             #20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,2.);\n\
             #21=IFCDIRECTION({direction});\n\
             #22=IFCEXTRUDEDAREASOLID(#20,#5,#21,3.);\n\
             #23=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#22));\n\
             #24=IFCREPRESENTATIONMAP(#5,#23);\n"
        );
        for (kind, item, more, what) in [
            ("SweptSolid", "#22", "", "drawn directly"),
            (
                "MappedRepresentation",
                "#25",
                "#25=IFCMAPPEDITEM(#24,#10);\n",
                "through a plain map",
            ),
            (
                "MappedRepresentation",
                "#25",
                "#25=IFCMAPPEDITEM(#24,#11);\n",
                "through a mirroring map",
            ),
        ] {
            let what = format!("{direction} {what}");
            let mesh = only_mesh(&file(kind, item, &format!("{solid}{more}")), 43, &what);
            let actual = signed_volume(&mesh);
            assert!(
                (actual - volume).abs() < 1e-4,
                "{what}: signed volume {actual}, expected {volume}"
            );
            assert_normals_follow_winding(&mesh, &what);
        }
    }
}

/// An open surface keeps its authored side, so under a mirror its triangles and
/// its normals must turn together.
#[test]
fn an_open_surface_keeps_its_normals_on_the_wound_side_under_a_mirror() {
    for (operator, what) in [("#10", "plain map"), ("#11", "mirroring map")] {
        let rest = format!(
            "#48=IFCTRIANGULATEDFACESET(#49,$,.F.,((1,2,3),(1,3,4)),$);\n\
             #49=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(4.,0.,0.),(4.,2.,1.),(0.,2.,1.)));\n\
             #100=IFCBUILDINGELEMENTPROXY('1occurrenceMapped0000',$,'O',$,$,#101,#102,$,$);\n\
             #101=IFCLOCALPLACEMENT($,#5);\n\
             #102=IFCPRODUCTDEFINITIONSHAPE($,$,(#103));\n\
             #103=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#104));\n\
             #104=IFCMAPPEDITEM(#44,{operator});\n"
        );
        let mesh = only_mesh(&file("Tessellation", "#48", &rest), 100, what);
        assert_eq!(mesh.indices.len(), 6, "{what}: two triangles");
        assert_normals_follow_winding(&mesh, what);
        // The authored side faces up, and a mirror in Y leaves up alone.
        for [a, b, c] in corners(&mesh) {
            let face = cross(
                [0, 1, 2].map(|k| b[k] - a[k]),
                [0, 1, 2].map(|k| c[k] - a[k]),
            );
            assert!(face[2] > 0.0, "{what}: triangle faces {face:?}");
        }
    }
}
