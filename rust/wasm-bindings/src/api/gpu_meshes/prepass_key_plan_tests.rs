// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use super::super::global_key_plan::build_key_plan;
use super::super::global_plan::GLOBAL_INSTANCE_GATE;

/// What one run emits: `P(keys, planned)`, `J(len)` per chunk with its plan
/// indices gathered, `C(keys, planned)`.
fn run(n: u32, first_wave: usize, chunk: usize) -> (Vec<String>, Vec<u32>) {
    let jobs: Vec<Job> = (1..=n).map(|id| (id, 0, 0, IfcType::IfcWall)).collect();
    // Eight repeated shapes (ids not divisible by 3, keyed by id % 12) and one-offs.
    let key_of = |&(id, ..): &Job| Some(if id % 3 == 0 { 1_000 + u128::from(id) } else { u128::from(id % 12) });
    let (mut log, mut plan) = (Vec::new(), Vec::new());
    plan_and_emit(&jobs, key_of, &FxHashSet::default(), chunk, first_wave, 0.0, || 0.0, |e| {
        match e {
            PlanEmit::Plan { keys, planned_jobs } => log.push(format!("P({keys},{planned_jobs})")),
            PlanEmit::Jobs { jobs, affinity, plan: Some(p) } => {
                assert_eq!((affinity.len(), p.len()), (jobs.len(), jobs.len()), "columns parallel to the chunk");
                log.push(format!("J({})", jobs.len()));
                plan.extend_from_slice(p);
            }
            PlanEmit::Complete { keys, planned_jobs, .. } => log.push(format!("C({keys},{planned_jobs})")),
            PlanEmit::Jobs { plan: None, .. } => panic!("a planned chunk carries its plan"),
        }
        Ok::<(), ()>(())
    })
    .unwrap();
    (log, plan)
}

/// The documented order (`docs/api/wasm.md`): `global-key-plan` precedes the
/// first `jobs` event, with the first wave's counts; the staged plan's
/// `jobs` follow (the first wave as one chunk, later stages in chunks); the
/// final counts close it. `planIndex` is the staged plan, job for job.
#[test]
fn plan_event_precedes_the_first_jobs_and_complete_closes_the_staged_plan() {
    let (log, plan) = run(5_000, 1024, 1500);
    let ids: Vec<u32> = (1..=5_000).collect();
    let keys: Vec<Option<u128>> = ids.iter().map(|&id| Some(if id % 3 == 0 { 1_000 + u128::from(id) } else { u128::from(id % 12) })).collect();
    let staged = build_key_plan(&ids, &keys, &FxHashSet::default(), GLOBAL_INSTANCE_GATE, 1024);
    let first = build_key_plan(&ids[..1024], &keys[..1024], &FxHashSet::default(), GLOBAL_INSTANCE_GATE, usize::MAX);
    let first_planned = first.job_plan.iter().filter(|&&p| p != KEY_PLAN_NONE).count();
    let total_planned = staged.job_plan.iter().filter(|&&p| p != KEY_PLAN_NONE).count();
    // Stages 0..1024 | 1024..2048 | 2048..4096 | 4096..5000, later ones in chunks of 1500.
    let expected = [
        format!("P({},{first_planned})", first.keys),
        "J(1024)".into(), "J(1024)".into(), "J(1500)".into(), "J(548)".into(), "J(904)".into(),
        format!("C({},{total_planned})", staged.keys),
    ];
    assert_eq!(log, expected);
    assert_eq!(plan, staged.job_plan);
}

/// No jobs: the plan event still precedes completion; no `jobs` event.
#[test]
fn no_jobs_emit_the_plan_then_complete() {
    assert_eq!(run(0, 1024, 1500).0, vec!["P(0,0)".to_string(), "C(0,0)".to_string()]);
}

/// Synthetic keys: eight repeated shapes and one-offs, routed by id % 97.
struct TestKeys;

impl JobKeys for TestKeys {
    fn item_key(&mut self, &(id, ..): &Job) -> Option<u128> {
        Some(if id % 3 == 0 { 1_000 + u128::from(id) } else { u128::from(id % 12) })
    }
    fn routing_key(&mut self, &(id, ..): &Job) -> u32 {
        id % 97
    }
}

