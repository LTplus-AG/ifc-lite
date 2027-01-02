// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14582: expanding an instance applies its transform to the template and
//! nothing else, so a mirrored copy of a repeated type must come with a template
//! wound for it. Instancing on and off must give the same oriented triangles.
//! The unbounded tiles are held to the same fixture in
//! `rust/wasm-bindings/src/api/unbounded_mirrored_tests.rs`. A browser shard has
//! another rule: its reader reverses a mirrored copy (the `IFNO` mark).

#[path = "common/oriented.rs"]
mod oriented;

use ifc_lite_processing::{process, MeshData, ProcessingRequest, ProcessingResult};
use oriented::{by_matrix, oriented_triangles, Triangle};
use std::collections::BTreeMap;

type Products = BTreeMap<u32, Vec<Triangle>>;

const IDENTITY: [f64; 16] = [
    1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
];

fn fixture() -> String {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../geometry/tests/fixtures/mirrored_instances_synthetic.ifc"
    );
    std::fs::read_to_string(path).unwrap_or_else(|e| panic!("read {path}: {e}"))
}

fn run(instancing: bool) -> ProcessingResult {
    run_file(&fixture(), instancing)
}

fn run_file(content: &str, instancing: bool) -> ProcessingResult {
    process(
        content.as_bytes(),
        &ProcessingRequest::full_pass().instancing(instancing),
        &mut (),
    )
}

fn placed(mesh: &MeshData, transform: [f64; 16], what: &str) -> Vec<Triangle> {
    let soup = (&mesh.positions[..], &mesh.normals[..], &mesh.indices[..]);
    oriented_triangles(soup, by_matrix(transform, mesh.origin), what)
}

fn meshes(result: &ProcessingResult) -> Products {
    let mut products = Products::new();
    for mesh in &result.meshes {
        let triangles = placed(mesh, IDENTITY, &format!("mesh #{}", mesh.express_id));
        assert!(
            products.insert(mesh.express_id, triangles).is_none(),
            "one mesh per product"
        );
    }
    products
}

/// How many instance records belong to copies whose name starts with `name`.
fn records_named(result: &ProcessingResult, name: &str) -> usize {
    result
        .instances
        .iter()
        .filter(|r| r.name.as_deref().is_some_and(|n| n.starts_with(name)))
        .count()
}

/// The result's meshes with every record applied to its template.
fn expanded(result: &ProcessingResult) -> Products {
    let mut expanded = meshes(result);
    for record in &result.instances {
        let what = format!("instance #{}", record.express_id);
        let template = result
            .meshes
            .iter()
            .find(|m| {
                m.express_id == record.template_express_id
                    && m.instance
                        .as_ref()
                        .is_some_and(|i| i.rep_identity == record.rep_identity)
            })
            .unwrap_or_else(|| panic!("{what}: its template is a mesh of the result"));
        let triangles = placed(template, record.transform.map(f64::from), &what);
        assert!(
            expanded.insert(record.express_id, triangles).is_none(),
            "{what}: drawn once"
        );
    }
    expanded
}

#[test]
fn expanded_mirrored_copies_equal_their_flat_meshes_14582() {
    let flat = meshes(&run(false));
    assert_eq!(flat.len(), 39, "3 + 18 + 18 copies");
    oriented::assert_map_40(&flat);

    let result = run(true);
    assert_eq!(expanded(&result), flat);

    // A template per map and side, and every other copy still an instance.
    assert_eq!(result.meshes.len(), 6);
    assert_eq!(records_named(&result, "plain"), 1 + 8 + 8);
    assert_eq!(records_named(&result, "mirrored"), 8 + 8);
    for record in &result.instances {
        let [a, b, c, _, d, e, f, _, g, h, i, ..] = record.transform;
        let determinant = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
        assert!(
            determinant > 0.0,
            "#{}: no record mirrors its template",
            record.express_id
        );
    }
}

