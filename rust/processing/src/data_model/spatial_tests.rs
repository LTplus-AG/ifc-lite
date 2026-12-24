// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Storey-elevation extraction tests (issue #1841, ratchet-exempt sibling).
//!
//! The server used to read `get_float(8)` and fall back to `get_float(7)` for
//! `IfcBuildingStorey.Elevation`. Slot 8 is `CompositionType` (an enum) and slot
//! 7 is `LongName` (a string), so neither yields a float: every storey reported
//! no elevation and the viewer displayed 0, while the wasm/parser path read the
//! correct slot 9. These pin the slot and the ObjectPlacement fallback.

use super::*;
use ifc_lite_core::EntityDecoder;

/// Millimetre-unit model. `#10` has an explicit Elevation; `#20` has a null
/// Elevation and must fall back to its ObjectPlacement Z; `#30` has neither.
/// Every storey carries a populated LongName and CompositionType — the two
/// slots the old code mistakenly read.
const STOREYS_IFC: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('issue-1841 storey elevation fixture'),'2;1');
FILE_NAME('storeys.ifc','2026-07-23T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#10=IFCBUILDINGSTOREY('Storey000000000000001',$,'Level 1',$,$,#11,$,'Ground floor',.ELEMENT.,3000.);
#11=IFCLOCALPLACEMENT($,#12);
#12=IFCAXIS2PLACEMENT3D(#13,$,$);
#13=IFCCARTESIANPOINT((0.,0.,9999.));
#20=IFCBUILDINGSTOREY('Storey000000000000002',$,'Level 2',$,$,#21,$,'First floor',.ELEMENT.,$);
#21=IFCLOCALPLACEMENT($,#22);
#22=IFCAXIS2PLACEMENT3D(#23,$,$);
#23=IFCCARTESIANPOINT((0.,0.,6500.));
#30=IFCBUILDINGSTOREY('Storey000000000000003',$,'Level 3',$,$,$,$,'Second floor',.ELEMENT.,$);
#40=IFCBUILDING('Building00000000000001',$,'B',$,$,$,$,'Main',.ELEMENT.,$,$,$);
ENDSEC;
END-ISO-10303-21;
"#;

/// Millimetres -> metres, matching how the caller passes `length_unit_scale`.
const MM_TO_M: f64 = 0.001;

#[test]
fn reads_elevation_from_the_correct_attribute_slot() {
    let mut decoder = EntityDecoder::new(STOREYS_IFC.as_bytes());
    let elevation = extract_elevation_if_storey("IFCBUILDINGSTOREY", 10, &mut decoder, MM_TO_M);
    // 3000mm -> 3m. The old code read CompositionType / LongName and got None.
    assert_eq!(elevation, Some(3.0));
}

/// A null Elevation must fall back to the storey's own ObjectPlacement Z, the
/// same rule `SpatialHierarchyBuilder.extractPlacementElevation` applies (#1289).
#[test]
fn falls_back_to_object_placement_z_when_elevation_is_null() {
    let mut decoder = EntityDecoder::new(STOREYS_IFC.as_bytes());
    let elevation = extract_elevation_if_storey("IFCBUILDINGSTOREY", 20, &mut decoder, MM_TO_M);
    assert_eq!(elevation, Some(6.5));
}

/// The explicit Elevation wins over the placement Z — `#10` carries both, and
/// they deliberately disagree.
#[test]
fn explicit_elevation_takes_precedence_over_the_placement_fallback() {
    let mut decoder = EntityDecoder::new(STOREYS_IFC.as_bytes());
    let elevation = extract_elevation_if_storey("IFCBUILDINGSTOREY", 10, &mut decoder, MM_TO_M);
    assert_eq!(elevation, Some(3.0), "placement Z 9999mm must not win");
}

/// No Elevation and no ObjectPlacement: report nothing rather than inventing a
/// value from an adjacent attribute.
#[test]
fn returns_none_when_neither_elevation_nor_placement_resolves() {
    let mut decoder = EntityDecoder::new(STOREYS_IFC.as_bytes());
    let elevation = extract_elevation_if_storey("IFCBUILDINGSTOREY", 30, &mut decoder, MM_TO_M);
    assert_eq!(elevation, None);
}

/// LongName and CompositionType are populated on every storey in the fixture;
/// neither may leak into the elevation. This is the exact regression: the old
/// code read slot 8 then slot 7.
#[test]
fn never_reads_long_name_or_composition_type_as_elevation() {
    let mut decoder = EntityDecoder::new(STOREYS_IFC.as_bytes());
    let entity = decoder.decode_by_id(30).expect("storey decodes");
    assert!(
        entity.get_float(7).is_none(),
        "LongName must not parse as a float"
    );
    assert!(
        entity.get_float(8).is_none(),
        "CompositionType must not parse as a float"
    );
}

#[test]
fn ignores_entities_that_are_not_storeys() {
    let mut decoder = EntityDecoder::new(STOREYS_IFC.as_bytes());
    assert_eq!(
        extract_elevation_if_storey("IFCBUILDING", 40, &mut decoder, MM_TO_M),
        None
    );
}

/// The type-name check is case-insensitive; callers pass whatever the index
/// recorded.
#[test]
fn matches_the_storey_type_name_case_insensitively() {
    let mut decoder = EntityDecoder::new(STOREYS_IFC.as_bytes());
    assert_eq!(
        extract_elevation_if_storey("IfcBuildingStorey", 10, &mut decoder, MM_TO_M),
        Some(3.0)
    );
}

/// Metre-unit models must not be rescaled.
#[test]
fn applies_the_length_unit_scale() {
    let mut decoder = EntityDecoder::new(STOREYS_IFC.as_bytes());
    assert_eq!(
        extract_elevation_if_storey("IFCBUILDINGSTOREY", 10, &mut decoder, 1.0),
        Some(3000.0)
    );
}

struct SubprocessRun {
    status: std::process::ExitStatus,
    stdout: String,
    stderr: String,
    timed_out: bool,
}

fn run_test_subprocess(
    test_name: &str,
    env_var: &str,
    timeout: std::time::Duration,
) -> SubprocessRun {
    let exe = std::env::current_exe().expect("current test exe");
    let mut child = std::process::Command::new(exe)
        .args([test_name, "--exact", "--nocapture"])
        .env(env_var, "1")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .expect("failed to spawn child test process");

    let mut stdout_pipe = child.stdout.take().expect("child stdout pipe");
    let mut stderr_pipe = child.stderr.take().expect("child stderr pipe");
    let stdout_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = std::io::Read::read_to_end(&mut stdout_pipe, &mut buf);
        String::from_utf8_lossy(&buf).into_owned()
    });
    let stderr_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = std::io::Read::read_to_end(&mut stderr_pipe, &mut buf);
        String::from_utf8_lossy(&buf).into_owned()
    });

    let deadline = std::time::Instant::now() + timeout;
    let mut timed_out = false;
    let status = loop {
        if let Some(status) = child.try_wait().expect("poll child") {
            break status;
        }
        if std::time::Instant::now() >= deadline {
            timed_out = true;
            let _ = child.kill();
            break child.wait().expect("reap timed-out child");
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    };

    let stdout = stdout_reader.join().expect("join stdout reader");
    let stderr = stderr_reader.join().expect("join stderr reader");
    SubprocessRun {
        status,
        stdout,
        stderr,
        timed_out,
    }
}

