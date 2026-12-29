// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A mapping operator may mirror (`Axis2` against `Axis3 × Axis1`, a negative
//! `Scale`, or an omitted `Axis2` with a reversed axis). The router must then
//! reverse the triangle order, or an outward solid comes back inside out.
//!
//! These tests read the router's own output. The element pipeline later turns
//! closed solids outward, which would hide the defect.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::mesh_check::signed_volume;
use ifc_lite_geometry::rect_fast::take_param_fires;
use ifc_lite_geometry::{bake_source_at_world, take_bool2d_stats, GeometryRouter, Mesh};
use rustc_hash::FxHashMap;

/// Shared records. #20 is a plain operator; #21 to #24 mirror.
const COMMON: &str = "DATA;\n\
    #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
    #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
    #3=IFCDIRECTION((1.,0.,0.));\n\
    #4=IFCDIRECTION((-1.,0.,0.));\n\
    #5=IFCDIRECTION((0.,-1.,0.));\n\
    #6=IFCDIRECTION((0.,0.,1.));\n\
    #7=IFCLOCALPLACEMENT($,#2);\n\
    #20=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#3,$,#1,1.,#6);\n\
    #21=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#3,#5,#1,1.,#6);\n\
    #22=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#4,$,#1,1.,#6);\n\
    #23=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#3,$,#1,-1.,#6);\n\
    #24=IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM(#3,#5,#1,2.,#6,1.,1.);\n";

const PLAIN: u32 = 20;
const MIRROR_Y: u32 = 21;

/// Proxy #100 showing `solid` (record #40) through each operator in turn, the
/// first one innermost. No operator shows the solid itself.
fn product(solid: &str, operators: &[u32]) -> String {
    let mut file = format!("{COMMON}{solid}");
    let (mut item, mut kind) = (40, "SweptSolid");
    for (level, operator) in operators.iter().enumerate() {
        let id = 50 + 3 * level as u32;
        file += &format!(
            "#{id}=IFCSHAPEREPRESENTATION($,'Body','{kind}',(#{item}));\n\
             #{}=IFCREPRESENTATIONMAP(#2,#{id});\n\
             #{}=IFCMAPPEDITEM(#{},#{operator});\n",
            id + 1,
            id + 2,
            id + 1,
        );
        (item, kind) = (id + 2, "MappedRepresentation");
    }
    file + &format!(
        "#90=IFCSHAPEREPRESENTATION($,'Body','{kind}',(#{item}));\n\
         #91=IFCPRODUCTDEFINITIONSHAPE($,$,(#90));\n\
         #100=IFCBUILDINGELEMENTPROXY('0000000000000000000000',$,$,$,$,#7,#91,$,$);\n"
    )
}

/// A 4 x 2 rectangle swept 3 along `direction`.
fn swept(direction: &str) -> String {
    format!(
        "#30=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,2.);\n\
         #31=IFCDIRECTION({direction});\n\
         #40=IFCEXTRUDEDAREASOLID(#30,#2,#31,3.);\n"
    )
}

fn router() -> GeometryRouter {
    GeometryRouter::with_scale_and_local_frame(1.0, false)
}

/// The merged walk and the per-item walk of the same product.
fn both_walks(file: &str) -> [Mesh; 2] {
    let mut decoder = EntityDecoder::new(file);
    let element = decoder.decode_by_id(100).unwrap();
    let merged = router().process_element(&element, &mut decoder).unwrap();
    let parts = router()
        .process_element_with_submeshes(&element, &mut decoder)
        .unwrap()
        .sub_meshes;
    let mut styled = Mesh::new();
    for part in &parts {
        styled.merge(&part.mesh);
    }
    [merged, styled]
}

fn assert_volume(mesh: &Mesh, volume: f64, what: &str) {
    let actual = signed_volume(mesh);
    assert!(
        (actual - volume).abs() < 1e-4,
        "{what}: signed volume {actual}, expected {volume}"
    );
}