/// The mirrored copies stand 100 km from the plain ones, where f32 steps are
/// 8 mm wide, and the solid is 2 mm thick.
#[test]
fn a_mirrored_template_far_from_its_twin_keeps_a_thin_part_14582() {
    let mut content = fixture().replace("#34,1.,2.)", "#34,0.002,2.)");
    let mirrored: Vec<u32> = content
        .lines()
        .filter(|l| l.contains("IFCBUILDINGELEMENTPROXY") && l.contains("'mirrored in"))
        .map(|l| l[1..l.find('=').unwrap()].parse().unwrap())
        .collect();
    for id in &mirrored {
        let point = format!("#{}=IFCCARTESIANPOINT((", id - 3);
        let x = content.find(&point).expect("its location") + point.len();
        let end = x + content[x..].find(',').unwrap();
        let far = content[x..end].parse::<f64>().unwrap() + 100_000.0;
        content.replace_range(x..end, &format!("{far:.1}"));
    }
    let flat = meshes(&run_file(&content, false));
    let templates = run_file(&content, true).meshes;
    let far = templates
        .iter()
        .filter(|m| mirrored.contains(&m.express_id));
    assert_eq!(
        (templates.len(), far.count()),
        (6, 3),
        "one per map and side"
    );
    for mesh in &templates {
        let what = format!("template #{}", mesh.express_id);
        assert_eq!(
            placed(mesh, IDENTITY, &what),
            flat[&mesh.express_id],
            "{what}"
        );
    }
}

/// The mirrored template stands 100 km from the remaining mirrored copies: a
/// record against `#326` would lose millimetres to f32 narrowing, so the near
/// cluster starts a shared nearby anchor instead of using `#326` or cloning all
/// eight copies.
#[test]
fn a_copy_far_from_its_mirrored_template_is_not_misplaced_14582() {
    let content = fixture()
        .replace("#323=IFCCARTESIANPOINT((132.,", "#323=IFCCARTESIANPOINT((100000.,")
        .replace("#363=IFCCARTESIANPOINT((156.,", "#363=IFCCARTESIANPOINT((156.002,");
    let result = run_file(&content, true);
    assert!(
        result
            .instances
            .iter()
            .all(|r| !(r.express_id == 366 && r.template_express_id == 326)),
        "#366 must not instance against the 100 km template #326"
    );
    assert_eq!(result.meshes.len(), 7, "6 base templates + 1 shared nearby anchor");
    let (expanded, flat) = (expanded(&result), meshes(&run_file(&content, false)));
    assert_eq!(expanded.len(), flat.len());
    assert_eq!(expanded[&366], flat[&366]);
}

/// Build an IFC4 model with one centered XY square of half-size `half` and one
/// `IfcBuildingElementProxy` per `(axis1, axis2, sx, sy)` non-uniform operator.
fn non_uniform_square_model(half: f64, ops: &[([f64; 3], [f64; 3], f64, f64)]) -> String {
    let mut s = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
         FILE_NAME('non_uniform.ifc','2026-12-25T00:00:00',(''),(''),'ifc-lite','ifc-lite','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #2=IFCDIRECTION((0.,0.,1.));\n\
         #3=IFCDIRECTION((1.,0.,0.));\n\
         #4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
         #5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #6=IFCUNITASSIGNMENT((#5));\n\
         #7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#4,$);\n\
         #8=IFCPROJECT('1nonUniform00000000000',$,'Non-uniform',$,$,$,$,(#7),#6);\n\
         #30=IFCCARTESIANPOINTLIST3D((({m},{m},0.),({p},{m},0.),({p},{p},0.),({m},{p},0.)));\n\
         #31=IFCTRIANGULATEDFACESET(#30,$,.F.,((1,2,3),(1,3,4)),$);\n\
         #32=IFCSHAPEREPRESENTATION(#7,'Body','Tessellation',(#31));\n\
         #40=IFCREPRESENTATIONMAP(#4,#32);\n",
        m = -half,
        p = half,
    );
    for (idx, (a1, a2, sx, sy)) in ops.iter().enumerate() {
        let b = 100 + idx * 10;
        s.push_str(&format!(
            "#{d1}=IFCDIRECTION(({},{},{}));\n\
             #{d2}=IFCDIRECTION(({},{},{}));\n\
             #{op}=IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM(#{d1},#{d2},#1,{sx},#2,{sy},1.);\n\
             #{mi}=IFCMAPPEDITEM(#40,#{op});\n\
             #{sr}=IFCSHAPEREPRESENTATION(#7,'Body','MappedRepresentation',(#{mi}));\n\
             #{pds}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{sr}));\n\
             #{lp}=IFCLOCALPLACEMENT($,#4);\n\
             #{pr}=IFCBUILDINGELEMENTPROXY('1nonUniformCopy{pr:07}',$,'op{idx}',$,$,#{lp},#{pds},$,$);\n",
            a1[0], a1[1], a1[2],
            a2[0], a2[1], a2[2],
            d1 = b,
            d2 = b + 1,
            op = b + 2,
            mi = b + 3,
            sr = b + 4,
            pds = b + 5,
            lp = b + 6,
            pr = b + 7,
        ));
    }
    s.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    s
}

