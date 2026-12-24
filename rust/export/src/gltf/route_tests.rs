// SPDX-License-Identifier: MPL-2.0
//! The route from IFC bytes, against the meshes the pipeline bakes for every
//! product on its own: each triangle of each product must be in the file, at
//! its place and with its front outside.
use super::super::container;
use super::super::scene::tests::{json, read};
use super::*;
use crate::GltfStats;
use ifc_lite_geometry::math::frame::zup_to_yup;
use ifc_lite_processing::{process_geometry, ProcessingResult};

type Corners = Vec<(u64, [f64; 3])>;

/// The file of meshes the pipeline already baked, through the same packer: for
/// tests that change a mesh before it is written.
pub(in crate::gltf) fn glb_of(
    result: ProcessingResult,
    opts: &GltfOptions,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    refuse_options(opts)?;
    let mut sink = Collect { opts, frame: result.frame, scene: Scene::default(), known: FxHashMap::default() };
    let packer = sink.packer();
    result.meshes.into_iter().filter_map(|m| packer.mesh(m, None, None)).for_each(|item| sink.add(item));
    let document = sink.finish()?;
    let stats = document.stats;
    Ok((container::to_vec(document)?, stats))
}

fn export(ifc: &str, opts: &GltfOptions) -> Vec<u8> {
    let document = document(ifc.as_bytes(), opts, None, Scene::default()).expect("has geometry");
    container::to_vec(document).expect("small")
}

fn options() -> GltfOptions {
    GltfOptions::default().with_include_metadata(true)
}

/// Every triangle corner the pipeline bakes, in the world and Y-up, and how far
/// its f32 numbers may be off.
fn truth(ifc: &str, opts: &GltfOptions) -> (Corners, f64) {
    let result = process_geometry(ifc.as_bytes());
    let world = crate::frame::yup_matrix4(&result.frame.world_matrix());
    let filter = VisibilityFilter::new(opts);
    let (mut out, mut far) = (Corners::new(), 0f32);
    for m in result.meshes.iter().filter(|m| filter.visible(m)) {
        far = m.positions.iter().fold(far, |far, c| far.max(c.abs()));
        for &i in &m.indices {
            let at = i as usize * 3;
            let p = zup_to_yup(std::array::from_fn(|k| m.positions[at + k] as f64 + m.origin[k]));
            let moved = std::array::from_fn(|r| world[12 + r] + (0..3).map(|c| world[c * 4 + r] * p[c]).sum::<f64>());
            out.push((m.express_id as u64, moved));
        }
    }
    (out, 1e-4 + far as f64 * 5e-7)
}

/// Same triangles, product by product, in any order; a turned-over one does not
/// match, a triangle that starts at another corner does.
fn assert_same(got: &Corners, want: &Corners, tol: f64, label: &str) {
    assert_eq!(got.len(), want.len(), "{label}: corners");
    let mut left: Vec<&[(u64, [f64; 3])]> = got.chunks(3).collect();
    for t in want.chunks(3) {
        let near = |g: &[(u64, [f64; 3])], turn: usize| {
            (0..3).all(|i| (0..3).all(|k| (g[(i + turn) % 3].1[k] - t[i].1[k]).abs() <= tol))
        };
        let found = left.iter().position(|g| g[0].0 == t[0].0 && (0..3).any(|turn| near(g, turn)));
        let found = found.unwrap_or_else(|| panic!("{label}: product {} lacks {t:?}", t[0].0));
        left.swap_remove(found);
    }
}

fn check(ifc: &str, opts: &GltfOptions, label: &str) -> Vec<u8> {
    let glb = export(ifc, opts);
    let (want, tol) = truth(ifc, opts);
    // A 16-bit step of a shape 60 m long is 1 mm.
    let tol = if opts.quantize { tol + 1e-3 } else { tol };
    assert_same(&read(&glb), &want, tol, label);
    glb
}

fn fixture(name: &str) -> String {
    let path = format!("{}/../{name}", env!("CARGO_MANIFEST_DIR"));
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))
}

const MODELS: [&str; 14] = [
    "geometry/tests/fixtures/mapped_instances_synthetic.ifc",
    "geometry/tests/fixtures/mapped_instances_multi_item.ifc",
    "geometry/tests/fixtures/mapped_instances_nested.ifc",
    "geometry/tests/fixtures/mapped_instances_indexed_colour.ifc",
    "geometry/tests/fixtures/mapped_instances_indexed_colour_uniform.ifc",
    "geometry/tests/fixtures/mapped_instances_site_rotated.ifc",
    "geometry/tests/fixtures/mapped_instances_site_translated.ifc",
    "geometry/tests/fixtures/issue_1985_mapping_origin.ifc",
    "geometry/tests/fixtures/issue_1985_scaled_kinds.ifc",
    "geometry/tests/fixtures/issue_6446_mapped_source_frames.ifc",
    "geometry/tests/fixtures/shared_point_faceted_brep.ifc",
    "processing/tests/fixtures/issue_2019_wall_two_overlapping_openings.ifc",
    "processing/tests/fixtures/issue_6601_multicolor_element.ifc",
    "processing/tests/fixtures/issue_8308_omitted_axis2_mirror.ifc",
];