fn verify_child_completed(run: &SubprocessRun, completed_marker: &str) -> Result<(), String> {
    if run.timed_out {
        return Err(format!(
            "child test process timed out\n--- child stdout ---\n{}\n--- child stderr ---\n{}",
            run.stdout, run.stderr
        ));
    }
    if !run.status.success() {
        return Err(format!(
            "child exited unsuccessfully: {:?}\n--- child stdout ---\n{}\n--- child stderr ---\n{}",
            run.status, run.stdout, run.stderr
        ));
    }
    if !run.stdout.contains("running 1 test") {
        return Err(format!(
            "stale test filter: child did not run 1 test\n--- child stdout ---\n{}\n--- child stderr ---\n{}",
            run.stdout, run.stderr
        ));
    }
    if !run.stderr.contains(completed_marker) {
        return Err(format!(
            "child did not emit completion marker {:?}\n--- child stdout ---\n{}\n--- child stderr ---\n{}",
            completed_marker, run.stdout, run.stderr
        ));
    }
    Ok(())
}

/// Direct unit test of `build_spatial_nodes_recursive` itself, independent of
/// how `spatial_children_map` gets built: entity #2 lists #3 as a child and
/// entity #3 lists #2 right back - a hand-built cycle, the same shape
/// `{A: [B], B: [A]}` the reported repro (Storey A aggregates Storey B, Storey
/// B "contains" Storey A) produces. Before the visited-set/depth guard, this
/// recurses without bound; since the server crate builds with `panic =
/// 'abort'`, that is a stack overflow that SIGABRTs the whole process, not a
/// catchable panic. A normal `#[test]` can't observe that (it would kill the
/// test runner too), so this spawns the reproduction - on a small dedicated
/// thread stack, so it overflows fast rather than eating gigabytes first - in
/// a fresh child process and asserts the child runs the repro branch to
/// completion within a bounded timeout and preserves reciprocal links.
#[test]
fn build_spatial_nodes_recursive_does_not_abort_on_a_cyclic_children_map() {
    const REPRO_ENV_VAR: &str = "IFC_LITE_SPATIAL_NODE_CYCLE_REPRO";
    const COMPLETED: &str = "verified spatial cycle #2 -> #3 -> #2";
    // libtest omits the crate name. A stale filter exits successfully with zero tests.
    const TEST_NAME: &str = "data_model::spatial::spatial_tests::build_spatial_nodes_recursive_does_not_abort_on_a_cyclic_children_map";

    if std::env::var(REPRO_ENV_VAR).is_ok() {
        let handle = std::thread::Builder::new()
            .stack_size(256 * 1024)
            .spawn(|| {
                let entity_a = EntityMetadata {
                    entity_id: 2,
                    type_name: "IFCBUILDING".to_string(),
                    global_id: None,
                    name: Some("A".to_string()),
                    description: None,
                    object_type: None,
                    tag: None,
                    predefined_type: None,
                    has_geometry: false,
                };
                let entity_b = EntityMetadata {
                    entity_id: 3,
                    type_name: "IFCBUILDING".to_string(),
                    global_id: None,
                    name: Some("B".to_string()),
                    description: None,
                    object_type: None,
                    tag: None,
                    predefined_type: None,
                    has_geometry: false,
                };
                let mut entity_map: FxHashMap<u32, &EntityMetadata> = FxHashMap::default();
                entity_map.insert(2, &entity_a);
                entity_map.insert(3, &entity_b);

                let mut spatial_children_map: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
                spatial_children_map.insert(2, vec![3]);
                spatial_children_map.insert(3, vec![2]);
                let element_containment_map: FxHashMap<u32, Vec<u32>> = FxHashMap::default();

                let mut decoder = EntityDecoder::new(
                    b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n",
                );
                let mut nodes_map: FxHashMap<u32, SpatialNode> = FxHashMap::default();
                let mut visited: FxHashSet<u32> = FxHashSet::default();

                build_spatial_nodes_recursive(
                    2,
                    0,
                    0,
                    "",
                    &spatial_children_map,
                    &element_containment_map,
                    &entity_map,
                    &mut decoder,
                    &mut nodes_map,
                    &mut visited,
                    LengthScales { first: 1.0, projects: None },
                );
                assert_eq!(nodes_map.len(), 2);
                assert_eq!((nodes_map[&2].parent_id, nodes_map[&2].level), (0, 0));
                assert_eq!(nodes_map[&2].children_ids, [3]);
                assert_eq!((nodes_map[&3].parent_id, nodes_map[&3].level), (2, 1));
                assert!(
                    nodes_map[&3].children_ids.is_empty(),
                    "cycle back-edge #3 -> #2 must not stay in #3.children_ids: {:?}",
                    nodes_map[&3].children_ids
                );
                let node_refs: Vec<&SpatialNode> = nodes_map.values().collect();
                let violations = spatial_hierarchy_consistency_violations(&node_refs);
                assert!(
                    violations.is_empty(),
                    "cyclic walk must keep reciprocal parent/child links: {violations:?}"
                );
            })
            .expect("failed to spawn repro thread");
        handle.join().expect("repro thread panicked/aborted");
        eprintln!("{COMPLETED}");
        return;
    }

    let run = run_test_subprocess(TEST_NAME, REPRO_ENV_VAR, std::time::Duration::from_secs(30));
    if let Err(err) = verify_child_completed(&run, COMPLETED) {
        panic!(
            "a hand-built cyclic spatial_children_map ({{2: [3], 3: [2]}}) must \
             finish and verify reciprocal links in the child process:\n{err}"
        );
    }
}