/// Two mirrored non-uniform copies whose relative f64 transform rounds to a
/// singular f32 matrix (`[[5000,-5000],[-5000,5000]]`, det = 0) must not emit
/// a singular `InstanceRecord` (#14582).
#[test]
fn a_singular_f32_relative_transform_is_not_instanced_14582() {
    let model = non_uniform_square_model(
        2e-4,
        &[
            ([1., 0., 0.], [0., 1., 0.], 1.0, 1.0),
            ([1., 1., 0.], [1., -1., 0.], 10000.0, 1.0),
            ([1., 1., 0.], [1., -1., 0.], 1.0, 10000.0),
        ],
    );
    let flat = meshes(&run_file(&model, false));
    let result = run_file(&model, true);
    for record in &result.instances {
        assert_eq!(
            ifc_lite_geometry::is_mirroring_f32(&record.transform),
            Some(false),
            "record #{} must have a clear non-mirroring f32 transform",
            record.express_id
        );
    }
    assert_eq!(expanded(&result), flat);
}

/// When the first mirrored copy squashes an axis (`R45·diag(1,-0.0001)`), a
/// second mirrored copy stretching that axis (`R45·diag(1,-10)`) has an exact
/// f32 relative matrix (`50000.5` / `-49999.5`) that amplifies the first copy's
/// f32 vertex rounding past 1.4 mm. Both instancing and baking from that
/// squashed template are unsafe, so recovery uses the original template (or
/// canonical source when the original template itself is squashed) (#14582).
#[test]
fn amplified_f32_rounding_from_second_template_recovers_from_original_14582() {
    for first_sy in [1.0_f64, 1e-4_f64] {
        let first_a1 = if first_sy == 1.0 { [1., 0., 0.] } else { [1., 1., 0.] };
        let first_a2 = if first_sy == 1.0 { [0., 1., 0.] } else { [-1., 1., 0.] };
        let model = non_uniform_square_model(
            1.0,
            &[
                (first_a1, first_a2, 1.0, first_sy),
                ([1., 1., 0.], [1., -1., 0.], 1.0, 1e-4),
                ([1., 1., 0.], [1., -1., 0.], 1.0, 10.0),
            ],
        );
        let flat = meshes(&run_file(&model, false));
        let result = run_file(&model, true);
        assert_eq!(
            expanded(&result),
            flat,
            "squashed template must not amplify f32 rounding (first_sy={first_sy})"
        );
    }
}

/// A promoted anchor baked from a squashed original (`first_sy = 1e-4` -> `#117`
/// `sy = 0.1`) carries inherited rounding (`~0.060 mm`) that a third copy (`#127`
/// `sy = 10.0`) would amplify to `1.447 mm` if forgotten (#14582).
#[test]
fn chained_amplified_f32_rounding_through_promoted_anchor_is_rejected_14582() {
    let model = non_uniform_square_model(
        1.0,
        &[
            ([1., 1., 0.], [-1., 1., 0.], 1.0, 1e-4),
            ([1., 1., 0.], [1., -1., 0.], 1.0, 0.1),
            ([1., 1., 0.], [1., -1., 0.], 1.0, 10.0),
        ],
    );
    let flat = meshes(&run_file(&model, false));
    let result = run_file(&model, true);
    assert_eq!(
        expanded(&result),
        flat,
        "promoted anchor must propagate inherited rounding from squashed original"
    );
}

