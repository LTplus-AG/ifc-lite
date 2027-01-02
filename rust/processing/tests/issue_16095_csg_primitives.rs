// SPDX-License-Identifier: MPL-2.0
//! #16095. Original STEP examples. File units are metres. The curved solids
//! are checked against the inscribed polygon, not the ideal smooth volume.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{BoolFailureReason, GeometryRouter};
use ifc_lite_processing::{process, MeshData, MeshFrame, ProcessingRequest, TessellationQuality as Q};
use ifc_lite_testkit::mesh::signed_volume;
use nalgebra::Vector3;
use std::collections::BTreeSet;

const LEVELS: [(Q, usize); 5] = [
    (Q::Lowest, 8),
    (Q::Low, 16),
    (Q::Medium, 36),
    (Q::High, 36),
    (Q::Highest, 36),
];
const SCHEMAS: [&str; 3] = ["IFC2X3", "IFC4", "IFC4X3_ADD2"];

#[derive(Clone, Copy, Debug, PartialEq)]
enum Solid {
    Cylinder,
    Cone,
    Pyramid,
}

use Solid::{Cone, Cylinder, Pyramid};
const SOLIDS: [Solid; 3] = [Cylinder, Cone, Pyramid];

impl Solid {
    fn item(self) -> &'static str {
        match self {
            Cylinder => "IFCRIGHTCIRCULARCYLINDER(#8,4.,2.)",
            Cone => "IFCRIGHTCIRCULARCONE(#8,4.,2.)",
            Pyramid => "IFCRECTANGULARPYRAMID(#8,2.,3.,4.)",
        }
    }

    fn volume(self, sides: usize) -> f64 {
        let n = sides as f64;
        let disk = 2.0 * n * (std::f64::consts::TAU / n).sin();
        match self {
            Cylinder => disk * 4.0,
            Cone => disk * 4.0 / 3.0,
            Pyramid => 8.0,
        }
    }
}

// Local X,Y,Z become world Y,Z,X in both turned cases. The fractional
// translation is smaller than a single f32 step at five million metres.
#[derive(Clone, Copy, Debug)]
enum Placement {
    Local,
    FarProduct,
    FarSolid,
    Mapped { mirror: bool },
    Inches,
}