#[test]
fn cycle_repro_subprocess_verifier_rejects_stale_test_filter() {
    const STALE_TEST_NAME: &str = "services::data_model::spatial::spatial_tests::build_spatial_nodes_recursive_does_not_abort_on_a_cyclic_children_map";
    const COMPLETED: &str = "verified spatial cycle #2 -> #3 -> #2";

    let run = run_test_subprocess(
        STALE_TEST_NAME,
        "IFC_LITE_SPATIAL_NODE_CYCLE_REPRO",
        std::time::Duration::from_secs(10),
    );
    assert!(!run.timed_out, "stale filter check should exit immediately");
    assert!(
        run.status.success() && run.stdout.contains("running 0 tests"),
        "libtest exits 0 with 0 tests on a stale filter; stdout:\n{}",
        run.stdout
    );
    let err = verify_child_completed(&run, COMPLETED)
        .expect_err("stale filter running 0 tests must fail verification");
    assert!(
        err.contains("stale test filter"),
        "expected stale filter diagnostic, got:\n{err}"
    );
}

#[test]
fn cycle_repro_subprocess_enforces_bounded_timeout() {
    const TIMEOUT_ENV_VAR: &str = "IFC_LITE_SPATIAL_CYCLE_TIMEOUT_PROBE";
    const TEST_NAME: &str =
        "data_model::spatial::spatial_tests::cycle_repro_subprocess_enforces_bounded_timeout";

    if std::env::var(TIMEOUT_ENV_VAR).is_ok() {
        std::thread::sleep(std::time::Duration::from_secs(30));
        return;
    }

    let started = std::time::Instant::now();
    let run = run_test_subprocess(
        TEST_NAME,
        TIMEOUT_ENV_VAR,
        std::time::Duration::from_millis(200),
    );
    let elapsed = started.elapsed();

    assert!(run.timed_out, "stalled child must trigger bounded timeout");
    assert!(
        elapsed < std::time::Duration::from_secs(15),
        "bounded timeout must kill stalled child promptly (elapsed {elapsed:?})"
    );
    let err = verify_child_completed(&run, "never-emitted")
        .expect_err("timed-out child must fail verification");
    assert!(
        err.contains("timed out"),
        "expected timeout diagnostic, got:\n{err}"
    );
}

