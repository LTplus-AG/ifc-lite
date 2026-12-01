// SPDX-License-Identifier: MPL-2.0
#![cfg(feature = "retained-runtime")]
mod support;
use ifc_lite_geometry::program::transactions::Requirement;
use ifc_lite_processing::element::retained_runtime::ProductOutcome;

#[test]
fn m11_0_7955_real_sdk_keeps_face_partition_and_discharged_normals() {
    let Some(outcomes) = support::native(support::BOX) else { return; };
    let mut count = 0;
    for outcome in &outcomes {
        if let ProductOutcome::Published(product) = outcome {
            count += 1;
            assert_eq!(product.obligations.0, vec![], "M4 and M11 presentation proofs publish final");
            for part in &product.parts {
                assert_eq!(part.revision_local_faces.len(), part.indices.len() / 3);
                assert!(!part.revision_local_faces.is_empty());
                assert!(part.faces.is_some() && part.instance_key.is_none());
                assert_eq!(part.normals.as_ref().unwrap().len(), part.indices.len()*3);
                assert!(part.appearance.is_some(), "M11-A resolves every part");
            }
        }
    }
    assert!(count > 0);
    println!("sdk witness executed: m11_0_faces_normals");
}

// ---- M11-A: IfcAppearance. Exact is the colour authority for committed models (same resolver,
// same keys); the synthetic fixture's expected colours are hand-authored in its generator.
use ifc_lite_core::SourceBundle;
use ifc_lite_processing::element::retained_runtime::{ModelOptions, ShapeOnlyProduct};
use std::collections::{BTreeMap, BTreeSet};

const ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
const FZK: &str = "apps/viewer/public/_fixtures/AC20-FZK-Haus.ifc";
const F_B_MAPPED: &str = "tests/fixtures/synthetic-retained/f-b-mapped.ifc";
const APPEARANCE: &str = "tests/fixtures/synthetic-retained/f-m11a-appearance.ifc";
const F_I: &str = "tests/fixtures/synthetic-retained/f-i-presentation.ifc";
#[path = "support/appearance_looks.rs"]
mod looks;
use looks::{Key, Look, Looks, Split};
/// Keys where exact's meshes and retained's parts carry the same looks in different numbers; each needs a reason.
const SPLITS: &[Split] = &[Split {
    model: "rust/geometry/tests/fixtures/issue_4560_wall_roof_polygonal_cutters.ifc",
    product: 456,
    item: None,
    reason: "type-only window: exact merges its two face sets into one mesh, retained keeps one part per set",
}];