/// Positive volume of the expected size, and every vertex normal on the side its
/// triangle faces.
fn assert_outward(mesh: &Mesh, volume: f64, what: &str) {
    assert_volume(mesh, volume, what);
    let read = |buffer: &[f32], i: u32| [0, 1, 2].map(|k| f64::from(buffer[i as usize * 3 + k]));
    for t in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| read(&mesh.positions, i));
        let (u, v) = (
            [0, 1, 2].map(|k| b[k] - a[k]),
            [0, 1, 2].map(|k| c[k] - a[k]),
        );
        let face = [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ];
        for &i in t {
            let n = read(&mesh.normals, i);
            let side = n[0] * face[0] + n[1] * face[1] + n[2] * face[2];
            assert!(
                side > 0.0,
                "{what}: normal {n:?} against its triangle {face:?}"
            );
        }
    }
}

/// Straight and oblique, up and down: 8 m² times the height of the sweep.
const SWEEPS: [(&str, f64); 4] = [
    ("(0.,0.,1.)", 24.0),
    ("(0.,3.,4.)", 19.2),
    ("(0.,0.,-1.)", 24.0),
    ("(0.,3.,-4.)", 19.2),
];

#[test]
fn a_mapped_sweep_stays_outward_when_the_operator_mirrors() {
    for (direction, volume) in SWEEPS {
        // #24 also doubles X.
        for (operator, scale) in [
            (PLAIN, 1.0),
            (MIRROR_Y, 1.0),
            (22, 1.0),
            (23, 1.0),
            (24, 2.0),
        ] {
            for mesh in both_walks(&product(&swept(direction), &[operator])) {
                assert_outward(
                    &mesh,
                    volume * scale,
                    &format!("{direction} through #{operator}"),
                );
            }
        }
    }
}

/// Each level applies its own operator, so two mirrors cancel.
#[test]
fn nested_mirrors_cancel() {
    for (direction, volume) in SWEEPS {
        for operators in [
            [PLAIN, MIRROR_Y],
            [MIRROR_Y, PLAIN],
            [MIRROR_Y, MIRROR_Y],
            [22, MIRROR_Y],
        ] {
            for mesh in both_walks(&product(&swept(direction), &operators)) {
                assert_outward(&mesh, volume, &format!("{direction} through {operators:?}"));
            }
        }
    }
}

/// The instancing path that bakes a lone occurrence from its source mesh.
#[test]
fn an_occurrence_baked_from_its_source_stays_outward() {
    let [source, _] = both_walks(&product(&swept("(0.,3.,-4.)"), &[]));
    for y in [1.0, -1.0] {
        let world = [
            1., 0., 0., 5., 0., y, 0., 6., 0., 0., 1., 7., 0., 0., 0., 1.,
        ];
        let (positions, normals, indices) = bake_source_at_world(&source, &world, [0.0; 3]);
        let mut baked = Mesh::new();
        baked.positions = positions;
        baked.normals = normals;
        baked.indices = indices;
        assert_outward(&baked, 19.2, &format!("baked at Y scale {y}"));
    }
}

/// An opening element: a `size` box swept 2 along +Z from `at`.
fn opening(id: u32, at: [f64; 3], size: [f64; 2]) -> String {
    let [x, y, z] = at;
    let [a, b] = size;
    let at = |k: u32| id + k;
    format!(
        "#{}=IFCCARTESIANPOINT(({x:?},{y:?},{z:?}));\n\
         #{}=IFCAXIS2PLACEMENT3D(#{},$,$);\n\
         #{}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{a:?},{b:?});\n\
         #{}=IFCEXTRUDEDAREASOLID(#{},#{},#6,2.);\n\
         #{}=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#{}));\n\
         #{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));\n\
         #{id}=IFCOPENINGELEMENT('000000000000000000{id:04}',$,$,$,$,#7,#{},$,$);\n",
        at(1),
        at(2),
        at(1),
        at(3),
        at(4),
        at(3),
        at(2),
        at(5),
        at(4),
        at(6),
        at(5),
        at(6),
    )
}