/// One emission of [`emit_jobs`]: a plan event (`keys`, `planned`), or a
/// chunk's ids, affinity and plan column (None when it has none).
#[derive(Debug, PartialEq)]
enum Emitted {
    Plan(usize, usize),
    Jobs(Vec<u32>, Vec<u32>, Option<Vec<u32>>),
    Complete(usize, usize),
}

/// Every emission of [`emit_jobs`] over `n` jobs, in order.
fn emitted(planning: KeyPlanning, n: u32) -> Vec<Emitted> {
    let jobs: Vec<Job> = (1..=n).map(|id| (id, 0, 0, IfcType::IfcWall)).collect();
    let mut log = Vec::new();
    emit_jobs(planning, &jobs, &mut TestKeys, FxHashSet::default, 25_000, 1024, 0.0, || 0.0, |e| {
        log.push(match e {
            PlanEmit::Plan { keys, planned_jobs } => Emitted::Plan(keys, planned_jobs),
            PlanEmit::Jobs { jobs, affinity, plan } => {
                Emitted::Jobs(jobs.iter().map(|&(id, ..)| id).collect(), affinity.to_vec(), plan.map(<[u32]>::to_vec))
            }
            PlanEmit::Complete { keys, planned_jobs, .. } => Emitted::Complete(keys, planned_jobs),
        });
        Ok::<(), ()>(())
    })
    .unwrap();
    log
}

/// The cap boundary: up to [`GLOBAL_KEY_PLAN_MAX_JOBS`] a requested plan
/// plans; one job more and it is capped. Unrequested is off at any size.
#[test]
fn key_planning_is_capped_one_job_past_the_cap() {
    assert_eq!(KeyPlanning::decide(true, GLOBAL_KEY_PLAN_MAX_JOBS, false), KeyPlanning::Planned);
    assert_eq!(KeyPlanning::decide(true, GLOBAL_KEY_PLAN_MAX_JOBS + 1, false), KeyPlanning::Capped);
    assert_eq!(KeyPlanning::decide(false, GLOBAL_KEY_PLAN_MAX_JOBS, false), KeyPlanning::Off);
    assert_eq!(KeyPlanning::decide(false, GLOBAL_KEY_PLAN_MAX_JOBS + 1, false), KeyPlanning::Off);
    assert_eq!(KeyPlanning::decide(true, 0, false), KeyPlanning::Planned);
    // #14634: equal records in two units are not equal shapes.
    assert_eq!(KeyPlanning::decide(true, 0, true), KeyPlanning::MixedUnits);
    assert_eq!(KeyPlanning::decide(false, 0, true), KeyPlanning::Off);
    assert_eq!(KeyPlanning::MixedUnits.skipped(), Some("mixed-units"));
}

/// Past the cap the jobs go out exactly as with key planning off: the same
/// chunks in the same order with the same affinity, no plan column and no
/// plan events. At the cap the staged plan runs.
#[test]
fn past_the_cap_emits_the_jobs_exactly_as_off() {
    let n = GLOBAL_KEY_PLAN_MAX_JOBS as u32;
    let capped = emitted(KeyPlanning::decide(true, n as usize + 1, false), n + 1);
    assert!(capped == emitted(KeyPlanning::Off, n + 1), "capped emits exactly as off");
    assert!(capped.iter().all(|e| matches!(e, Emitted::Jobs(_, _, None))), "no plan event, no plan column");
    // Off: the first wave by id in one chunk, then routing-key chunks.
    assert_eq!(capped.len(), 1 + (n as usize + 1 - 1024).div_ceil(25_000));
    let Emitted::Jobs(ids, affinity, _) = &capped[0] else { unreachable!() };
    assert!(ids.len() == 1024 && ids == affinity, "the first wave spreads by id");
    let Emitted::Jobs(ids, affinity, _) = &capped[1] else { unreachable!() };
    assert_eq!((ids[0], affinity[0]), (1025, 1025 % 97), "later chunks route by key");

    let planned = emitted(KeyPlanning::decide(true, n as usize, false), n);
    assert!(matches!(planned.first(), Some(Emitted::Plan(..))) && matches!(planned.last(), Some(Emitted::Complete(..))));
    assert!(planned[1..planned.len() - 1].iter().all(|e| matches!(e, Emitted::Jobs(_, _, Some(_)))), "every planned chunk carries its plan");
}

