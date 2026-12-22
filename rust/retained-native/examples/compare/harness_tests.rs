// SPDX-License-Identifier: MPL-2.0
//! #14048: the comparison harness fails closed on its own inputs (SDK-free).
use crate::{checks, hand_volumes, layer_report, options, precision, registry, report};
use ifc_lite_processing::element::retained_runtime::canonical_element_jobs;
use ifc_lite_retained_native::ShapePart;
use serde_json::json;
use std::path::{Path, PathBuf};

/// A fresh directory removed on drop, so a failing assertion leaves nothing behind.
struct Scratch(PathBuf);
impl Scratch {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!("ifc-harness-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        Self(root)
    }
}
impl Drop for Scratch {
    fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
}

#[test]
fn a_manifest_shard_cannot_take_the_committed_coverage_gate_14048() {
    assert!(options::modes(true, false, true, false, false).is_ok());
    assert!(options::modes(false, true, false, false, false).is_ok());
    // Every committed slice is pinned, so a shard's gate could only ever fail.
    assert!(options::modes(false, true, true, false, false).unwrap_err().contains("--gate needs --committed"));
}

#[test]
fn a_malformed_manifest_entry_is_an_error_not_a_skipped_model_14048() {
    let parent = Path::new("tests/models");
    let models = options::manifest_models(&json!({"files": [{"path": "a.ifc"}, {"path": "b.ifcx"}]}), parent).unwrap();
    assert_eq!(models.into_iter().collect::<Vec<_>>(), [parent.join("a.ifc")]);
    let missing = options::manifest_models(&json!({"files": [{"path": "a.ifc"}, {"sha256": "00"}]}), parent);
    assert!(missing.unwrap_err().to_string().contains("file 1 has no string path"));
    assert!(options::manifest_models(&json!({"files": [{"path": "b.ifcx"}]}), parent).is_err(), "nothing to compare");
}

