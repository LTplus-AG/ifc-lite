// SPDX-License-Identifier: MPL-2.0
//! [`Representation::Meshes`]: one body of several meshes, each in its own
//! colour, checked in the text the executor writes and in what the geometry
//! engine makes of it. Synthetic fixtures only.

use crate::plan::add_test_support::*;
use crate::plan::add_types::*;
use crate::plan::test_fixtures::storey_with_typed_wall;
use crate::plan::types::*;

const FRAME: [f64; 3] = [0.6, 0.4, 0.2];
const GLASS: [f64; 3] = [0.1, 0.5, 0.9];

fn at(x: f64) -> TriangleMesh {
    let mut m = tetrahedron();
    m.positions.iter_mut().for_each(|p| p[0] += x);
    m
}

fn open_at(x: f64) -> TriangleMesh {
    let mut m = at(x);
    m.triangles.pop();
    m
}

fn styled(mesh: TriangleMesh, rgb: [f64; 3], transparency: f64) -> StyledMesh {
    StyledMesh::new(mesh).with_style(SurfaceColour::new(rgb, transparency))
}

fn frame_and_glass() -> Representation {
    Representation::Meshes(vec![styled(at(0.0), FRAME, 0.0), styled(at(3.0), GLASS, 0.7)])
}

fn window(n: u128, representation: Representation) -> NewObject {
    object(IfcClass::Window, gid(n), Some(ObjectRef::Id(70)), representation)
}

/// The engine draws `id` as a frame `x` along and a clear pane three metres
/// further, each in its own colour and opacity.
fn assert_frame_and_glass(out: &[u8], id: u32, x: f32, what: &str) {
    let result = ifc_lite_processing::process_geometry(out);
    let meshes: Vec<_> = result.meshes.iter().filter(|m| m.express_id == id).collect();
    assert_eq!(meshes.len(), 2, "{what}: one mesh per colour");
    for (rgb, alpha, from) in [(FRAME, 1.0, x), (GLASS, 0.3, x + 3.0)] {
        let near = |c: &[f32; 4]| c.iter().zip([rgb[0], rgb[1], rgb[2], alpha]).all(|(a, b)| (f64::from(*a) - b).abs() < 1e-3);
        let mesh = meshes.iter().find(|m| near(&m.color)).unwrap_or_else(|| panic!("{what}: no mesh in {rgb:?} at {alpha}"));
        let lo = mesh.positions.iter().step_by(3).fold(f32::MAX, |lo, &v| lo.min(v));
        assert!((lo - from).abs() < 1e-3, "{what}: {rgb:?} starts at {lo}, not {from}");
    }
}

#[test]
fn each_mesh_of_a_body_keeps_its_own_colour_and_opacity() {
    for schema in SCHEMAS {
        let source = storey_with_typed_wall(schema);
        let (out, report) = run(&source, vec![add(window(1, frame_and_glass()))]);
        assert_valid(&out, &report, schema);
        let bodies = String::from_utf8_lossy(&out).matches("'Body',").count() - String::from_utf8_lossy(&source).matches("'Body',").count();
        assert_eq!(bodies, 1, "{schema}: one Body holding both");
        assert_frame_and_glass(&out, id_in(&out, gid(1)), 0.0, schema);
    }
}

/// A type's map carries the colours to every occurrence, and the geometry is
/// written once.
#[test]
fn occurrences_of_a_type_show_each_mesh_in_its_own_colour() {
    for schema in SCHEMAS {
        let class = if schema == "IFC2X3" { "IfcWindowStyle" } else { "IfcWindowType" };
        let t = NewType::new(IfcClass::Named(class.into())).with_global_id(gid(500)).with_name("Window").with_representation(frame_and_glass());
        let link = || TypeLink::Existing(ObjectRef::Guid(gid(500).encode()));
        let placed = |n: u128, x: f64, link: TypeLink| {
            let mut w = window(n, Representation::Mapped(MappedBody::new(translated(x))));
            w.type_link = Some(link);
            add(w)
        };
        let source = storey_with_typed_wall(schema);
        let before = count(&source, "IFCSTYLEDITEM");
        for plan in [
            vec![placed(1, 0.0, TypeLink::New(t.clone())), placed(2, 10.0, link())],
            vec![add_type(t.clone()), placed(1, 0.0, link()), placed(2, 10.0, link())],
        ] {
            let (out, report) = run(&source, plan);
            assert_valid(&out, &report, schema);
            assert_eq!(count(&out, "IFCTRIANGULATEDFACESET") + count(&out, "IFCFACETEDBREP"), 2, "{schema}");
            assert_eq!(count(&out, "IFCSTYLEDITEM") - before, 2, "{schema}");
            assert_frame_and_glass(&out, id_in(&out, gid(1)), 0.0, schema);
            assert_frame_and_glass(&out, id_in(&out, gid(2)), 10.0, schema);
        }
    }
}

