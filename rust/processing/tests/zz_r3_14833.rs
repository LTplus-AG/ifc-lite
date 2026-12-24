//! scratch probe, never in a PR
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::GeometryRouter;
use ifc_lite_processing::element::*;
use ifc_lite_processing::{process_geometry, MeshData};
use rustc_hash::FxHashMap;
const FIXTURE: &str = include_str!("fixtures/issue_14444_socketed_beam.ifc");
fn report(name: &str, m: &MeshData) {
    let l = |k| EdgeLedger::build_raw(&m.positions, &m.indices, k, Degenerate::SkipEdge).undirected_defects();
    println!("RESULT {name} tris {} exact {} 10um {}", m.indices.len() / 3, l(VertexKey::BitsZeroFolded), l(VertexKey::GridMul(1.0e5)));
}
fn frame(content: &str, local: bool) -> Vec<MeshData> {
    let index = std::sync::Arc::new(build_entity_index(content));
    let mut decoder = EntityDecoder::with_arc_index(content.as_bytes(), index);
    let router = GeometryRouter::with_scale_and_local_frame(1.0e-3, local);
    decoder.seed_unit_scales(router.unit_scale(), 1.0);
    let (a, b, c, d, e) = (FxHashMap::default(), FxHashMap::default(), FxHashMap::default(), FxHashMap::default(), FxHashMap::default());
    let ctx = MeshProductionContext { void_index: &a, geometry_style_index: &b, indexed_colour_full: &c, element_material_colors: &d, texture_index: &e, site_local_rotation: None };
    let entity = decoder.decode_by_id(15).unwrap();
    let job = ElementMeshJob { id: 15, ifc_type: entity.ifc_type.clone(), entity: &entity, kind: ElementJobKind::Product, element_color: None, metadata: None };
    produce_element_meshes(&job, &ctx, &MeshProductionOptions::default(), &mut decoder, &router).meshes
}
#[test]
fn sample() {
    let moved = |d: [f64; 3]| {
        let mut s = FIXTURE.to_owned();
        for (id, p) in [(26, [5585., 0., 0.]), (30, [300., 0., 275.]), (34, [5500., 0., 275.])] {
            let line = |q: [f64; 3]| format!("#{id}=IFCCARTESIANPOINT(({}));", q.map(|v| if v == 0. { "0.".into() } else if v.fract() == 0. { format!("{v}.") } else { v.to_string() }).join(","));
            assert!(s.contains(&line(p)), "{}", line(p));
            s = s.replace(&line(p), &line([p[0] + d[0], p[1] + d[1], p[2] + d[2]]));
        }
        s
    };
    for d in [[0., 0., 0.], [-5000., 0., 0.], [-2800., 0., 0.], [5000., 0., 0.], [1000., 0., 0.], [0., 1000., 0.], [0., 0., 1000.], [-5000., 300., 700.], [12345.6, 0., 0.], [123.4, 567.8, 90.1]] {
        let c = moved(d);
        for local in [false, true] {
            eprintln!("beam {d:?} local {local}");
            for m in frame(&c, local) { report(&format!("beam {d:?} local {local}"), &m); }
        }
    }
    let mapped = FIXTURE.replace("#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));", "#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#104));\n#100=IFCREPRESENTATIONMAP(#4,#13);\n#101=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,$,$);\n#102=IFCMAPPEDITEM(#100,#101);\n#104=IFCSHAPEREPRESENTATION(#5,'Body','MappedRepresentation',(#102));");
    for local in [false, true] { eprintln!("mapped {local}"); for m in frame(&mapped, local) { report(&format!("mapped local {local}"), &m); } }
}
#[test]
fn models() {
    let dir = std::env::var("R3_MODELS").expect("R3_MODELS");
    for name in ["ISSUE_021_Mini Project", "S_Office_Integrated Design Archi", "ISSUE_129_N1540_17_EXE_MOD_448200_02_09_11SMC_IGC_V17"] {
        let bytes = std::fs::read(format!("{dir}/{name}.ifc")).unwrap();
        let t = std::time::Instant::now();
        let r = process_geometry(&bytes);
        eprintln!("{name} {:?}", t.elapsed());
        let mut open = Vec::new();
        for m in &r.meshes {
            let l = EdgeLedger::build_raw(&m.positions, &m.indices, VertexKey::BitsZeroFolded, Degenerate::SkipEdge).undirected_defects();
            if l > 0 { open.push((m.express_id, l)); }
            if [10392, 10513, 20558, 26352, 801994, 8756, 23211].contains(&m.express_id) { report(&format!("{} #{}", &name[..9], m.express_id), m); }
        }
        open.sort_unstable();
        println!("RESULT {} meshes {} tris {} open {} edges {}", &name[..9], r.meshes.len(), r.meshes.iter().map(|m| m.indices.len() / 3).sum::<usize>(), open.len(), open.iter().map(|o| o.1).sum::<usize>());
        println!("OPEN {} {open:?}", &name[..9]);
    }
}