fn repo(path: &str) -> Vec<u8> {
    std::fs::read(format!("{ROOT}/{path}")).unwrap_or_else(|e| panic!("{path}: {e}"))
}
fn retained(path: &str, ids: Option<&[u32]>) -> Option<Vec<ProductOutcome>> {
    let worker = support::worker_path()?;
    let mut all = Vec::new();
    let options = ModelOptions { ids: ids.map(|ids| ids.iter().copied().collect()), ..Default::default() };
    ifc_lite_retained_native::run_model_native(SourceBundle::new(repo(path)), std::path::Path::new(&worker), &options,
        |outcome| all.push(outcome)).unwrap();
    Some(all)
}
fn bits(rgba: [f32; 4]) -> [u32; 4] { rgba.map(f32::to_bits) }
fn exact_looks(path: &str) -> BTreeMap<Key, Looks> {
    let mut looks: BTreeMap<Key, Looks> = BTreeMap::new();
    for mesh in ifc_lite_processing::process_geometry(&repo(path)).meshes {
        looks::add(looks.entry((mesh.express_id, mesh.geometry_item_id)).or_default(), (bits(mesh.color), mesh.material_name));
    }
    looks
}
fn look(part: &ifc_lite_processing::element::retained_runtime::ShapePart) -> Look {
    let appearance = part.appearance.as_ref().expect("every published part has an appearance");
    (bits(appearance.rgba), appearance.material_name.clone())
}
/// `(model, id, published?, code)` for every committed coverage row.
fn universe() -> BTreeMap<String, Vec<(u32, bool, String)>> {
    let mut rows: BTreeMap<String, Vec<(u32, bool, String)>> = BTreeMap::new();
    let mut files = vec![format!("{ROOT}/tests/manifests/cli-retained-coverage.tsv")];
    let mut fragments: Vec<_> = std::fs::read_dir(format!("{ROOT}/tests/manifests/cli-retained-coverage.d")).unwrap()
        .map(|entry| entry.unwrap().path()).filter(|path| path.extension().is_some_and(|e| e == "tsv")).collect();
    fragments.sort();
    files.extend(fragments.into_iter().map(|p| p.to_string_lossy().into_owned()));
    for file in files {
        for line in std::fs::read_to_string(&file).unwrap().lines().filter(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with("model\t")) {
            let cells: Vec<_> = line.split('\t').collect();
            rows.entry(cells[0].to_owned()).or_default().push((cells[1].parse().unwrap(), cells[2] == "published", cells[3].to_owned()));
        }
    }
    rows
}
fn published(outcomes: &[ProductOutcome]) -> impl Iterator<Item = &ShapeOnlyProduct> {
    outcomes.iter().filter_map(|o| match o { ProductOutcome::Published(p) => Some(p), _ => None })
}
/// The M11-A gate (spec §3.1/§6), with no fallback, in both directions and over complete multisets. For every
/// `(product, geometry_item_id)` key, the looks (bitwise RGBA and material name) of the retained parts carrying it
/// are exactly the looks of the meshes exact emits under it, each counted: a key or look on one side only is a
/// violation, and so is the same look standing in for a missing one. Only a listed [`SPLITS`] key may differ in
/// how many pieces carry the same looks.
fn exact_violations(model: &str, product: &ShapeOnlyProduct, exact: &BTreeMap<Key, Looks>) -> Vec<String> {
    // M4 bands have material identities, while this gate pairs item identities.
    // Their colour/name authority is qualified separately by m4_material_appearance
    // against real exact output plus independently authored per-material styles.
    if product.parts.iter().any(|part| part.layer.is_some()) { return Vec::new(); }
    let mut ours: BTreeMap<Option<u32>, Looks> = BTreeMap::new();
    for part in &product.parts {
        let key = part.appearance.as_ref().unwrap().geometry_item_id;
        // #8291: exact splits an uncut palette into one mesh per used colour, as the retained view does.
        // A cut keeps retained's rows where exact has only the dominant entry, which is the part colour.
        match part.surface.as_ref().and_then(|s| s.palette.as_ref()).filter(|_| product.cuts == 0) {
            Some(palette) => {
                let used: BTreeSet<u32> = palette.triangles.iter().copied().collect();
                for entry in used {
                    let colour = palette.colours[entry as usize];
                    looks::add(ours.entry(key).or_default(), (colour.map(f32::to_bits), part.appearance.as_ref().unwrap().material_name.clone()));
                }
            }
            None => looks::add(ours.entry(key).or_default(), look(part)),
        }
    }
    looks::violations(model, product.product_id, &ours, exact, SPLITS)
}
#[test]
fn m11_a_every_committed_published_row_resolves_and_matches_exact_per_product_and_item() {
    if support::worker_path().is_none() { return; }
    let (mut rows, mut violations, mut styled_products) = (0usize, Vec::new(), BTreeSet::new());
    for (model, coverage) in universe() {
        let ids: Vec<u32> = coverage.iter().map(|(id, ..)| *id).collect();
        let outcomes = retained(&model, Some(&ids)).unwrap();
        let exact = exact_looks(&model);
        for (id, is_published, code) in &coverage {
            let outcome = outcomes.iter().find(|o| match o {
                ProductOutcome::Published(p) => p.product_id == *id,
                ProductOutcome::Refused { product_id, .. } => product_id == id,
            }).unwrap_or_else(|| panic!("{model} #{id}: no outcome"));
            match outcome {
                ProductOutcome::Published(product) => {
                    assert!(is_published, "{model} #{id} published but the coverage row says {code}");
                    rows += 1;
                    assert_eq!(product.obligations.0, vec![], "{model} #{id}");
                    if product.parts.iter().any(|part| part.appearance.as_ref().unwrap().style_id.is_some()) {
                        styled_products.insert((model.clone(), *id));
                    }
                    violations.extend(exact_violations(&model, product, &exact));
                }
                ProductOutcome::Refused { refusal, .. } => {
                    assert!(!is_published, "{model} #{id} refused {} but the coverage row says published", refusal.code());
                    assert_eq!(refusal.code(), code, "{model} #{id}");
                    assert_ne!(refusal.code(), "appearance_unsupported", "{model} #{id}: every committed binding has a surface");
                }
            }
        }
    }
    let expected = universe().values().flatten().filter(|(_, is_published, _)| *is_published).count();
    assert_eq!(rows, expected, "IfcAppearance resolved on every committed published row");
    assert!(rows >= 131);
    let fzk: Vec<_> = styled_products.iter().filter(|(model, _)| model == FZK).collect();
    // 14 direct styles, plus the four roof-clipped upper-floor walls (#60012,
    // #67536, #67828, #75347) whose clipping result takes its FirstOperand's style.
    assert_eq!(fzk.len(), 18, "FZK-Haus has 18 products with a direct IfcStyledItem colour: {fzk:?}");
    assert!(violations.is_empty(), "retained appearance differs from exact per (product, geometry_item_id): {violations:#?}");
    println!("sdk witness executed: m11_a_universe");
}

