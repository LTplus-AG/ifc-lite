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

#[test]
fn expanded_mirrored_copies_equal_their_flat_meshes_14582() {
    let flat = meshes(&run(false));
    assert_eq!(flat.len(), 39, "3 + 18 + 18 copies");

    let result = run(true);
    let mut expanded = meshes(&result);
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
    assert_eq!(expanded, flat);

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