#[test]
fn every_triangle_of_every_product_is_in_the_file() {
    for name in MODELS {
        let ifc = fixture(name);
        check(&ifc, &options(), name);
        check(&ifc, &options().with_quantize(true), &format!("{name}, quantized"));
    }
}

#[test]
fn the_file_does_not_depend_on_the_thread_count() {
    let run = |threads: usize, ifc: &str| {
        let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap();
        pool.install(|| export(ifc, &options()))
    };
    for ifc in MODELS.map(fixture).into_iter().chain([boxes(300, 0.0, "")]) {
        let one = run(1, &ifc);
        assert!(run(4, &ifc) == one && run(10, &ifc) == one);
    }
}

/// `count` copies of one map: a box of 1 m whose middle lies `far` metres from
/// the map's origin, three metres apart in y. Products are #1000, #1010, ...
fn boxes(count: usize, far: f64, more: &str) -> String {
    let mut out = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('0project00000000000001',$,'P',$,$,$,$,(#4),#2);\n\
#2=IFCUNITASSIGNMENT((#3));\n\
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-6,#6,$);\n\
#5=IFCCARTESIANPOINT((0.,0.,0.));\n\
#6=IFCAXIS2PLACEMENT3D(#5,$,$);\n\
#7=IFCDIRECTION((0.,0.,1.));\n\
#8=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#5,$,$);\n\
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);\n\
#11=IFCCARTESIANPOINT(({far:?},0.,0.));\n\
#12=IFCAXIS2PLACEMENT3D(#11,$,$);\n\
#13=IFCEXTRUDEDAREASOLID(#10,#12,#7,1.);\n\
#14=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#13));\n\
#15=IFCREPRESENTATIONMAP(#6,#14);\n{more}"
    );
    for i in 0..count {
        let id = 1000 + i * 10;
        let y = i as f64 * 3.0;
        out += &format!(
            "#{id}=IFCBUILDINGELEMENTPROXY('{id:022}',$,'E',$,$,#{},#{},$,$);\n\
#{}=IFCLOCALPLACEMENT($,#{});\n#{}=IFCAXIS2PLACEMENT3D(#{},$,$);\n#{}=IFCCARTESIANPOINT((0.,{y:?},0.));\n\
#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));\n#{}=IFCSHAPEREPRESENTATION(#4,'Body','MappedRepresentation',(#{}));\n\
#{}=IFCMAPPEDITEM(#15,#8);\n",
            id + 1, id + 4, id + 1, id + 2, id + 2, id + 3, id + 3, id + 4, id + 5, id + 5, id + 6, id + 6,
        );
    }
    out + "ENDSEC;\nEND-ISO-10303-21;\n"
}

/// How far a product reaches in x, and how many meshes the file holds.
fn reach(glb: &[u8], product: u64) -> f64 {
    read(glb).iter().filter(|c| c.0 == product).fold(f64::NEG_INFINITY, |x, c| x.max(c.1[0]))
}

fn meshes(glb: &[u8]) -> usize {
    json(glb).0["meshes"].as_array().unwrap().len()
}

#[test]
fn copies_of_one_map_are_one_mesh() {
    let glb = check(&boxes(100, 0.0, ""), &options(), "100 boxes");
    assert_eq!(meshes(&glb), 1);
    // Eight corners would do, but each face has its own normals: 24 at most.
    assert!(json(&glb).1.len() <= 24 * 24 + 36 * 2, "{}", json(&glb).1.len());
}

/// A box 999 m from its map's origin keeps f32 steps of 0.06 mm, and the check
/// between two placed copies allows eight of them each way, close to a
/// millimetre. A copy cut by half a millimetre keeps its twelve triangles and
/// would pass there. It must keep its cut, and the two whole ones their mesh.
#[test]
fn a_copy_with_a_tiny_cut_999_m_out_keeps_it() {
    let opening = "#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,4.);\n\
#21=IFCCARTESIANPOINT((999.9995,0.,-1.));\n\
#22=IFCAXIS2PLACEMENT3D(#21,$,$);\n\
#23=IFCEXTRUDEDAREASOLID(#20,#22,#7,4.);\n\
#24=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#23));\n\
#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));\n\
#26=IFCLOCALPLACEMENT(#1011,#6);\n\
#27=IFCOPENINGELEMENT('0opening00000000000001',$,'O',$,$,#26,#25,$,$);\n\
#28=IFCRELVOIDSELEMENT('0voids0000000000000001',$,$,$,#1010,#27);\n";
    let glb = check(&boxes(3, 999.0, opening), &options(), "one cut of three");
    for whole in [1000, 1020] {
        assert!((reach(&glb, whole) - 999.5).abs() < 1e-4, "{}", reach(&glb, whole));
    }
    assert!((reach(&glb, 1010) - 999.4995).abs() < 1e-4, "{}", reach(&glb, 1010));
    assert_eq!(meshes(&glb), 2);
}

#[test]
fn hiding_a_copy_leaves_the_others_as_they_are() {
    let ifc = boxes(3, 0.0, "");
    for hidden in [1000, 1010, 1020] {
        let glb = check(&ifc, &options().with_hidden(vec![hidden]), &format!("without {hidden}"));
        assert_eq!((meshes(&glb), read(&glb).len()), (1, 2 * 36));
    }
}