#[test]
fn m11_a_synthetic_fixture_meets_its_hand_authored_colours() {
    let Some(outcomes) = retained(APPEARANCE, None) else { return; };
    let oracle: serde_json::Value = serde_json::from_slice(&repo("tests/fixtures/synthetic-retained/f-m11a-appearance.oracle.json")).unwrap();
    let tolerance = serde_json::from_str::<serde_json::Value>(include_str!("../../../tests/fixtures/cli-retained/tolerances.d/m11-a.json"))
        .unwrap()["appearanceSyntheticRgbaAbsolute"].as_f64().unwrap() as f32;
    let mut failures = Vec::new();
    for expected in oracle["products"].as_array().unwrap() {
        let (role, id) = (expected["role"].as_str().unwrap(), expected["id"].as_u64().unwrap() as u32);
        let Some(product) = published(&outcomes).find(|p| p.product_id == id) else { failures.push(format!("{role} #{id}: not published")); continue; };
        let parts = expected["parts"].as_array().unwrap();
        if product.parts.len() != parts.len() { failures.push(format!("{role}: {} parts, expected {}", product.parts.len(), parts.len())); continue; }
        if product.obligations.0.contains(&Requirement::IfcAppearance) { failures.push(format!("{role}: IfcAppearance still unmet")); }
        for (part, want) in product.parts.iter().zip(parts) {
            let got = part.appearance.as_ref().unwrap();
            let rgba_ok = got.rgba.iter().zip(want["rgba"].as_array().unwrap()).all(|(g, w)| (g - w.as_f64().unwrap() as f32).abs() <= tolerance);
            if !rgba_ok { failures.push(format!("{role}: rgba {:?} vs {:?}", got.rgba, want["rgba"])); }
            if got.material_name.as_deref() != want["materialName"].as_str() { failures.push(format!("{role}: name {:?} vs {}", got.material_name, want["materialName"])); }
            if want.get("geometryItemId").is_some_and(|item| got.geometry_item_id.map(u64::from) != item.as_u64()) { failures.push(format!("{role}: item {:?} vs {}", got.geometry_item_id, want["geometryItemId"])); }
            if u64::from(got.geometry_class) != want["geometryClass"].as_u64().unwrap() { failures.push(format!("{role}: class {}", got.geometry_class)); }
        }
    }
    let typed = &oracle["typeMap"];
    match published(&outcomes).find(|p| u64::from(p.product_id) == typed["type"].as_u64().unwrap()) {
        Some(product) => {
            let got = product.parts[0].appearance.as_ref().unwrap();
            let rgba_ok = got.rgba.iter().zip(typed["rgba"].as_array().unwrap()).all(|(g, w)| (g - w.as_f64().unwrap() as f32).abs() <= tolerance);
            if !rgba_ok || u64::from(got.geometry_class) != typed["geometryClass"].as_u64().unwrap() || got.geometry_item_id.is_some() {
                failures.push(format!("g-type: {got:?}"));
            }
        }
        None => failures.push("g-type: not published".into()),
    }
    assert!(failures.is_empty(), "hand-authored appearance violations: {failures:#?}");
    // The same fixture must also agree bitwise with exact under every (product, geometry_item_id) key.
    let exact = exact_looks(APPEARANCE);
    let violations: Vec<_> = published(&outcomes).flat_map(|product| exact_violations(APPEARANCE, product, &exact)).collect();
    assert!(violations.is_empty(), "synthetic fixture differs from exact: {violations:#?}");
    println!("sdk witness executed: m11_a_synthetic");
}