fn model(schema: &str, item: &str, root: u32, placement: Placement, extra: &str) -> String {
    let (product, position, axes, coords) = match placement {
        Placement::Local | Placement::Mapped { .. } | Placement::Inches => ("#2", "#1", "$,$", ""),
        Placement::FarProduct => (
            "#5",
            "#6",
            "#3,#4",
            "#5=IFCAXIS2PLACEMENT3D(#9,$,$);
#6=IFCCARTESIANPOINT((0.125,-0.375,0.625));
#9=IFCCARTESIANPOINT((5000000.,4000000.,100.));",
        ),
        Placement::FarSolid => (
            "#2",
            "#7",
            "#3,#4",
            "#7=IFCCARTESIANPOINT((5000000.125,3999999.625,100.625));",
        ),
    };
    let wall_type = if schema == "IFC2X3" { "" } else { ",$" };
    let representation = match root {
        14 => "SweptSolid",
        55 => "MappedRepresentation",
        _ => "CSG",
    };
    let units = if matches!(placement, Placement::Inches) {
        "#60=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#61=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.0254),#46);
#62=IFCCONVERSIONBASEDUNIT(#60,.LENGTHUNIT.,'INCH',#61);
#47=IFCUNITASSIGNMENT((#62));"
    } else {
        "#47=IFCUNITASSIGNMENT((#46));"
    };
    format!(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Primitive geometry'),'2;1');
FILE_NAME('solid.ifc','2027-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('{schema}'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCDIRECTION((0.,1.,0.));
{coords}
#8=IFCAXIS2PLACEMENT3D({position},{axes});
#10={item};
#11=IFCCSGSOLID(#10);
#20=IFCLOCALPLACEMENT($,{product});
#21=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-6,#2,$);
#22=IFCSHAPEREPRESENTATION(#21,'Body','{representation}',(#{root}));
#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));
#24=IFCWALL('0000000000000000000024',#45,'Primitive',$,$,#20,#23,${wall_type});
#40=IFCPERSON($,'Example',$,$,$,$,$,$);
#41=IFCORGANIZATION($,'Example',$,$,$);
#42=IFCPERSONANDORGANIZATION(#40,#41,$);
#43=IFCAPPLICATION(#41,'1','Example','Example');
#45=IFCOWNERHISTORY(#42,#43,$,.ADDED.,$,$,$,1);
#46=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
{units}
#48=IFCPROJECT('0000000000000000000048',#45,'Example',$,$,$,$,(#21),#47);
{extra}
ENDSEC;
END-ISO-10303-21;"
    )
}

fn body(source: &str, level: Q, case: &str) -> (MeshData, MeshFrame) {
    let request = ProcessingRequest::full_pass().quality(level).instancing(false);
    let mut result = process(source.as_bytes(), &request, &mut ());
    assert_eq!(result.stats.total_csg_failures, 0, "{case} lost an operand");
    assert_eq!(result.meshes.len(), 1, "{case} expected one body");
    let mesh = result.meshes.pop().unwrap();
    assert_eq!(mesh.express_id, 24, "{case}");
    (mesh, result.frame)
}

fn check(positions: &[f32], indices: &[u32], volume: f64, tolerance: f64, case: &str) {
    assert!(positions.iter().all(|p| p.is_finite()), "{case} nonfinite vertex");
    assert_eq!(indices.len() % 3, 0, "{case}");
    let edges = EdgeLedger::build_raw(positions, indices, VertexKey::BitsZeroFolded, Degenerate::Reject);
    assert!(
        !edges.is_empty() && edges.strictly_paired(),
        "{case} open or inconsistently wound"
    );
    let actual = signed_volume(positions, indices);
    assert!(
        (actual - volume).abs() < tolerance,
        "{case} signed volume {actual}, expected {volume}"
    );
}

fn local_point(mesh: &MeshData, frame: MeshFrame, placement: Placement, i: u32) -> Vector3<f64> {
    let p = &mesh.positions[3 * i as usize..];
    let [x, y, z] = frame.to_world(std::array::from_fn(|k| mesh.origin[k] + f64::from(p[k])));
    match placement {
        Placement::Local => Vector3::new(x, y, z),
        Placement::FarSolid | Placement::FarProduct => Vector3::new(y - 3_999_999.625, z - 100.625, x - 5_000_000.125),
        Placement::Mapped { mirror } => Vector3::new(if mirror { 8. - x } else { x - 8. }, y - 1., z),
        Placement::Inches => Vector3::new(x, y, z) / 0.0254,
    }
}

fn check_solid(solid: Solid, mesh: &MeshData, frame: MeshFrame, placement: Placement, sides: usize, case: &str) {
    let scale = if matches!(placement, Placement::Inches) {
        0.0254_f64.powi(3)
    } else {
        1.
    };
    check(
        &mesh.positions,
        &mesh.indices,
        solid.volume(sides) * scale,
        2e-5 * scale,
        case,
    );
    let inside = if solid == Pyramid {
        Vector3::new(1., 1.5, 1.)
    } else {
        Vector3::new(0., 0., 1.)
    };
    let point = |i| local_point(mesh, frame, placement, i);
    assert_eq!(mesh.positions.len(), mesh.normals.len(), "{case}");
    for tri in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [tri[0], tri[1], tri[2]].map(point);
        // Pulling a reflected triangle back into source coordinates reverses its winding.
        let cross = (b - a).cross(&(c - a));
        let face = if matches!(placement, Placement::Mapped { mirror: true }) {
            -cross
        } else {
            cross
        };
        assert!(face.dot(&(a - inside)) > 0., "{case} inward or collapsed triangle");
        for &i in tri {
            let n = &mesh.normals[3 * i as usize..];
            let [x, y, z] = [n[0], n[1], n[2]].map(f64::from);
            let normal = match placement {
                Placement::FarSolid | Placement::FarProduct => Vector3::new(y, z, x),
                Placement::Mapped { mirror: true } => Vector3::new(-x, y, z),
                _ => Vector3::new(x, y, z),
            };
            assert!(normal.dot(&face) > 0., "{case} normal opposes winding");
        }
    }

    let has = |v: Vector3<f64>| mesh.indices.iter().any(|&i| (point(i) - v).norm() < 2e-6);
    if solid == Pyramid {
        for x in [0., 2.] {
            for y in [0., 3.] {
                assert!(has(Vector3::new(x, y, 0.)), "{case} missing base corner ({x}, {y})");
            }
        }
        assert!(has(Vector3::new(1., 1.5, 4.)), "{case} wrong apex");
    } else {
        for i in 0..sides {
            let theta = std::f64::consts::TAU * i as f64 / sides as f64;
            let (x, y) = (2. * theta.cos(), 2. * theta.sin());
            assert!(has(Vector3::new(x, y, 0.)), "{case} base point {i}");
            if solid == Cylinder {
                assert!(has(Vector3::new(x, y, 4.)), "{case} top point {i}");
            }
        }
        if solid == Cone {
            assert!(has(Vector3::new(0., 0., 4.)), "{case} wrong apex");
        }
    }
}