fn minimal_spatial_entity(entity_id: u32, type_name: &str, name: &str) -> EntityMetadata {
    EntityMetadata {
        entity_id,
        type_name: type_name.to_string(),
        global_id: None,
        name: Some(name.to_string()),
        description: None,
        object_type: None,
        tag: None,
        predefined_type: None,
        has_geometry: false,
    }
}

#[test]
fn build_spatial_nodes_recursive_dedups_repeated_children_and_preserves_first_order() {
    let project = minimal_spatial_entity(1, "IFCPROJECT", "Project");
    let building_a = minimal_spatial_entity(2, "IFCBUILDING", "A");
    let building_b = minimal_spatial_entity(3, "IFCBUILDING", "B");
    let mut entity_map: FxHashMap<u32, &EntityMetadata> = FxHashMap::default();
    entity_map.insert(1, &project);
    entity_map.insert(2, &building_a);
    entity_map.insert(3, &building_b);

    let mut spatial_children_map: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    spatial_children_map.insert(1, vec![3, 2, 3, 999]);
    let element_containment_map: FxHashMap<u32, Vec<u32>> = FxHashMap::default();

    let mut decoder = EntityDecoder::new(
        b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n",
    );
    let mut nodes_map: FxHashMap<u32, SpatialNode> = FxHashMap::default();
    let mut visited: FxHashSet<u32> = FxHashSet::default();

    build_spatial_nodes_recursive(
        1,
        0,
        0,
        "",
        &spatial_children_map,
        &element_containment_map,
        &entity_map,
        &mut decoder,
        &mut nodes_map,
        &mut visited,
        LengthScales { first: 1.0, projects: None },
    );
    // A second call on the already-visited root must be a no-op.
    build_spatial_nodes_recursive(
        1,
        99,
        5,
        "stale",
        &spatial_children_map,
        &element_containment_map,
        &entity_map,
        &mut decoder,
        &mut nodes_map,
        &mut visited,
        LengthScales { first: 1.0, projects: None },
    );
    assert_eq!(nodes_map.len(), 3);
    assert_eq!((nodes_map[&1].parent_id, nodes_map[&1].level), (0, 0));
    assert_eq!(nodes_map[&1].children_ids, [3, 2]);
    assert_eq!((nodes_map[&3].parent_id, nodes_map[&3].level), (1, 1));
    assert_eq!((nodes_map[&2].parent_id, nodes_map[&2].level), (1, 1));
    assert!(!nodes_map.contains_key(&999));
    let node_refs: Vec<&SpatialNode> = nodes_map.values().collect();
    assert_eq!(spatial_hierarchy_consistency_violations(&node_refs), Vec::<String>::new());
}