/// `IfcShapeRepresentation` in IFC2X3 takes faceted breps under `Brep` and
/// surface models under `SurfaceModel`, never both in one.
#[test]
fn one_open_mesh_makes_every_ifc2x3_item_a_surface_model() {
    let source = storey_with_typed_wall("IFC2X3");
    let shells = |out: &[u8]| (count(out, "IFCCLOSEDSHELL"), count(out, "IFCOPENSHELL"));
    let before = shells(&source);
    for (second, breps, surfaces, (closed, open), kind) in
        [(at(3.0), 2, 0, (2, 0), "'Body','Brep'"), (open_at(3.0), 0, 2, (1, 1), "'Body','SurfaceModel'")]
    {
        let meshes = vec![styled(at(0.0), FRAME, 0.0), styled(second, GLASS, 0.7)];
        let (out, report) = run(&source, vec![add(window(1, Representation::Meshes(meshes)))]);
        assert_valid(&out, &report, "IFC2X3");
        assert_eq!((count(&out, "IFCFACETEDBREP"), count(&out, "IFCSHELLBASEDSURFACEMODEL")), (breps, surfaces), "{kind}");
        assert_eq!(shells(&out), (before.0 + closed, before.1 + open), "{kind}: each shell says whether it is closed");
        assert!(String::from_utf8_lossy(&out).contains(kind), "{kind}");
        assert_frame_and_glass(&out, id_in(&out, gid(1)), 0.0, kind);
    }
}

#[test]
fn a_tessellated_item_says_for_itself_whether_it_is_closed() {
    for schema in ["IFC4", "IFC4X3"] {
        let meshes = vec![styled(at(0.0), FRAME, 0.0), StyledMesh::new(open_at(3.0))];
        let (out, report) = run(&storey_with_typed_wall(schema), vec![add(window(1, Representation::Meshes(meshes)))]);
        assert_valid(&out, &report, schema);
        let sets = ids_of_type(&out, "IFCTRIANGULATEDFACESET");
        let closed: Vec<String> = sets.iter().map(|&s| attr(&out, schema, s, "Closed")).collect();
        assert_eq!(closed, [".T.", ".F."], "{schema}");
        let styled: Vec<String> = ids_of_type(&out, "IFCSTYLEDITEM").iter().map(|&s| attr(&out, schema, s, "Item")).collect();
        assert!(styled.contains(&format!("#{}", sets[0])) && !styled.contains(&format!("#{}", sets[1])), "{schema}: a mesh without a colour gets no style");
    }
}

/// One mesh through either variant is the same file.
#[test]
fn a_single_mesh_is_written_as_mesh_writes_it() {
    let colour = SurfaceColour::new(FRAME, 0.25);
    for schema in SCHEMAS {
        for mesh in [at(0.0), open_at(0.0)] {
            let source = storey_with_typed_wall(schema);
            let one = window(1, Representation::Mesh(mesh.clone())).with_style(colour);
            let list = window(1, Representation::Meshes(vec![StyledMesh::new(mesh).with_style(colour)]));
            assert_eq!(run(&source, vec![add(one)]).0, run(&source, vec![add(list)]).0, "{schema}");
        }
    }
}

#[test]
fn meshes_that_cannot_be_written_validly_are_refused() {
    let source = storey_with_typed_wall("IFC4");
    let mut bad = at(3.0);
    bad.triangles[0] = [0, 1, 9];
    let cases = [
        (Vec::new(), None, "at least one"),
        (vec![StyledMesh::new(at(0.0)), StyledMesh::new(bad)], None, "mesh 1: triangle 0 indexes past"),
        (vec![styled(at(0.0), [1.5, 0.0, 0.0], 0.0)], None, "mesh 0: colour components"),
        (vec![StyledMesh::new(at(0.0))], Some(SurfaceColour::new(FRAME, 0.0)), "each mesh's colour"),
    ];
    for (meshes, style, expect) in cases {
        let rep = Representation::Meshes(meshes);
        let mut obj = window(1, rep.clone());
        obj.style = style;
        let mut t = NewType::new(IfcClass::Named("IfcWindowType".into())).with_global_id(gid(2)).with_name("T").with_representation(rep);
        t.style = style;
        for disposition in [add(obj), add_type(t)] {
            let (_, report) = run(&source, vec![disposition]);
            assert_eq!(report.added, 0, "{expect}");
            assert!(report.refusals[0].reason.contains(expect), "{expect}: {:?}", report.refusals);
        }
    }
}