fn check_bodies(solid: Solid) {
    for schema in SCHEMAS {
        for (level, sides) in LEVELS {
            for root in [10, 11] {
                let source = model(schema, solid.item(), root, Placement::Local, "");
                let case = format!("{schema} {solid:?} #{root} {level:?}");
                let (mesh, frame) = body(&source, level, &case);
                check_solid(solid, &mesh, frame, Placement::Local, sides, &case);
            }
        }
    }
}

#[test]
fn cylinder_body_and_csg_root() {
    check_bodies(Cylinder);
}

#[test]
fn cone_body_and_csg_root() {
    check_bodies(Cone);
}

#[test]
fn pyramid_body_and_csg_root() {
    check_bodies(Pyramid);
}

#[test]
fn turned_solid_preserves_fractional_survey_coordinates() {
    for placement in [Placement::FarProduct, Placement::FarSolid] {
        for solid in SOLIDS {
            for root in [10, 11] {
                let source = model("IFC4", solid.item(), root, placement, "");
                let case = format!("{placement:?} {solid:?} #{root}");
                let (mesh, frame) = body(&source, Q::Medium, &case);
                if solid == Cylinder && matches!(placement, Placement::FarSolid) {
                    // Subtract the model origin once, before narrowing. A second
                    // subtraction at placement would displace the world corners.
                    let mut router = GeometryRouter::with_quality(Q::Medium);
                    router.set_rtc_offset((5_000_000., 4_000_000., 100.));
                    let mut decoder = EntityDecoder::new(&source);
                    let entity = decoder.decode_by_id(root).unwrap();
                    let raw = router.process_representation_item(&entity, &mut decoder).unwrap();
                    assert!(raw.rtc_applied, "{case}");
                    let xs = raw.positions.iter().step_by(3).copied();
                    assert_eq!(xs.clone().fold(f32::INFINITY, f32::min), 0.125, "{case}");
                    assert_eq!(xs.fold(f32::NEG_INFINITY, f32::max), 4.125, "{case}");
                }
                check_solid(solid, &mesh, frame, placement, 36, &case);
            }
        }
    }
}