#[test]
fn depth_cap_chain_completes_on_256kib_stack_and_trims_at_depth_100() {
    const DEPTH_ENV_VAR: &str = "IFC_LITE_SPATIAL_DEPTH_100_REPRO";
    const COMPLETED: &str = "verified spatial depth-100 chain on 256KiB stack";
    const TEST_NAME: &str =
        "data_model::spatial::spatial_tests::depth_cap_chain_completes_on_256kib_stack_and_trims_at_depth_100";

    if std::env::var(DEPTH_ENV_VAR).is_ok() {
        let handle = std::thread::Builder::new()
            .stack_size(256 * 1024)
            .spawn(|| {
                let chain_len = u32::from(spatial_tree::MAX_SPATIAL_TREE_DEPTH) + 6;
                let entities: Vec<EntityMetadata> = (1..=chain_len)
                    .map(|id| {
                        let ty = if id == 1 { "IFCPROJECT" } else { "IFCBUILDINGSTOREY" };
                        minimal_spatial_entity(id, ty, &format!("N{id}"))
                    })
                    .collect();
                let entity_map: FxHashMap<u32, &EntityMetadata> =
                    entities.iter().map(|e| (e.entity_id, e)).collect();
                let mut spatial_children_map: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
                for id in 1..chain_len {
                    spatial_children_map.insert(id, vec![id + 1]);
                }
                let element_containment_map: FxHashMap<u32, Vec<u32>> = FxHashMap::default();

                let mut decoder = EntityDecoder::new(
                    b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n",
                );
                let mut nodes_map: FxHashMap<u32, SpatialNode> = FxHashMap::default();
                let mut visited: FxHashSet<u32> = FxHashSet::default();

                build_spatial_nodes_recursive(
                    1,
                    0,
                    0,
                    "",
                    &spatial_children_map,
                    &element_containment_map,
                    &entity_map,
                    &mut decoder,
                    &mut nodes_map,
                    &mut visited,
                    LengthScales { first: 1.0, projects: None },
                );

                let last_kept_id = u32::from(spatial_tree::MAX_SPATIAL_TREE_DEPTH) + 1;
                let first_dropped_id = last_kept_id + 1;
                assert_eq!(nodes_map.len(), last_kept_id as usize);
                assert_eq!(nodes_map[&last_kept_id].level, spatial_tree::MAX_SPATIAL_TREE_DEPTH);
                assert!(nodes_map[&last_kept_id].children_ids.is_empty());
                assert!(!nodes_map.contains_key(&first_dropped_id));
                assert!(
                    visited.contains(&first_dropped_id),
                    "depth-capped node must remain in visited so rescue_orphans skips it"
                );
                let node_refs: Vec<&SpatialNode> = nodes_map.values().collect();
                let violations = spatial_hierarchy_consistency_violations(&node_refs);
                assert!(violations.is_empty(), "depth-capped tree must be consistent: {violations:?}");
            })
            .expect("failed to spawn depth-100 thread");
        handle.join().expect("depth-100 thread panicked/aborted");
        eprintln!("{COMPLETED}");
        return;
    }

    let run = run_test_subprocess(TEST_NAME, DEPTH_ENV_VAR, std::time::Duration::from_secs(30));
    if let Err(err) = verify_child_completed(&run, COMPLETED) {
        panic!("depth-100 chain on a 256KiB stack must complete cleanly:\n{err}");
    }
}