/// The pre-pass's keys over `content`, and a decoder for the reference path.
fn prepass_keys(content: &[u8]) -> PrepassKeys<'_> {
    let index = Arc::new(ColumnarEntityIndex::from_scan(content).expect("index"));
    PrepassKeys { content, decoder: EntityDecoder::with_arc_columnar_index(content, index), router: GeometryRouter::new() }
}

/// The decoded key of product `id`, as the pre-pass computed it before it
/// read raw records (`GeometryRouter::geometry_item_key`).
fn decoded_key(router: &GeometryRouter, decoder: &mut EntityDecoder, id: u32) -> Option<u128> {
    let entity = decoder.decode_by_id(id).ok()?;
    router.geometry_item_key(&entity, decoder)
}

/// Every pre-pass job of every geometry fixture keys as decoded, and the
/// key reads the product, its shape and its representations without
/// decoding them (nothing lands in the decoder's cache) for nearly all jobs.
#[test]
fn prepass_keys_equal_the_decoded_keys_without_decoding_on_every_fixture() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files: Vec<_> = std::fs::read_dir(root.join("../geometry/tests/fixtures"))
        .expect("fixtures dir")
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "ifc"))
        .collect();
    files.push(root.join("../../apps/viewer/public/_fixtures/AC20-FZK-Haus.ifc"));
    files.sort();
    let (mut jobs_seen, mut undecoded) = (0usize, 0usize);
    for file in &files {
        let content = std::fs::read(file).unwrap_or_else(|e| panic!("read {}: {e}", file.display()));
        let pre = crate::api::IfcAPI::new().build_prepass_once_data(&content);
        let mut keys = prepass_keys(&content);
        let (reference, mut reference_decoder) = (GeometryRouter::new(), EntityDecoder::new(&content).with_strict_reals());
        for job in pre.simple_jobs.iter().chain(&pre.complex_jobs) {
            if super::super::batch_partition::is_class_toggled(job.3.name()) {
                continue;
            }
            let key = keys.item_key(job);
            undecoded += usize::from(keys.decoder.get_cached(job.0).is_none());
            jobs_seen += 1;
            assert_eq!(key, decoded_key(&reference, &mut reference_decoder, job.0), "{}: #{}", file.display(), job.0);
        }
    }
    assert!(files.len() > 30 && jobs_seen > 100, "{} files, {jobs_seen} jobs", files.len());
    assert!(undecoded * 10 >= jobs_seen * 9, "keys read raw records: {undecoded} of {jobs_seen} jobs left undecoded");
}

/// One product (`#12`) after `records`, keyed by the pre-pass: its key, the
/// decoded key, and whether keying left the product undecoded.
fn key_one(records: &str) -> (Option<u128>, Option<u128>, bool) {
    let content = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCCARTESIANPOINT((1.,0.,0.));\n#3=IFCPOLYLINE((#1,#2));\n#4=IFCCARTESIANPOINT((2.,0.,0.));\n#5=IFCPOLYLINE((#1,#4));\n\
         #6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,$,$);\n{records}ENDSEC;\nEND-ISO-10303-21;\n"
    );
    let bytes = content.as_bytes();
    let start = content.find("#12=").expect("product record");
    let end = start + content[start..].find(";\n").expect("record end") + 1;
    let mut keys = prepass_keys(bytes);
    let key = keys.item_key(&(12, start, end, IfcType::IfcProxy));
    let mut reference = EntityDecoder::new(bytes).with_strict_reals();
    (key, decoded_key(&GeometryRouter::new(), &mut reference, 12), keys.decoder.get_cached(12).is_none())
}