#[test]
fn mapped_and_mirrored_solid_has_outward_faces_at_the_target() {
    for solid in SOLIDS {
        for mirror in [false, true] {
            let placement = Placement::Mapped { mirror };
            let x = if mirror { "-1." } else { "1." };
            for root in [10, 11] {
                let map = format!(
                    "#49=IFCSHAPEREPRESENTATION(#21,'Body','CSG',(#{root}));
#50=IFCREPRESENTATIONMAP(#2,#49);
#51=IFCDIRECTION(({x},0.,0.));
#52=IFCCARTESIANPOINT((8.,1.,0.));
#53=IFCDIRECTION((0.,0.,1.));
#54=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#51,#4,#52,1.,#53);
#55=IFCMAPPEDITEM(#50,#54);"
                );
                let source = model("IFC4", solid.item(), 55, placement, &map);
                let case = format!("{solid:?} #{root} {placement:?}");
                let (mesh, frame) = body(&source, Q::Medium, &case);
                check_solid(solid, &mesh, frame, placement, 36, &case);
            }
        }
    }
}

#[test]
fn inch_dimensions_scale_exactly_once() {
    for solid in SOLIDS {
        for root in [10, 11] {
            let source = model("IFC4", solid.item(), root, Placement::Inches, "");
            let case = format!("{solid:?} #{root} inches");
            let (mesh, frame) = body(&source, Q::Medium, &case);
            check_solid(solid, &mesh, frame, Placement::Inches, 36, &case);
        }
    }
}

// The same rim must fit an extruded pipe without even a one-ulp seam.
// Ignore index order and normal splits, but compare all stored xyz bits.
fn stored_corners(mesh: &MeshData) -> BTreeSet<[u32; 3]> {
    mesh.indices
        .iter()
        .map(|&i| {
            let xyz = &mesh.positions[3 * i as usize..];
            [xyz[0], xyz[1], xyz[2]].map(f32::to_bits)
        })
        .collect()
}

fn rim(mesh: &MeshData, frame: MeshFrame, radius: f64) -> BTreeSet<[i64; 2]> {
    mesh.indices
        .iter()
        .filter_map(|&i| {
            let v = local_point(mesh, frame, Placement::Local, i);
            (v.z.abs() < 1e-6 && (v.x.hypot(v.y) - radius).abs() < 1e-6)
                .then(|| [v.x, v.y].map(|c| (c * 1e6).round() as i64))
        })
        .collect()
}

#[test]
fn round_bases_match_an_extruded_circle_at_both_radii() {
    for radius in [0.125, 2.0] {
        let profile = format!(
            "#12=IFCCIRCLEPROFILEDEF(.AREA.,$,$,{radius:?});
#13=IFCDIRECTION((0.,0.,1.));
#14=IFCEXTRUDEDAREASOLID(#12,#8,#13,4.);"
        );
        let source = model("IFC4", Cylinder.item(), 14, Placement::Local, &profile);
        for (level, sides) in LEVELS {
            let (disk, frame) = body(&source, level, "circle extrusion");
            let expected = rim(&disk, frame, radius);
            assert_eq!(expected.len(), sides, "{level:?} reference circle");
            for solid in [Cylinder, Cone] {
                let item = solid.item().replace(",2.)", &format!(",{radius:?})"));
                let src = model("IFC4", &item, 10, Placement::Local, "");
                let case = format!("{solid:?} radius {radius} {level:?}");
                let (mesh, frame) = body(&src, level, &case);
                assert_eq!(rim(&mesh, frame, radius), expected, "{case}");
                if solid == Cylinder {
                    assert_eq!(mesh.origin, disk.origin, "{case}");
                    assert_eq!(stored_corners(&mesh), stored_corners(&disk), "{case}");
                }
            }
        }
    }
}

// [-3,5] x [-3,5] x [1,5] clips the top three metres. The upper cone
// and pyramid are similar solids scaled by 3/4 along all three axes.
const BLOCK: &str = "#30=IFCCARTESIANPOINT((-3.,-3.,1.));
#31=IFCAXIS2PLACEMENT3D(#30,$,$);
#32=IFCBLOCK(#31,8.,8.,4.);";