#[test]
fn m11_a_shared_f_i_fixture_meets_its_hand_derived_colours() {
    // README.md of the shared fixture derives these by hand (dyadic components, exact in f32): (a) styled
    // translucent extrusion, (b) wall coloured only through its material, (c) nine occurrences of one styled map
    // (two rotated, one at 2.6e6 m), (d) host of a voided window whose reveals keep the host colour, (g) a
    // type-styled mapped product. (a), (b), (c) and (g) must publish; (d) is checked wherever it does.
    let Some(outcomes) = retained(F_I, None) else { return; };
    let tolerance = serde_json::from_str::<serde_json::Value>(include_str!("../../../tests/fixtures/cli-retained/tolerances.d/m11-a.json"))
        .unwrap()["appearanceSyntheticRgbaAbsolute"].as_f64().unwrap() as f32;
    let mut cases: Vec<(&str, u32, [f32; 4], bool)> = vec![
        ("a-styled-translucent", 110, [0.5, 0.25, 0.125, 0.7], true),
        ("b-material-only-wall", 213, [0.125, 0.75, 0.25, 1.0], true),
        ("d-arc-wall host", 425, [0.875, 0.625, 0.375, 1.0], false),
        ("d-arc-wall opening (fixed display colour)", 433, [1.0, 0.42, 0.29, 0.4], false),
        ("g-type-styled", 713, [0.625, 0.125, 0.875, 1.0], true),
    ];
    cases.extend([311, 321, 331, 341, 351, 361, 371, 381, 391].map(|id| ("c-mapped occurrence", id, [0.25, 0.5, 0.75, 1.0], true)));
    let mut failures = Vec::new();
    for (name, id, want, required) in cases {
        let Some(product) = published(&outcomes).find(|p| p.product_id == id) else {
            if required { failures.push(format!("{name} #{id}: not published")); }
            continue;
        };
        for part in &product.parts {
            let got = part.appearance.as_ref().unwrap().rgba;
            if got.iter().zip(want).any(|(g, w)| (g - w).abs() > tolerance) { failures.push(format!("{name} #{id}: {got:?} vs {want:?}")); }
        }
        if product.obligations.0.contains(&Requirement::IfcAppearance) { failures.push(format!("{name} #{id}: IfcAppearance unmet")); }
    }
    // Same resolver, same keys: RGBA and material name bitwise equal to exact per (product, geometry_item_id).
    let exact = exact_looks(F_I);
    failures.extend(published(&outcomes).flat_map(|product| exact_violations(F_I, product, &exact)));
    assert!(failures.is_empty(), "f-i appearance violations: {failures:#?}");
    println!("M11-A f-i published products: {:?}", published(&outcomes).map(|p| p.product_id).collect::<Vec<_>>());
    println!("sdk witness executed: m11_a_f_i");
}

#[test]
fn issue_8291_palette_and_texture_products_publish_their_authored_surface_never_plain_colour() {
    let Some(outcomes) = retained(F_B_MAPPED, None) else { return; };
    let palette = published(&outcomes).find(|p| p.product_id == 172).expect("#172 published");
    let surface = palette.parts[0].surface.as_ref().expect("palette surface");
    assert_eq!(surface.palette.as_ref().unwrap().triangles, [0, 1, 2, 0, 1, 2, 1, 2, 0, 2, 0, 1]);
    let textured = published(&outcomes).find(|p| p.product_id == 183).expect("#183 published");
    let surface = textured.parts[0].surface.as_ref().expect("texture surface");
    assert!(surface.texture.as_ref().unwrap().textured.iter().all(|&flag| flag));
    for product in published(&outcomes) {
        assert!(product.parts.iter().all(|part| part.appearance.is_some()));
    }
    println!("sdk witness executed: m11_t_palette_texture");
}

#[test]
fn m11_a_stage_native_browser_reference() {
    // The 18 FZK-Haus products with a direct IfcStyledItem plus the whole synthetic fixture: the
    // browser module Worker must resolve the same bits (IFCLITE_M11A_REFERENCE, staged by CI).
    let Some(fzk_all) = retained(FZK, None) else { return; };
    let fzk_ids: Vec<u32> = published(&fzk_all).filter(|p| p.parts.iter().any(|part| part.appearance.as_ref().is_some_and(|a| a.style_id.is_some())))
        .map(|p| p.product_id).collect();
    assert_eq!(fzk_ids.len(), 18);
    let synthetic = retained(APPEARANCE, None).unwrap();
    let shared = retained(F_I, None).unwrap();
    let rows = |outcomes: &[ProductOutcome], only: Option<&[u32]>| outcomes.iter().filter_map(|outcome| match outcome {
        ProductOutcome::Published(p) if only.is_none_or(|ids| ids.contains(&p.product_id)) => Some(serde_json::json!({
            "id": p.product_id, "code": "published", "parts": p.parts.iter().map(|part| { let a = part.appearance.as_ref().unwrap();
                serde_json::json!({"rgbaBits": bits(a.rgba), "materialName": a.material_name, "geometryItemId": a.geometry_item_id}) }).collect::<Vec<_>>() })),
        ProductOutcome::Refused { product_id, refusal, .. } if only.is_none() => Some(serde_json::json!({"id": product_id, "code": refusal.code(), "parts": null})),
        _ => None,
    }).collect::<Vec<_>>();
    if let Some(path) = std::env::var_os("IFCLITE_M11A_REFERENCE") {
        let document = serde_json::json!([
            {"path": APPEARANCE, "rows": rows(&synthetic, None)},
            {"path": F_I, "rows": rows(&shared, None)},
            {"path": FZK, "rows": rows(&fzk_all, Some(&fzk_ids))},
        ]);
        std::fs::write(path, serde_json::to_vec_pretty(&document).unwrap()).unwrap();
    }
    println!("sdk witness executed: m11_a_reference");
}