/// Repeated identical large-reach placements (`half = 1`, `sx = sy = 10000`)
/// share their template instead of cloning every copy (native f32 rounding is
/// not double-charged for exact/same-linear placements) (#14582).
#[test]
fn repeated_identical_large_reach_placements_are_instanced_14582() {
    let copies = 16usize;
    let mut ops = Vec::with_capacity(copies * 2);
    for _ in 0..copies {
        ops.push(([1., 0., 0.], [0., 1., 0.], 10_000.0, 10_000.0));
    }
    for _ in 0..copies {
        ops.push(([1., 0., 0.], [0., -1., 0.], 10_000.0, 10_000.0));
    }
    let model = non_uniform_square_model(1.0, &ops);
    let flat = meshes(&run_file(&model, false));
    let result = run_file(&model, true);
    assert_eq!(result.meshes.len(), 2, "one plain + one mirrored template");
    assert_eq!(result.instances.len(), copies * 2 - 2);
    assert_eq!(expanded(&result), flat);

    // Also when preceded by a unit-scale original: the large-scale copies
    // promote one shared anchor instead of cloning each copy.
    let mut mixed = vec![([1., 0., 0.], [0., 1., 0.], 1.0, 1.0)];
    for _ in 0..copies {
        mixed.push(([1., 0., 0.], [0., 1., 0.], 10_000.0, 10_000.0));
    }
    let mixed_model = non_uniform_square_model(1.0, &mixed);
    let mixed_flat = meshes(&run_file(&mixed_model, false));
    let mixed_result = run_file(&mixed_model, true);
    assert_eq!(mixed_result.meshes.len(), 2, "unit template + one shared 10 km anchor");
    assert_eq!(mixed_result.instances.len(), copies - 1);
    assert_eq!(expanded(&mixed_result), mixed_flat);
}

/// A near-unit scale step (`1 + 2^-22`) on a large-reach copy (`sx = 20224`)
/// crosses f32 ULP boundaries (1.038 mm drift if rounded twice), so only exact
/// `0`/`±1` signed permutations may exempt native f32 rounding (#14582).
#[test]
fn near_unit_scale_step_on_large_reach_does_not_discount_f32_rounding_14582() {
    let r = 1.0 + 2.0_f64.powi(-22);
    let model = non_uniform_square_model(
        1.0,
        &[
            ([1., 0., 0.], [0., 1., 0.], 20_224.0, 1.0),
            ([1., 0., 0.], [0., -1., 0.], 20_224.0 * r, 1.0),
            ([1., 0., 0.], [0., -1., 0.], 20_224.0 * r * r, 1.0),
        ],
    );
    let flat = meshes(&run_file(&model, false));
    let result = run_file(&model, true);
    assert_eq!(
        expanded(&result),
        flat,
        "1 + 2^-22 scale step at sx=20224 must not discount native f32 rounding"
    );
}