fn check_boolean(op: &str, first: bool) {
    for solid in SOLIDS {
        for (level, sides) in LEVELS {
            let volume = solid.volume(sides);
            let overlap = volume * if solid == Cylinder { 0.75 } else { 27. / 64. };
            let expected = match op {
                "UNION" => volume + 256. - overlap,
                "INTERSECTION" => overlap,
                "DIFFERENCE" if first => volume - overlap,
                "DIFFERENCE" => 256. - overlap,
                _ => unreachable!(),
            };
            for (primitive, root) in [(10, 33), (11, 34)] {
                let (a, b) = if first { (primitive, 32) } else { (32, primitive) };
                let tail = format!("{BLOCK}\n#33=IFCBOOLEANRESULT(.{op}.,#{a},#{b});\n#34=IFCCSGSOLID(#33);");
                for schema in SCHEMAS {
                    let source = model(schema, solid.item(), root, Placement::Local, &tail);
                    let case = format!("{schema} {solid:?} {level:?} #{a} {op} #{b}");
                    let (mesh, _) = body(&source, level, &case);
                    // Allow the existing Boolean kernel's file-unit coordinate snap.
                    check(&mesh.positions, &mesh.indices, expected, 5e-4, &case);
                }
            }
        }
    }
}

#[test]
fn subtract_from_each_primitive() {
    check_boolean("DIFFERENCE", true);
}

#[test]
fn subtract_each_primitive_from_a_block() {
    check_boolean("DIFFERENCE", false);
}

#[test]
fn union_and_intersection_in_both_orders() {
    for first in [true, false] {
        check_boolean("UNION", first);
        check_boolean("INTERSECTION", first);
    }
}

#[test]
fn owned_plans_support_primitive_and_wrapped_roots_without_the_source() {
    for solid in SOLIDS {
        let batch = {
            let src = model("IFC4", solid.item(), 11, Placement::Local, "");
            GeometryRouter::with_quality(Q::Low)
                .plan_construction_items(&mut EntityDecoder::new(&src), &[10, 11], 2)
                .unwrap()
        };
        let output = batch.evaluate().unwrap();
        assert_eq!(output.occurrences.len(), 2);
        assert!(output.diagnostics.iter().all(Vec::is_empty));
        for &index in &output.occurrences {
            let mesh = &output.definitions[index];
            check(
                &mesh.positions,
                &mesh.indices,
                solid.volume(16),
                2e-5,
                "owned construction",
            );
        }
    }
}

#[test]
fn invalid_dimensions_name_the_field_and_never_invent_a_solid() {
    for (name, fields) in [
        ("IFCRIGHTCIRCULARCYLINDER", &["Height", "Radius"][..]),
        ("IFCRIGHTCIRCULARCONE", &["Height", "BottomRadius"][..]),
        ("IFCRECTANGULARPYRAMID", &["XLength", "YLength", "Height"][..]),
    ] {
        for (index, &field) in fields.iter().enumerate() {
            for bad in ["0.", "-1.", "$", "'oops'", "1.E39", "1.E400"] {
                let mut args = vec!["2."; fields.len()];
                args[index] = bad;
                let item = format!("{name}(#8,{})", args.join(","));
                let src = model("IFC4", &item, 10, Placement::Local, "");
                for id in [10, 11] {
                    let mut decoder = EntityDecoder::new(&src);
                    let entity = decoder.decode_by_id(id).unwrap();
                    let error = GeometryRouter::new()
                        .process_representation_item(&entity, &mut decoder)
                        .expect_err("invalid primitive must fail")
                        .to_string();
                    assert!(
                        error.to_ascii_uppercase().contains(name) && error.contains(field),
                        "{item} through #{id} expected {field}, got {error}"
                    );
                }
            }
        }
    }
}