/// Records the strict raw readers settle key without decoding the product;
/// the rest decode it. Either way the key is the decoded key.
#[test]
fn prepass_keys_fall_back_to_the_decoded_key() {
    let proxy = "#12=IFCPROXY('g',$,$,$,$,$,#11,.PRODUCT.,$);\n";
    let cases: &[(&str, String, bool)] = &[
        ("plain", format!("#10=IFCSHAPEREPRESENTATION(#6,'Body','Curve',(#3,#5));\n#11=IFCPRODUCTDEFINITIONSHAPE($,$,(#10));\n{proxy}"), true),
        ("two reps", format!("#10=IFCSHAPEREPRESENTATION(#6,'Body','Curve',(#5));\n#13=IFCSHAPEREPRESENTATION(#6,'Axis','Curve',(#3));\n#11=IFCPRODUCTDEFINITIONSHAPE($,$,(#10,#13));\n{proxy}"), true),
        ("empty reps", format!("#11=IFCPRODUCTDEFINITIONSHAPE($,$,());\n{proxy}"), true),
        ("comments in lists", format!("#10=IFCSHAPEREPRESENTATION(#6,'Body','Curve',(#3 /* c */ ,#5));\n#11=IFCPRODUCTDEFINITIONSHAPE($,$,(/*#7*/#10));\n{proxy}"), true),
        ("no representation", "#12=IFCPROXY('g',$,$,$,$,$,$,.PRODUCT.,$);\n".into(), true),
        ("short record", "#12=IFCPROXY('g',$,$,$,$,$);\n".into(), false),
        ("dangling shape", "#12=IFCPROXY('g',$,$,$,$,$,#99,.PRODUCT.,$);\n".into(), false),
        ("dangling rep", format!("#10=IFCSHAPEREPRESENTATION(#6,'Body','Curve',(#3));\n#11=IFCPRODUCTDEFINITIONSHAPE($,$,(#10,#98));\n{proxy}"), false),
        ("items not a list", format!("#10=IFCSHAPEREPRESENTATION(#6,'Body','Curve',$);\n#11=IFCPRODUCTDEFINITIONSHAPE($,$,(#10));\n{proxy}"), false),
        ("non-ref item", format!("#10=IFCSHAPEREPRESENTATION(#6,'Body','Curve',(#3,1.0));\n#11=IFCPRODUCTDEFINITIONSHAPE($,$,(#10));\n{proxy}"), false),
    ];
    for (name, records, raw) in cases {
        let (key, decoded, undecoded) = key_one(records);
        assert_eq!(key, decoded, "{name}: key");
        assert_eq!(undecoded, *raw, "{name}: read raw");
    }
}

// #13295: seven valid products must not gain an eighth match from a record
// rejected by the decoder, even when the offending field is outside Items.
#[test]
fn prepass_keys_reject_malformed_gate_members() {
    let records = |context: &str, items: &str, reps: &str, guid: &str| {
        format!("#10=IFCSHAPEREPRESENTATION({context},'Body','Curve',{items});\n#11=IFCPRODUCTDEFINITIONSHAPE($,$,{reps});\n#12=IFCPROXY({guid},$,$,$,$,$,#11,.PRODUCT.,$);\n")
    };
    let valid = key_one(&records("#6", "(#3)", "(#10)", "'g'")).0.unwrap();
    let ids: Vec<_> = (1..=GLOBAL_INSTANCE_GATE).collect();
    let mut keys = vec![Some(valid); ids.len()];
    let plan = |keys: &[Option<u128>]| build_key_plan(&ids, keys, &FxHashSet::default(), GLOBAL_INSTANCE_GATE, usize::MAX);
    assert_eq!(plan(&keys).keys, 1);
    for bad in [
        records("#4294967296", "(#3)", "(#10)", "'g'"),
        records("1.E400", "(#3)", "(#10)", "'g'"),
        records("#6", "(#3)(#5)", "(#10)", "'g'"),
        records("#6", "(#3)", "(#10)(#10)", "'g'"),
        records("#6", "(#3)", "(#10)", "#4294967296"),
    ] {
        let (actual, decoded, _) = key_one(&bad);
        assert_eq!(decoded, None);
        *keys.last_mut().unwrap() = actual;
        assert_eq!(plan(&keys).keys, 0, "malformed record tipped the gate: {bad}");
        assert_eq!(actual, decoded, "{bad}");
    }
}