/// A cluster of distant copies (100 km + integer offsets from a zero template)
/// shares one nearby anchor template rather than cloning one mesh per copy (#14582).
#[test]
fn distant_cluster_shares_a_nearby_anchor_instead_of_cloning_14582() {
    let mut s = String::from(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
         FILE_NAME('distant_cluster.ifc','2026-12-25T00:00:00',(''),(''),'ifc-lite','ifc-lite','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #2=IFCDIRECTION((0.,0.,1.));\n\
         #3=IFCDIRECTION((1.,0.,0.));\n\
         #4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
         #5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #6=IFCUNITASSIGNMENT((#5));\n\
         #7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#4,$);\n\
         #8=IFCPROJECT('1distantCluster0000000',$,'Cluster',$,$,$,$,(#7),#6);\n\
         #10=IFCDIRECTION((0.,1.,0.));\n\
         #20=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#3,#10,#1,1.,#2);\n\
         #30=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.)));\n\
         #31=IFCTRIANGULATEDFACESET(#30,$,.F.,((1,2,3),(1,3,4)),$);\n\
         #32=IFCSHAPEREPRESENTATION(#7,'Body','Tessellation',(#31));\n\
         #40=IFCREPRESENTATIONMAP(#4,#32);\n",
    );
    let total_distant = 64usize;
    for idx in 0..=total_distant {
        let b = 100 + idx * 10;
        let x = if idx == 0 {
            0.0
        } else {
            100_000.002 + (idx - 1) as f64
        };
        s.push_str(&format!(
            "#{mi}=IFCMAPPEDITEM(#40,#20);\n\
             #{sr}=IFCSHAPEREPRESENTATION(#7,'Body','MappedRepresentation',(#{mi}));\n\
             #{pds}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{sr}));\n\
             #{pt}=IFCCARTESIANPOINT(({x:.3},0.,0.));\n\
             #{ax}=IFCAXIS2PLACEMENT3D(#{pt},#2,#3);\n\
             #{lp}=IFCLOCALPLACEMENT($,#{ax});\n\
             #{pr}=IFCBUILDINGELEMENTPROXY('1distantCopy{pr:010}',$,'c{idx}',$,$,#{lp},#{pds},$,$);\n",
            mi = b,
            sr = b + 1,
            pds = b + 2,
            pt = b + 3,
            ax = b + 4,
            lp = b + 5,
            pr = b + 6,
        ));
    }
    s.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    let flat = meshes(&run_file(&s, false));
    let result = run_file(&s, true);
    assert_eq!(result.meshes.len(), 2, "zero template + one shared nearby anchor");
    assert_eq!(result.instances.len(), total_distant - 1);
    assert_eq!(expanded(&result), flat);
}

/// The template chosen for the side the plan's own copy is not on must not
/// depend on the order in which the threads delivered the copies.
#[test]
fn the_mirrored_template_is_the_same_on_every_run_14582() {
    let key = |r: ProcessingResult| {
        let mut ids: Vec<_> = r
            .meshes
            .iter()
            .map(|m| (m.express_id, m.indices.clone()))
            .collect();
        ids.sort();
        ids
    };
    let first = key(run(true));
    for _ in 0..8 {
        assert_eq!(key(run(true)), first);
    }
}

/// #14582 after #15423. Flat and expanded output could agree even if both
/// lost the caps of a 15,000:1 extrusion, or reversed a cap and its normals.
#[test]
fn mirrored_thin_instances_keep_both_caps_outward_14582() {
    let content = fixture().replace("#34,1.,2.)", "#34,30.,0.002)");
    let result = run_file(&content, true);
    let products = expanded(&result);
    assert_eq!(products, meshes(&run_file(&content, false)));

    // Map #42 has nine plain and nine mirrored copies, one template per side.
    let records = result.instances.iter().filter(|r| r.express_id >= 316);
    assert_eq!(records.count(), 16, "the thin copies must still instance");
    for id in (316..=486).step_by(10) {
        for (z, sign) in [(0, -1), (3000, 1)] {
            let mut twice_area = 0;
            for &[a, b, c] in &products[&id] {
                if a[2] == z && b[2] == z && c[2] == z {
                    // Oriented corners are in mm. All placements preserve +Z.
                    let cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
                    assert!(
                        sign * cross > 0,
                        "inward or collapsed cap on #{id} at {z} mm"
                    );
                    twice_area += sign * cross;
                }
            }
            assert_eq!(twice_area, 2 * 30_000 * 2, "cap on #{id} at {z} mm");
        }
    }
}

/// #14582. Stretching the rotated, compressed template would amplify its
/// rounding past 0.5 mm. The second copy must use the raw source, and the
/// third must draw from that newly finished anchor.
#[test]
fn a_source_baked_anchor_and_its_next_copy_face_outward() {
    for sign in [1., -1.] {
        let stretched = ([1., 0., 0.], [0., sign, 0.], 1., 10.);
        let ops = [([1., 1., 0.], [-1., 1., 0.], 1., 1e-4), stretched, stretched];
        let model = oriented::inward_tetrahedron(&non_uniform_square_model(1., &ops), false);
        let flat = meshes(&run_file(&model, false));
        let packed = run_file(&model, true);
        assert_eq!(packed.meshes.len(), 2);
        assert_eq!(packed.instances.len(), 1);
        let copy = &packed.instances[0];
        assert_eq!((copy.express_id, copy.template_express_id), (127, 117));
        let drawn = expanded(&packed);
        for id in [117, 127] {
            assert_eq!(drawn[&id], flat[&id], "source anchor or copy #{id}, sign {sign}");
            oriented::assert_tetrahedron_volume(&drawn[&id], 10.);
        }
    }
}