fn cut(host: &str, operators: &[u32], openings: &[(u32, String)]) -> Mesh {
    let mut file = product(host, operators);
    for (_, records) in openings {
        file += records;
    }
    let mut decoder = EntityDecoder::new(&file);
    let element = decoder.decode_by_id(100).unwrap();
    let voids: FxHashMap<u32, Vec<u32>> =
        std::iter::once((100, openings.iter().map(|(id, _)| *id).collect())).collect();
    router()
        .process_element_with_voids(&element, &mut decoder, &voids)
        .unwrap()
}

/// A slab 0.3 thick on one side of the XZ plane, so a mirror in Y moves it:
/// `y` in 0.5..2.5 becomes -2.5..-0.5. `outline` is the profile record.
fn slab(outline: &str, direction: &str) -> String {
    format!(
        "#32=IFCCARTESIANPOINT((0.,1.5));\n\
         #33=IFCAXIS2PLACEMENT2D(#32,$);\n\
         {outline}\
         #31=IFCDIRECTION({direction});\n\
         #40=IFCEXTRUDEDAREASOLID(#30,#2,#31,0.3);\n"
    )
}

/// One test for every cut, because the two engagement counters are per process.
#[test]
fn an_opening_cut_in_a_mirrored_host_stays_outward() {
    let rectangle = "#30=IFCRECTANGLEPROFILEDEF(.AREA.,$,#33,4.,2.);\n";
    // An L of 7 m²: 4 m long below y = 1.5 and 3 m long above it.
    let ell = "#34=IFCCARTESIANPOINT((-2.,0.5));\n#35=IFCCARTESIANPOINT((2.,0.5));\n\
         #36=IFCCARTESIANPOINT((2.,1.5));\n#37=IFCCARTESIANPOINT((1.,1.5));\n\
         #38=IFCCARTESIANPOINT((1.,2.5));\n#39=IFCCARTESIANPOINT((-2.,2.5));\n\
         #41=IFCPOLYLINE((#34,#35,#36,#37,#38,#39,#34));\n\
         #30=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#41);\n";
    let window = |y: f64| vec![(200, opening(200, [-1.0, y, -1.0], [0.8, 0.5]))];
    for direction in ["(0.,0.,1.)", "(0.,0.,-1.)"] {
        let mappings: [(&[u32], f64); 3] = [(&[], 1.2), (&[PLAIN], 1.2), (&[MIRROR_Y], -1.2)];
        for (operators, y) in mappings {
            let what = format!("{direction} through {operators:?}");
            take_param_fires();
            take_bool2d_stats();
            let mesh = cut(&slab(rectangle, direction), operators, &window(y));
            assert_outward(&mesh, 8.0 * 0.3 - 0.4 * 0.3, &format!("rectangle, {what}"));
            assert!(
                take_param_fires() > 0,
                "{what}: the parametric box cut must run"
            );

            let mesh = cut(&slab(ell, direction), operators, &window(y));
            assert_outward(&mesh, 7.0 * 0.3 - 0.4 * 0.3, &format!("L profile, {what}"));
            assert!(take_bool2d_stats().0 > 0, "{what}: the planar cut must run");
        }
    }
    // Two overlapping through-cuts and a recess 0.1 deep: the planar cut hands its
    // result and an overlap correction to the solid cutters.
    let mixed = vec![
        (200, opening(200, [-1.0, -1.2, -1.0], [0.8, 0.5])),
        (210, opening(210, [-0.6, -1.2, -1.0], [0.8, 0.5])),
        (220, opening(220, [0.4, -1.2, 0.2], [0.4, 0.5])),
    ];
    let mesh = cut(&slab(ell, "(0.,0.,1.)"), &[MIRROR_Y], &mixed);
    assert_volume(
        &mesh,
        7.0 * 0.3 - 0.6 * 0.3 - 0.2 * 0.1,
        "overlapping cuts and a recess",
    );
}