#[test]
fn broken_cutter_preserves_the_host_and_reports_one_loss() {
    for solid in SOLIDS {
        let item = solid.item().replace("4.", "0.");
        let tail = format!("{BLOCK}\n#33=IFCBOOLEANRESULT(.DIFFERENCE.,#32,#10);");
        let src = model("IFC4", &item, 33, Placement::Local, &tail);
        let mut decoder = EntityDecoder::new(&src);
        let router = GeometryRouter::new();
        let entity = decoder.decode_by_id(33).unwrap();
        let mesh = router.process_representation_item(&entity, &mut decoder).unwrap();
        check(&mesh.positions, &mesh.indices, 256., 1e-6, "uncut host");
        let failures: Vec<_> = router.take_csg_failures().into_values().flatten().collect();
        assert_eq!(failures.len(), 1, "{item}");
        assert!(matches!(&failures[0].reason, BoolFailureReason::UnsupportedOperand(t)
            if t.to_ascii_uppercase() == item.split('(').next().unwrap()));
    }
}

// Raw operands share the boolean frame. Deliberately use process_representation_item
// without a product RTC so both constructors narrow at exactly the same translation.
fn bolt(y: &str, operands: &str) -> String {
    let extra = format!(
        "#12=IFCCARTESIANPOINT((0.,{y},0.));
#13=IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.003);
#14=IFCEXTRUDEDAREASOLID(#13,#8,#15,0.02);
#15=IFCDIRECTION((0.,0.,1.));
#30=IFCCARTESIANPOINT((-3.,131070.,0.));
#31=IFCAXIS2PLACEMENT3D(#30,$,$);
#32=IFCBLOCK(#31,8.,8.,4.);
#33=IFCBOOLEANRESULT(.DIFFERENCE.,{operands});"
    );
    model(
        "IFC4",
        "IFCRIGHTCIRCULARCYLINDER(#8,0.02,0.003)",
        33,
        Placement::Local,
        &extra,
    )
    .replace("#8=IFCAXIS2PLACEMENT3D(#1,", "#8=IFCAXIS2PLACEMENT3D(#12,")
}

#[test]
fn a_flat_cap_triangle_does_not_erase_a_bolt() {
    for y in ["513.000006198883", "2049."] {
        let source = bolt(y, "#10,#32");
        let mut decoder = EntityDecoder::new(&source);
        let router = GeometryRouter::with_quality(Q::Medium);
        let mut raw = |id| {
            let entity = decoder.decode_by_id(id).unwrap();
            router.process_representation_item(&entity, &mut decoder).unwrap()
        };
        let extrusion = raw(14);
        let cylinder = raw(10);
        assert!(signed_volume(&extrusion.positions, &extrusion.indices) > 0.);
        assert_eq!(cylinder.positions, extrusion.positions, "stored corners at Y={y}");
        assert_eq!(cylinder.indices, extrusion.indices, "retained triangles at Y={y}");
    }
}

#[test]
fn a_zero_volume_bolt_is_reported_as_a_lost_base_or_cutter() {
    // The 15.625 mm spacing at this ordinate flattens the entire 6 mm diameter.
    let src = bolt("131073.", "#10,#32");
    let mut decoder = EntityDecoder::new(&src);
    let entity = decoder.decode_by_id(10).unwrap();
    let error = GeometryRouter::new()
        .process_representation_item(&entity, &mut decoder)
        .unwrap_err();
    assert!(error.to_string().contains("no stored volume"), "{error}");

    let request = ProcessingRequest::full_pass().instancing(false);
    let base = process(src.as_bytes(), &request, &mut ());
    assert!(base.meshes.is_empty());
    let diag = base.stats.geometry_diagnostics.expect("dropped boolean");
    assert!(diag
        .unsupported_items_by_type
        .iter()
        .any(|d| d.reason == "IfcBooleanResult"));

    let cutter = process(bolt("131073.", "#32,#10").as_bytes(), &request, &mut ());
    assert_eq!(cutter.stats.total_csg_failures, 1);
    let [host] = cutter.meshes.as_slice() else {
        panic!("expected the uncut host")
    };
    check(&host.positions, &host.indices, 256., 1e-6, "collapsed cutter");
}