// #13295: aggregate the bytes of ALL wrappers before parsing them. Both
// records fit separately, but a shared path over budget must use the cache.
#[test]
fn prepass_keys_bound_shared_wrapper_scans() {
    let padding = " ".repeat(700);
    let content = format!(
        "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#3=IFCCARTESIANPOINT((0.,0.));\n\
         #10=IFCSHAPEREPRESENTATION($,'Body','Curve',({padding}#3));\n\
         #11=IFCPRODUCTDEFINITIONSHAPE($,$,({padding}#10));\n\
         #12=IFCPROXY('a',$,$,$,$,$,#11,.PRODUCT.,$);\n#13=IFCPROXY('b',$,$,$,$,$,#11,.PRODUCT.,$);\nENDSEC;\nEND-ISO-10303-21;"
    );
    let mut keys = prepass_keys(content.as_bytes());
    for id in [12, 13] {
        let start = content.find(&format!("#{id}=")).unwrap();
        let end = start + content[start..].find(';').unwrap() + 1;
        let actual = keys.item_key(&(id, start, end, IfcType::IfcProxy));
        assert!(actual.is_some());
        assert_eq!(actual, decoded_key(&GeometryRouter::new(), &mut EntityDecoder::new(content.as_bytes()).with_strict_reals(), id));
        assert!(keys.decoder.get_cached(10).is_some() && keys.decoder.get_cached(11).is_some(), "shared wrappers must be cached");
    }
}

// #13748: compare a warm planner with a cold decoded router per occurrence.
// Share one failed representation, repeat items, and cross a wave boundary.
#[test]
fn prepass_keys_shared_shapes_preserve_eligibility_and_multiplicity() {
    use super::super::global_key_plan::KEY_PLAN_NONE;
    use std::fmt::Write;

    let mut data = format!(
        "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=IFCCARTESIANPOINT((1.,0.));\n\
         #2=IFCSHAPEREPRESENTATION($,'Body','Curve',(#1));\n\
         #3=IFCSHAPEREPRESENTATION(1.E400,'Body','Curve',({}#1));\n\
         #4=IFCPRODUCTDEFINITIONSHAPE($,$,(#2,#3));\n\
         #5=IFCPRODUCTDEFINITIONSHAPE($,$,(#2,#2));\n", " ".repeat(1200));
    let ids: Vec<_> = (10..50).collect();
    for &id in &ids {
        let shape = if id % 2 == 0 { 4 } else { 5 };
        let guid = if id == 36 { "#4294967296" } else { "'g'" };
        writeln!(data, "#{id}=IFCPROXY({guid},$,$,$,$,$,#{shape},.PRODUCT.,$);").unwrap();
    }
    data.push_str("ENDSEC;\nEND-ISO-10303-21;");
    let mut keys = prepass_keys(data.as_bytes());
    let mut reference = EntityDecoder::new(&data).with_strict_reals();
    let mut actual = Vec::new();
    let mut expected = Vec::new();
    for &id in &ids {
        let class = if id == 34 { IfcType::IfcSpace } else { IfcType::IfcProxy };
        actual.push(keys.item_key(&(id, 0, 0, class)));
        expected.push(if id == 34 { None } else { decoded_key(&GeometryRouter::new(), &mut reference, id) });
    }
    assert_eq!(actual, expected);
    assert_ne!(actual[0], actual[1], "repeated representation counts twice");
    let voided = FxHashSet::from_iter([32]);
    for first in [20, usize::MAX] {
        let plan = build_key_plan(&ids, &actual, &voided, GLOBAL_INSTANCE_GATE, first);
        assert_eq!(plan, build_key_plan(&ids, &expected, &voided, GLOBAL_INSTANCE_GATE, first));
        assert_eq!(plan.keys, 2);
        for id in [32, 34, 36] {
            assert_eq!(plan.job_plan[id - 10], KEY_PLAN_NONE);
        }
    }
}