/// #14048 (review): a repeated key silently replaced the first, dropping a fixture.
#[test]
fn a_manifest_with_a_repeated_key_is_rejected_14048() {
    let parent = Path::new("tests/models");
    for text in [r#"{"files":[{"path":"absent.ifc","path":"valid.ifc"}]}"#, r#"{"files":[{"path":"absent.ifc"}],"files":[{"path":"valid.ifc"}]}"#] {
        let error = options::parse_manifest(text.as_bytes(), parent).unwrap_err().to_string();
        assert!(error.contains("Duplicate key"), "{text}: {error}");
    }
    let models = options::parse_manifest(br#"{"files":[{"path":"absent.ifc"},{"path":"valid.ifc"}]}"#, parent).unwrap();
    assert_eq!(models.len(), 2);
}

/// #14048 (review): a model with no candidates matched its empty outcome set, so a
/// universe fragment naming `DATA;ENDSEC;` passed `--committed --gate`.
#[test]
fn a_model_with_nothing_to_compare_is_a_universe_mismatch_14048() {
    let project_only = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n";
    let lfs = "version https://git-lfs.github.com/spec/v1\noid sha256:00\nsize 1\n";
    let inputs: [(&str, &[u8]); 5] = [("data-only", b"DATA;ENDSEC;"), ("empty", b""), ("corrupt", &[0xff, 0xfe, 0x00, 0x13]), ("lfs", lfs.as_bytes()), ("project-only", project_only.as_bytes())];
    for (name, bytes) in inputs {
        let candidates = candidates(bytes);
        assert!(candidates.is_empty(), "{name}");
        let mut report = report::Report::default();
        report.check_universe(name, &candidates, &candidates);
        assert!(report.universe_mismatch.iter().any(|m| m.contains("no canonical product candidates")), "{name}: {:?}", report.universe_mismatch);
        assert!(report.failure(true, false).is_some(), "{name}: the gate fails");
    }
    // A model with candidates and a matching outcome is clean.
    let real = candidates(include_bytes!("../../../../tests/fixtures/synthetic-retained/f-c-extrusion.ifc"));
    assert!(!real.is_empty());
    let mut report = report::Report::default();
    report.check_universe("f-c-extrusion", &real, &real);
    assert!(report.universe_mismatch.is_empty(), "{:?}", report.universe_mismatch);
    assert!(report.failure(true, false).is_none());
}

fn candidates(bytes: &[u8]) -> std::collections::BTreeSet<u32> {
    let source = ifc_lite_core::SourceBundle::new(bytes.to_vec());
    canonical_element_jobs(&source).into_iter().map(|(id, _)| id).collect()
}

/// #14048 (review): with `IFC_LITE_REQUIRE_FIXTURES=1`, a manifest of only `absent.ifc`
/// exited 0 (complete, one skipped) and left the failure to a later summary check.
#[test]
fn a_required_absent_fixture_fails_the_run_itself_14048() {
    let mut report = report::Report::default();
    report.skipped.push("tests/models/absent.ifc: absent; run pnpm fixtures".into());
    let failure = report.failure(false, true).expect("a manifest run fails");
    assert!(failure.contains("absent.ifc"), "{failure}");
    assert!(report.failure(true, false).is_some(), "the gate already failed on it");
    assert!(report.failure(false, false).is_none(), "an opt-out local corpus run still reports only");
    report.skipped.clear();
    assert!(report.failure(true, true).is_none());
}

#[test]
fn the_committed_universe_needs_the_repository_root_14048() {
    let elsewhere = Scratch::new("universe");
    let error = options::committed_models(&elsewhere.0).unwrap_err().to_string();
    assert!(error.contains("run from the repository root"), "{error}");
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    assert!(options::committed_models(&root).unwrap().len() > options::base_models().len());
}

#[test]
fn bless_refuses_coverage_rows_its_own_reader_rejects_14048() {
    let root = Scratch::new("coverage");
    let base = root.0.join("tests/manifests/cli-retained-coverage.tsv");
    std::fs::create_dir_all(base.parent().unwrap()).unwrap();
    std::fs::write(&base, "model\tid\tstatus\tcode\n").unwrap();
    std::fs::create_dir_all(root.0.join("tests/fixtures/cli-retained/universe.d")).unwrap();
    std::fs::write(root.0.join("tests/fixtures/cli-retained/universe.d/s.txt"), "m.ifc\n").unwrap();
    let slice = root.0.join("tests/manifests/cli-retained-coverage.d/s.tsv");
    let twice = ["m.ifc\t7\tpublished\t".to_owned(), "m.ifc\t7\trefused\tincomplete".to_owned()];
    let error = registry::coverage(&root.0, &twice, true, false, &mut Vec::new()).unwrap_err().to_string();
    assert!(error.contains("duplicate coverage m.ifc:7"), "{error}");
    // The reader parses ids as integers, so `7` and `07` are one product to it as well.
    let padded = ["m.ifc\t7\tpublished\t".to_owned(), "m.ifc\t07\tpublished\t".to_owned()];
    let error = registry::coverage(&root.0, &padded, true, false, &mut Vec::new()).unwrap_err().to_string();
    assert!(error.contains("duplicate coverage m.ifc:7"), "{error}");
    assert!(!slice.exists(), "nothing unreadable was written");
    // One row per key blesses, and the result reads back as the pinned coverage.
    let once = ["m.ifc\t7\tpublished\t".to_owned()];
    registry::coverage(&root.0, &once, true, false, &mut Vec::new()).unwrap();
    let mut violations = Vec::new();
    registry::coverage(&root.0, &once, false, true, &mut violations).unwrap();
    assert!(violations.is_empty(), "{violations:?}");
}

const FIXTURE: &str = "tests/fixtures/synthetic-retained/f-f-halfspaces.ifc";

#[test]
fn hand_rows_match_however_the_fixture_path_is_spelled_14048() {
    // #14048 (review): `a/./b` and `a//b` skipped the 41 m3 authority for product 1004.
    let (dot, doubled) = ("tests/fixtures/./synthetic-retained/f-f-halfspaces.ifc", "tests/fixtures//synthetic-retained/f-f-halfspaces.ifc");
    // #14293: a relative path can still match via the normalized fallback key.
    // An absolute path with an interior dot requires a normalized suffix match.
    for spelling in [
        format!("./{FIXTURE}"),
        format!("/checkout/{FIXTURE}"),
        format!("/checkout/{dot}"),
        FIXTURE.replace('/', "\\"),
        dot.into(),
        doubled.into(),
        "tests/fixtures/x/../synthetic-retained/f-f-halfspaces.ifc".into(),
    ] {
        let mut hand = hand_volumes::HandVolumes::parse(hand_volumes::REGISTERED).unwrap();
        hand.visit(&spelling);
        assert!(hand.finish().unwrap_err().contains("1004"), "{spelling}: an unconsumed row of a compared fixture is stale");
        assert_eq!(hand.take(&spelling, 1004), Some(41.), "{spelling}");
        hand.finish().unwrap();
    }
}

#[test]
fn the_committed_universe_consumes_every_hand_row_14048() {
    let hand = hand_volumes::HandVolumes::parse(hand_volumes::REGISTERED).unwrap();
    // A corpus run never compares the fixture; the committed universe must.
    hand.finish().unwrap();
    assert!(hand.finish_committed().unwrap_err().contains("1004"));
}

#[test]
fn a_latin1_string_keeps_the_layer_inventory_14048() {
    let utf8 = include_bytes!("../../../../tests/fixtures/cli-retained/layered-wall.ifc").to_vec();
    let expected = layer_report::candidates(&utf8);
    assert!(!expected.is_empty());
    let text = String::from_utf8(utf8).unwrap();
    let (head, tail) = text.split_once("'synthetic.ifc'").unwrap();
    let latin1 = [head.as_bytes(), b"'synth\xE9tic.ifc'", tail.as_bytes()].concat();
    assert!(std::str::from_utf8(&latin1).is_err());
    assert_eq!(layer_report::candidates(&latin1), expected);
}

thread_local! { static FRAME_OVERRIDES: std::cell::RefCell<Vec<Option<bool>>> = const { std::cell::RefCell::new(Vec::new()) }; }
fn record_override(value: Option<bool>) { FRAME_OVERRIDES.with(|calls| calls.borrow_mut().push(value)); }

#[test]
fn the_local_frame_override_is_restored_when_exact_panics_14048() {
    assert_eq!(precision::with_local_frame(record_override, || 7), 7);
    let unwound = std::panic::catch_unwind(|| precision::with_local_frame(record_override, || -> u8 { panic!("exact failed") }));
    assert!(unwound.is_err());
    assert_eq!(FRAME_OVERRIDES.with(|calls| calls.borrow().clone()), [Some(true), None, Some(true), None]);
}

#[test]
fn a_negative_or_nonfinite_cap_weld_is_never_within_the_limit_14048() {
    let t = crate::tolerances::registered().unwrap();
    assert!(checks::layers::weld(0., &t, "linear").pass);
    assert!(checks::layers::weld(5e-7, &t, "linear").pass);
    for snap in [-1e-3, f64::NAN, f64::INFINITY, 1e-3] {
        assert!(!checks::layers::weld(snap, &t, "linear").pass, "{snap}");
    }
}

#[test]
#[should_panic(expected = "missing preregistered layerCapWeldMetres.linear")]
fn an_incomplete_weld_tolerance_panics_14048() {
    checks::layers::weld(0., &json!({}), "linear");
}

/// #7955 M5 synthetic: a 4 x 6 x 2 box whose half space keeps z >= 0.5.
const CLIPPED_BOX: &str = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCDIRECTION((0.,0.,1.));
#4=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,6.);#5=IFCEXTRUDEDAREASOLID(#4,#2,#3,2.);
#6=IFCCARTESIANPOINT((0.,0.,0.5));#7=IFCAXIS2PLACEMENT3D(#6,$,$);#8=IFCPLANE(#7);
#9=IFCHALFSPACESOLID(#8,.T.);#10=IFCBOOLEANRESULT(.DIFFERENCE.,#5,#9);
#11=IFCSHAPEREPRESENTATION($,'Body','CSG',(#10));#12=IFCPRODUCTDEFINITIONSHAPE($,$,(#11));
#13=IFCWALL('0000000000000000000001',$,'SYNTHETIC M5',$,$,$,#12,$,$);
ENDSEC;END-ISO-10303-21;";

/// A closed, outward box over the fixture's footprint between `z0` and `z1`.
fn slab(z0: f64, z1: f64, clipped: bool, band: Option<u16>) -> ShapePart {
    let positions = [[-2., -3.], [2., -3.], [2., 3.], [-2., 3.]].iter()
        .flat_map(|&[x, y]| [[x, y, z0], [x, y, z1]]).flatten().collect::<Vec<f64>>();
    // Corner k is vertex 2k (bottom) and 2k + 1 (top).
    let mut indices = vec![0, 4, 2, 0, 6, 4, 1, 3, 5, 1, 5, 7];
    for k in 0..4u32 {
        let (a, b) = (2 * k, 2 * ((k + 1) % 4));
        indices.extend([a, b, b + 1, a, b + 1, a + 1]);
    }
    ShapePart { layer: band.map(|index| ifc_lite_geometry::program::transactions::ShapeLayer { index, material_id: 1 }),
        capped_volume_m3: None, positions, indices, world_from_object: [1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.],
        curved: false, halfspace_clipped: clipped, revision_local_faces: vec![], normals: None, appearance: None, faces: None,
        instance_key: None, source_exact: false, surface: None }
}

fn clip_families(parts: &[ShapePart]) -> Vec<(&'static str, bool)> {
    let bundle = ifc_lite_core::SourceBundle::new(CLIPPED_BOX.as_bytes().to_vec());
    let sources = ifc_lite_processing::extract_analytic_quantity_sources(CLIPPED_BOX.as_bytes(), None);
    let clips = ifc_lite_retained_native::oracle::clips::ClipOracle::new(&bundle, &sources);
    let model = checks::ModelSource::new(CLIPPED_BOX.as_bytes(), &bundle);
    let context = checks::SourceContext { model: &model, product_id: 13, analytic: &sources, clips: &clips, hand_volume: None };
    let results = checks::clips::check_parts(parts, &context, &crate::tolerances::registered().unwrap());
    // The kept-side gate's pass, and whether each section row counts as unverified.
    results.iter().filter(|r| r.family.starts_with("clipSection") || r.family == "clipKeptSideMetres")
        .map(|r| (r.family, if r.family == "clipKeptSideMetres" { r.pass } else { crate::report::unverified::says_unverified(r.family, &results) }))
        .collect()
}

#[test]
fn a_group_wholly_on_the_kept_side_is_not_eligible_for_a_clip_14048() {
    // The plane misses the slab: the kernel's bounds skip was right, nothing is unverified.
    assert_eq!(clip_families(&[slab(0.5, 2., false, None)]), [("clipKeptSideMetres", true), ("clipSectionNotEligible", false)]);
    // The executed clip still runs M5's section gate.
    assert_eq!(clip_families(&[slab(0.5, 2., true, None)]), [("clipKeptSideMetres", true), ("clipSectionVolumeRelative", false)]);
}

#[test]
fn an_unexecuted_clip_where_one_applies_is_an_unverified_gap_14048() {
    // Crossing the plane unclipped: the kept side fails, and the section never ran.
    assert_eq!(clip_families(&[slab(0., 2., false, None)]), [("clipKeptSideMetres", false), ("clipSectionNotExecuted", true)]);
    // A band that misses the plane beside a clipped band leaves the group's section unrun.
    let bands = [slab(0.5, 1., true, Some(0)), slab(1., 2., false, Some(1))];
    assert_eq!(clip_families(&bands), [("clipKeptSideMetres", true), ("clipSectionNotExecuted", true)]);
}
