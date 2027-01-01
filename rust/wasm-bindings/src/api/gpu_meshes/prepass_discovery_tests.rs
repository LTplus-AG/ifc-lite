// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Tests for `prepass_discovery`, split out of it for the module-size ratchet.
//!
//! The rule there is shrink or split by default -- a raise is possible on both
//! sides (see `module_size_ratchet.rs`, which records one reaching main and
//! being undone, #2658), it is just not the move here -- and a `_tests.rs`
//! file is exempt by the gate's own `is_exempt`. Same move as
//! `styling/prepass_issue_3187_tests.rs`.
use super::*;

// #1910 follow-up (Greptile-flagged displaced-path gap): the serial scan
// loop in `prepass.rs` and the streaming processor both grew an
// instance-level exception so a spatial container (`IfcBuildingStorey`
// et al.) that exceptionally carries a non-null Representation is still
// scheduled as a geometry job. The SHARDED/column-discovery path here
// reads a separate, precomputed class byte
// (`ifc_lite_processing::classify_type_name_with_content`) instead of
// re-deriving anything from the type name, so it needed the identical
// exception applied at classification time or this exact file would
// still render nothing in a worker-sharded (browser) load even after the
// serial-path fix. This test exercises the real column-discovery walk
// (`discover_from_columns`), not just the classifier, so it fails if
// either half of the pipeline regresses.
//
// Uses the `IfcBuildingStorey` fixture, not the `IfcBuilding` one:
// #1969 (merged on `main` after this test was first written) exempts
// `IfcBuilding` from `is_non_geometric_spatial` class-wide, so
// `has_geometry_by_name("IFCBUILDING")` is now unconditionally `true`
// and the building's class byte would carry the geometry-job flag via
// the ordinary by-name classification regardless of whether the
// instance-level exception this test exists to cover works at all.
// `IfcBuildingStorey` stays blocked by name, so reaching its job here
// can only happen through the exception branch actually firing.
const FIXTURE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../geometry/tests/fixtures/issue_1910_storey_shell_geometry.ifc"
);

fn read_fixture() -> String {
    std::fs::read_to_string(FIXTURE).expect("issue_1910 storey fixture must be present")
}

#[test]
fn c4_6b_flagged_named_classes_do_not_change_discovery() {
    let mut content = LEGACY_JOB_FIXTURE.to_owned();
    let end = content.rfind("ENDSEC;").expect("DATA terminator");
    content.insert_str(end, "#31=IFCSTYLEDITEM($,(#4),$);\n");
    let bytes = content.as_bytes();
    let scan = ifc_lite_processing::scan_shard_result(bytes, 0, bytes.len(), true);
    let records = scan.records;
    let classes = scan.classes.expect("classified scan");
    let ids: Vec<u32> = records.iter().map(|&(id, _, _)| id).collect();
    let starts: Vec<u32> = records.iter().map(|&(_, s, _)| s as u32).collect();
    let lengths: Vec<u32> = records.iter().map(|&(_, s, e)| (e - s) as u32).collect();
    let disabled = rustc_hash::FxHashSet::default();
    let plain = discover_from_columns(bytes, &ids, &starts, &lengths, &classes, &disabled);
    let flagged: Vec<u8> = classes.iter().map(|&class| {
        if class & ifc_lite_processing::PREPASS_CLASS_CODE_MASK != 0 {
            class | ifc_lite_processing::PREPASS_CLASS_FLAG_GEOMETRY_JOB
                | ifc_lite_processing::PREPASS_CLASS_FLAG_TYPE_CANDIDATE
        } else {
            class
        }
    }).collect();
    let marked = discover_from_columns(bytes, &ids, &starts, &lengths, &flagged, &disabled);
    assert!(!plain.buffered_jobs.is_empty());
    assert_eq!(marked.buffered_jobs, plain.buffered_jobs);
    assert_eq!(marked.total_jobs, plain.total_jobs);
    assert_eq!(marked.project_id, plain.project_id);
    assert_eq!(marked.site_position, plain.site_position);
    assert_eq!(format!("{:?}", marked.prepass_spans), format!("{:?}", plain.prepass_spans));
    assert_eq!(marked.mapped_item_spans, plain.mapped_item_spans);
    assert_eq!(marked.type_candidate_spans, plain.type_candidate_spans);
    assert_eq!(marked.has_layer_set, plain.has_layer_set);
}

#[test]
fn sharded_column_discovery_schedules_storey_geometry_job() {
    let mut content = read_fixture();
    // #1910 review follow-up: the fixture only ever proved a storey
    // WITH a non-null Representation gets a geometry job. Inject a
    // second storey with a null Representation (attribute index 6,
    // verified against #40's positional layout above) so a mutation
    // that flagged every storey unconditionally would fail this test.
    // Not editing the shared fixture file itself -- it has four
    // consumers and this second entity is only relevant here.
    let injected =
        "#42=IFCBUILDINGSTOREY('7777777777777777770108',$,'Level 2',$,$,#18,$,$,.ELEMENT.,0.);\n";
    // `rfind`, not `find`: the fixture has two `ENDSEC;` markers (one
    // closing HEADER, one closing DATA) -- the injected entity must
    // land inside the DATA section, right before its `ENDSEC;`.
    let endsec_pos = content.rfind("ENDSEC;").expect("fixture must have an ENDSEC;");
    content.insert_str(endsec_pos, injected);
    let bytes = content.as_bytes();

    assert!(
        !ifc_lite_core::has_geometry_by_name("IFCBUILDINGSTOREY"),
        "sanity: IFCBUILDINGSTOREY must stay excluded from has_geometry_by_name -- \
         otherwise this test would pass via the ordinary by-name classification and \
         stop proving the instance-level exception fires"
    );

    // Stage 1: shard-scan + classify, exactly as `scan_entity_index_shard`
    // does before handing the columns to the host.
    let scan = ifc_lite_processing::scan_shard_result(bytes, 0, bytes.len(), true);
    let records = scan.records;
    let classes = scan.classes.expect("classified scan");
    let handoff = scan.handoff;
    assert!(handoff.is_none(), "single shard must cover the whole fixture");

    let ids: Vec<u32> = records.iter().map(|&(id, _, _)| id).collect();
    let starts: Vec<u32> = records.iter().map(|&(_, s, _)| s as u32).collect();
    let lengths: Vec<u32> = records.iter().map(|&(_, s, e)| (e - s) as u32).collect();

    // Locate the two storeys separately, by GlobalId, not by keyword
    // alone -- both entities are IFCBUILDINGSTOREY.
    let find_storey_idx = |global_id: &str| {
        records
            .iter()
            .position(|&(_, s, e)| {
                keyword_at(bytes, s, e) == "IFCBUILDINGSTOREY"
                    && bytes[s..e].windows(global_id.len()).any(|w| w == global_id.as_bytes())
            })
            .unwrap_or_else(|| panic!("fixture must contain a storey with GlobalId {global_id}"))
    };
    let with_repr_idx = find_storey_idx("7777777777777777770103");
    let without_repr_idx = find_storey_idx("7777777777777777770108");

    // Sanity: the storey entity's class byte must carry the geometry-job
    // flag (this is what a regression in `classify_type_name_with_content`
    // or its `scan_shard_classified` wiring would break).
    assert!(
        classes[with_repr_idx] & ifc_lite_processing::PREPASS_CLASS_FLAG_GEOMETRY_JOB != 0,
        "IFCBUILDINGSTOREY's shard class byte must carry the geometry-job flag \
         when its Representation is non-null (#1910)"
    );
    assert!(
        classes[without_repr_idx] & ifc_lite_processing::PREPASS_CLASS_FLAG_GEOMETRY_JOB == 0,
        "an IFCBUILDINGSTOREY with a null Representation must NOT carry the \
         geometry-job flag (#1910 negative case)"
    );

    // Stage 2: the actual column-discovery walk the sharded browser path
    // runs (`buildPrePassStreamingSharded` -> `discover_from_columns`).
    let disabled = rustc_hash::FxHashSet::default();
    let discovery = discover_from_columns(bytes, &ids, &starts, &lengths, &classes, &disabled);

    let with_repr_id = records[with_repr_idx].0;
    let without_repr_id = records[without_repr_idx].0;
    assert!(
        discovery
            .buffered_jobs
            .iter()
            .any(|&(id, _, _, _)| id == with_repr_id),
        "sharded column discovery must emit a geometry job for the \
         storey whose only geometry hangs off IFCBUILDINGSTOREY (#1910); \
         buffered_jobs = {:?}",
        discovery.buffered_jobs
    );
    assert!(
        discovery
            .buffered_jobs
            .iter()
            .all(|&(id, _, _, _)| id != without_repr_id),
        "sharded column discovery must NOT emit a geometry job for a storey \
         with a null Representation (#1910 negative case); buffered_jobs = {:?}",
        discovery.buffered_jobs
    );
}

/// Record starts past the content (columns stitched against a longer buffer
/// than this worker holds) must not panic the walk, which runs under wasm
/// `panic=abort` (#4614). `keyword_at` used to clamp only `end`, so
/// `start > content.len()` panicked. Mutation that fails this test: restore
/// `&content[start..end.min(content.len())]` in `keyword_at`.
#[test]
fn a_span_past_the_content_is_an_unnamed_record_not_a_panic() {
    let bytes = LEGACY_JOB_FIXTURE.as_bytes();
    let scan = ifc_lite_processing::scan_shard_result(bytes, 0, bytes.len(), true);
    let records = scan.records;
    let classes = scan.classes.expect("classified scan");
    let ids: Vec<u32> = records.iter().map(|&(id, _, _)| id).collect();
    let lengths: Vec<u32> = records.iter().map(|&(_, s, e)| (e - s) as u32).collect();
    // Every record start shifted past the end of the buffer.
    let beam_idx = records
        .iter()
        .position(|&(_, s, e)| keyword_at(bytes, s, e) == "IFCBEAMSTANDARDCASE")
        .expect("fixture must contain the IFCBEAMSTANDARDCASE");
    assert!(
        classes[beam_idx] & ifc_lite_processing::PREPASS_CLASS_FLAG_GEOMETRY_JOB != 0,
        "sanity: the walk must reach keyword_at for this record"
    );
    let starts: Vec<u32> = records.iter().map(|&(_, s, _)| (s + bytes.len()) as u32).collect();

    assert_eq!(keyword_at(bytes, bytes.len() + 10, bytes.len() + 20), "");

    let disabled = rustc_hash::FxHashSet::default();
    let discovery = discover_from_columns(bytes, &ids, &starts, &lengths, &classes, &disabled);
    // The record is still scheduled (the decoder's own bounds check drops it
    // later, and counts it), but with no keyword to name it.
    let beam_id = records[beam_idx].0;
    let labelled: Vec<_> = discovery
        .buffered_jobs
        .iter()
        .filter(|&&(id, _, _, _)| id == beam_id)
        .map(|(_, _, _, ty)| ty.clone())
        .collect();
    assert_eq!(
        labelled,
        vec![ifc_lite_core::ifc_type_from_keyword("")],
        "a job whose span lies outside the content carries the empty keyword's type"
    );
}

/// A class column shorter than the id column used to index `classes[i]` past
/// its end inside the walk (#4614). The sharded entry refuses unequal columns;
/// the walk also stops at the shortest column, so no caller can trap the
/// worker through it. Mutation that fails this test: restore the
/// `for i in 0..ids.len()` loop indexing each column by `i`.
#[test]
fn a_short_column_ends_the_walk_instead_of_panicking() {
    let bytes = LEGACY_JOB_FIXTURE.as_bytes();
    let scan = ifc_lite_processing::scan_shard_result(bytes, 0, bytes.len(), true);
    let records = scan.records;
    let classes = scan.classes.expect("classified scan");
    let ids: Vec<u32> = records.iter().map(|&(id, _, _)| id).collect();
    let starts: Vec<u32> = records.iter().map(|&(_, s, _)| s as u32).collect();
    let lengths: Vec<u32> = records.iter().map(|&(_, s, e)| (e - s) as u32).collect();
    let disabled = rustc_hash::FxHashSet::default();

    let full = discover_from_columns(bytes, &ids, &starts, &lengths, &classes, &disabled);
    let last_id = *ids.last().expect("fixture has records");
    assert!(
        full.buffered_jobs.iter().any(|&(id, _, _, _)| id == last_id),
        "sanity: the last record (the beam) is a geometry job when every column is whole"
    );

    let short = &classes[..classes.len() - 1];
    let truncated = discover_from_columns(bytes, &ids, &starts, &lengths, short, &disabled);
    assert!(
        truncated.buffered_jobs.iter().all(|&(id, _, _, _)| id != last_id),
        "the record past the short column is not walked"
    );
}

    // The geometry-JOB fixture. `IFCBEAMSTANDARDCASE` is an IFC4 entity that
    // IFC4X3 removed, and `has_geometry_by_name` admits it, so it reaches the
    // geometry-job branch directly. Declared IFC4 because that is the schema
    // the entity belongs to; nothing on this path reads FILE_SCHEMA, but a
    // header contradicting its own content misleads the next reader.
    const LEGACY_JOB_FIXTURE: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project0000000000000A',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#30=IFCBEAMSTANDARDCASE('0Beam00000000000000A',$,'Beam',$,$,#5,$,$,$);
ENDSEC;
END-ISO-10303-21;
"#;

// #3187: an IFC2X3 `IfcDoorStyle` whose RepresentationMap no IfcMappedItem
// references. The exact generated variant and the modern processing mapping
// are deliberately distinct: the former preserves identity, while the latter
// keeps geometry behaviour stable.
const LEGACY_TYPE_FIXTURE: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project0000000000000A',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#8=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.)));
#10=IFCREPRESENTATIONMAP(#5,#12);
#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#13));
#13=IFCTRIANGULATEDFACESET(#8,$,.T.,((1,2,3),(1,2,4),(1,4,3),(2,3,4)),$);
#20=IFCDOORSTYLE('0DoorStyle000000000A',$,'DoorStyle',$,$,$,(#10),$,.NOTDEFINED.,.NOTDEFINED.,.F.,.F.);
ENDSEC;
END-ISO-10303-21;
"#;

/// The sharded browser path's own pin for #3187. The serial scan is not
/// reachable from a host test (it lives inside a `#[wasm_bindgen]` method
/// driven by JS callbacks), but this walk is, and it is the path that
/// re-attaches a processing `IfcType` to a span someone else flagged. It must
/// retain the exact schema-local type even after legacy tables are removed.
#[test]
fn sharded_column_discovery_labels_a_legacy_type_candidate_with_its_base_type() {
    let bytes = LEGACY_TYPE_FIXTURE.as_bytes();
    assert_eq!(
        ifc_lite_core::IfcType::from_str("IFCDOORSTYLE"),
        ifc_lite_core::IfcType::IfcDoorStyle
    );

    let scan = ifc_lite_processing::scan_shard_result(bytes, 0, bytes.len(), true);
    let records = scan.records;
    let classes = scan.classes.expect("classified scan");
    let handoff = scan.handoff;
    assert!(handoff.is_none(), "single shard must cover the whole fixture");
    let ids: Vec<u32> = records.iter().map(|&(id, _, _)| id).collect();
    let starts: Vec<u32> = records.iter().map(|&(_, s, _)| s as u32).collect();
    let lengths: Vec<u32> = records.iter().map(|&(_, s, e)| (e - s) as u32).collect();

    let style_idx = records
        .iter()
        .position(|&(_, s, e)| keyword_at(bytes, s, e) == "IFCDOORSTYLE")
        .expect("fixture must contain the IFCDOORSTYLE");
    assert!(
        classes[style_idx] & ifc_lite_processing::PREPASS_CLASS_FLAG_TYPE_CANDIDATE != 0,
        "IFCDOORSTYLE's shard class byte must carry the type-candidate flag (#3187)"
    );

    let disabled = rustc_hash::FxHashSet::default();
    let discovery = discover_from_columns(bytes, &ids, &starts, &lengths, &classes, &disabled);
    let style_id = records[style_idx].0;
    let labelled: Vec<_> = discovery
        .type_candidate_spans
        .iter()
        .filter(|&&(id, _, _, _)| id == style_id)
        .map(|(_, _, _, ty)| ty.clone())
        .collect();
    assert_eq!(
        labelled,
        vec![ifc_lite_core::IfcType::IfcDoorStyle],
        "the sharded walk must preserve the exact IfcDoorStyle variant; \
         type_candidate_spans = {:?}",
        discovery.type_candidate_spans
    );
}

/// The geometry-JOB half of the same walk, and the sibling of the test
/// above. Before #4203, a keyword admitted through `has_geometry_by_name` was
/// labelled by a separate bare lookup and could reach the wire as
/// `Unknown(crc32)`. Exact generated variants remove that information loss,
/// and the sharded path must preserve the same schema-local type as every
/// other path (#3179, #4203).
#[test]
fn sharded_column_discovery_labels_a_legacy_geometry_job_with_its_base_type() {
    let bytes = LEGACY_JOB_FIXTURE.as_bytes();
    assert_eq!(
        ifc_lite_core::IfcType::from_str("IFCBEAMSTANDARDCASE"),
        ifc_lite_core::IfcType::IfcBeamStandardCase
    );

    let scan = ifc_lite_processing::scan_shard_result(bytes, 0, bytes.len(), true);
    let records = scan.records;
    let classes = scan.classes.expect("classified scan");
    let handoff = scan.handoff;
    assert!(handoff.is_none(), "single shard must cover the whole fixture");
    let ids: Vec<u32> = records.iter().map(|&(id, _, _)| id).collect();
    let starts: Vec<u32> = records.iter().map(|&(_, s, _)| s as u32).collect();
    let lengths: Vec<u32> = records.iter().map(|&(_, s, e)| (e - s) as u32).collect();

    let beam_idx = records
        .iter()
        .position(|&(_, s, e)| keyword_at(bytes, s, e) == "IFCBEAMSTANDARDCASE")
        .expect("fixture must contain the IFCBEAMSTANDARDCASE");
    assert!(
        classes[beam_idx] & ifc_lite_processing::PREPASS_CLASS_FLAG_GEOMETRY_JOB != 0,
        "IFCBEAMSTANDARDCASE's shard class byte must carry the geometry-job flag, \
         else this test never reaches the branch it exists for (#3187)"
    );

    let disabled = rustc_hash::FxHashSet::default();
    let discovery = discover_from_columns(bytes, &ids, &starts, &lengths, &classes, &disabled);
    let beam_id = records[beam_idx].0;
    let labelled: Vec<_> = discovery
        .buffered_jobs
        .iter()
        .filter(|&&(id, _, _, _)| id == beam_id)
        .map(|(_, _, _, ty)| ty.clone())
        .collect();
    assert_eq!(
        labelled,
        vec![ifc_lite_core::IfcType::IfcBeamStandardCase],
        "the sharded walk must preserve the exact IFCBEAMSTANDARDCASE type; buffered_jobs = {:?}",
        discovery.buffered_jobs
    );
}

/// The skip set holds uppercase names and the keyword is whatever case the
/// file wrote: an uppercase keyword is one hash lookup, a recased one falls
/// to the case-folded scan, and neither spelling escapes the filter.
#[test]
fn a_disabled_type_is_skipped_in_any_keyword_case() {
    let disabled: rustc_hash::FxHashSet<String> =
        ["IFCSPACE".to_string(), "IFCOPENINGELEMENT".to_string()].into_iter().collect();
    for kw in ["IFCSPACE", "ifcspace", "IfcSpace", "IfcOpeningElement"] {
        assert!(is_disabled(&disabled, kw), "{kw} is in the skip set");
    }
    for kw in ["IFCWALL", "ifcwall", "IFCSPACETYPE"] {
        assert!(!is_disabled(&disabled, kw), "{kw} is not in the skip set");
    }
    assert!(!is_disabled(&rustc_hash::FxHashSet::default(), "ifcspace"), "empty set skips nothing");
}

/// PROCESSING-15 (F4 M-wasm): the keyword is read through core's `StepRecord`,
/// so trivia between the `=` and the keyword is skipped. `keyword_at` sliced
/// `=` to `(` and returned `"/*c*/ IFCWALL"` for the first record, which no
/// job, type candidate or disabled-type test then matched.
#[test]
fn keyword_at_skips_trivia_between_the_equals_and_the_keyword() {
    for (record, keyword) in [
        (&b"#1= /*c*/ IFCWALL('g',$,$,$,$,$,$,$,$);"[..], "IFCWALL"),
        (b"#1=/* ( */IFCWALL('g');", "IFCWALL"),
        (b"#1 = IFCWALL /* c */ ('g');", "IFCWALL"),
        (b"#1=IFCWALL('g');", "IFCWALL"),
        (b"#1=ifcwall('g');", "ifcwall"),
        // Not a record head: no keyword, no panic.
        (b"#1=(IFCA() IFCB());", ""),
        (b"IFCWALL('g');", ""),
        (b"", ""),
    ] {
        assert_eq!(keyword_at(record, 0, record.len()), keyword, "{}", String::from_utf8_lossy(record));
    }
}

/// #7782 C4-6b: file order, duplicate ids, first site/project, and span order
/// are observable even though the entity index later sorts and deduplicates.
#[test]
fn c4_6b_shared_discovery_preserves_browser_order() {
    use ifc_lite_core::{build_entity_index, EntityDecoder, EntityScanner};
    let bytes = b"DATA;\n#90=IFCPROJECT($);\n#70=IFCSITE($);\n#50=IFCWINDOW($);\n#40=IFCWALL($);\n#30=IFCSTYLEDITEM($,(),$);\n#20=IFCSTYLEDITEM($,(),$);\n#10=IFCPROJECT($);\n#5=IFCSITE($);\n#40=IFCSPACE($);\nENDSEC;";
    let scan = ifc_lite_processing::scan_shard_result(bytes, 0, bytes.len(), true);
    let ids: Vec<_> = scan.records.iter().map(|r| r.0).collect();
    let starts: Vec<_> = scan.records.iter().map(|r| r.1 as u32).collect();
    let lengths: Vec<_> = scan.records.iter().map(|r| (r.2 - r.1) as u32).collect();
    let disabled = Default::default();
    let columns = discover_from_columns(bytes, &ids, &starts, &lengths, &scan.classes.unwrap(), &disabled);
    let mut shared = ifc_lite_processing::discovery::Discovery::default();
    let mut serial = ColumnsDiscovery::default();
    let mut scanner = EntityScanner::new(bytes);
    while let Some((id, kw, start, end)) = scanner.next_entity() {
        serial.observe(&mut shared, bytes, id, kw, start, end, &disabled);
    }
    assert_eq!(serial.buffered_jobs, columns.buffered_jobs);
    assert_eq!(
        serial.buffered_jobs.iter().map(|j| j.0).collect::<Vec<_>>(),
        [70, 50, 40, 5, 40]
    );
    assert_eq!(serial.project_id, Some(90));
    assert_eq!(columns.project_id, serial.project_id);
    assert_eq!(columns.site_position, serial.site_position);
    assert_eq!(serial.site_position.unwrap().0, 70);
    assert_eq!(columns.prepass_spans.styled_items, shared.prepass_spans.styled_items);
    assert_eq!(
        columns
            .prepass_spans
            .styled_items
            .iter()
            .map(|s| s.0)
            .collect::<Vec<_>>(),
        [30, 20]
    );
    let mut decoder = EntityDecoder::with_index(bytes, build_entity_index(bytes));
    let once = crate::api::styling::combined_pre_pass(bytes, &mut decoder);
    assert_eq!(once.project_ids.first().copied(), serial.project_id);
    assert_eq!(once.site_position, serial.site_position);
    // The one-shot wire is historically partitioned. Removing the distinction
    // without retaining this order changes scheduling even if meshes agree.
    let jobs: Vec<_> = once.simple_jobs.iter().chain(&once.complex_jobs).map(|j| j.0).collect();
    let mut expected = serial.buffered_jobs.clone();
    expected.sort_by_key(|j| !ifc_lite_core::is_simple_geometry_type(j.3.as_str()));
    assert_eq!(jobs, expected.iter().map(|j| j.0).collect::<Vec<_>>());
}

/// #7782: disabled rows do not advance the early-meta trigger; the first site
/// remains the rotation source even when disabled. Project can occur at EOF.
#[test]
fn c4_6b_early_meta_precedes_late_project_after_fifty_accepted_jobs() {
    let mut source = String::from("DATA;\n#900=IFCSITE($);\n");
    for id in 1..=51 {
        source.push_str(&format!("#{id}=IFCWALL($);\n#{}=IFCSPACE($);\n", id + 100));
    }
    source.push_str("#901=IFCPROJECT($);\nENDSEC;");
    let bytes = source.as_bytes();
    let disabled = ["IFCSITE".to_owned(), "IFCSPACE".to_owned()].into_iter().collect();
    let mut shared = ifc_lite_processing::discovery::Discovery::default();
    let mut d = ColumnsDiscovery::default();
    let mut scanner = ifc_lite_core::EntityScanner::new(bytes);
    let mut events = Vec::new();
    let mut emitted = false;
    while let Some((id, kw, start, end)) = scanner.next_entity() {
        d.observe(&mut shared, bytes, id, kw, start, end, &disabled);
        if let Some(boundary) = d.early_meta_end(emitted) {
            assert_eq!(id, 50);
            assert_eq!(boundary, end);
            assert_eq!(d.project_id, None);
            events.push("meta");
            emitted = true;
        }
    }
    assert_eq!(d.total_jobs, 51);
    assert_eq!(d.site_position.unwrap().0, 900);
    assert_eq!(d.project_id, Some(901));
    assert_eq!(events, ["meta"]);
    assert_eq!(d.early_meta_end(true), None);
}

/// #7782/#4614: malformed columns still reach the decoder's refusal boundary,
/// including type candidates when the keyword is readable but the end is not.
#[test]
fn c4_6b_overlong_type_span_keeps_its_candidate() {
    let bytes = LEGACY_TYPE_FIXTURE.as_bytes();
    let scan = ifc_lite_processing::scan_shard_result(bytes, 0, bytes.len(), true);
    let &(id, start, _) = scan.records.iter().find(|r| r.0 == 20).unwrap();
    let end = bytes.len() + 1;
    let d = discover_from_columns(
        bytes,
        &[id],
        &[start as u32],
        &[(end - start) as u32],
        &[ifc_lite_processing::PREPASS_CLASS_FLAG_TYPE_CANDIDATE],
        &Default::default(),
    );
    assert_eq!(
        d.type_candidate_spans,
        [(id, start, end, ifc_lite_core::IfcType::IfcDoorStyle)]
    );
}

/// #7782 C4-6b review P1: class-byte scheduling must preserve malformed
/// in-bounds spans so the batch decoder can refuse every submitted job.
#[test]
fn c4_6b_malformed_in_bounds_columns_reach_decoder_refusal() {
    use ifc_lite_processing::{PREPASS_CLASS_FLAG_GEOMETRY_JOB, PREPASS_CLASS_SITE};
    let bytes = b"DATA;     #8=(IFCA() IFCB()); ENDSEC;";
    let d = discover_from_columns(
        bytes, &[7, 8, 9], &[10, 10, 10], &[0, 17, 0],
        &[PREPASS_CLASS_FLAG_GEOMETRY_JOB, PREPASS_CLASS_FLAG_GEOMETRY_JOB, PREPASS_CLASS_SITE],
        &Default::default(),
    );
    let mut decoder = ifc_lite_core::EntityDecoder::new(bytes);
    let refused = d.buffered_jobs.iter().filter(|(id, start, end, _)| {
        decoder.decode_and_cache(*id, *start, *end).is_err()
    }).count();
    assert_eq!(refused, 3, "all malformed jobs must reach the real batch decoder");
    assert_eq!(d.total_jobs, 3);
    assert_eq!(d.site_position, Some((9, 10, 10)));
    assert_eq!(d.buffered_jobs[0].3, ifc_lite_core::ifc_type_from_keyword(""));
}

/// #7782: a readable keyword cannot override the authoritative named class.
#[test]
fn c4_6b_column_class_wins_over_mismatched_keyword() {
    let bytes = b"#7=IFCWALL($);";
    let d = discover_from_columns(bytes, &[7], &[0], &[bytes.len() as u32],
        &[ifc_lite_processing::PREPASS_CLASS_SITE], &Default::default());
    assert_eq!(d.site_position, Some((7, 0, bytes.len())));
    assert_eq!(d.buffered_jobs, [(7, 0, bytes.len(), ifc_lite_core::IfcType::IfcSite)]);
}

/// The facts `observe_sparse_columns` collects from a whole-file shard scan's columns, and the record count.
fn column_facts(bytes: &[u8]) -> (super::super::sparse_facts::SparseFacts, usize) {
    let scan = ifc_lite_processing::scan_shard_result(bytes, 0, bytes.len(), true);
    let ids: Vec<_> = scan.records.iter().map(|r| r.0).collect();
    let starts: Vec<_> = scan.records.iter().map(|r| r.1 as u32).collect();
    let lengths: Vec<_> = scan.records.iter().map(|r| (r.2 - r.1) as u32).collect();
    let mut discovery = ColumnsDiscovery::default();
    discovery.observe_sparse_columns(bytes, &ids, &starts, &lengths, &scan.classes.unwrap());
    (discovery.sparse.expect("facts collected"), ids.len())
}

/// Out-of-core on the sharded pre-pass: the facts the columns give (`observe_sparse_columns`) are the facts the
/// serial scan gives, record for record, so a sharded load ships the serial `sparse-facts` event.
fn assert_sparse_facts_match_serial(name: &str, bytes: &[u8]) {
    use ifc_lite_core::EntityScanner;
    let mut serial = super::super::sparse_facts::SparseFacts::default();
    let mut scanner = EntityScanner::new(bytes);
    while let Some((id, kw, start, end)) = scanner.next_entity() {
        serial.observe(bytes, id, kw, start, end);
    }
    let (columns, _) = column_facts(bytes);
    let index = ifc_lite_core::build_entity_index(bytes);
    let lookup = |id: u32| index.get(&id).copied();
    assert_eq!(columns.preamble(bytes, lookup), serial.preamble(bytes, lookup), "{name}: preamble");
    assert_eq!(columns.inverse_targets, serial.inverse_targets, "{name}: inverse targets");
    assert_eq!(columns.inverse_referrers, serial.inverse_referrers, "{name}: inverse referrers");
    for indexed in [index.len(), index.len() + 1] {
        assert_eq!(columns.refusal(indexed), serial.refusal(indexed), "{name}: refusal");
    }
}

#[test]
fn sharded_sparse_facts_match_the_serial_scan_on_every_fact() {
    let bytes = b"ISO-10303-21;\nHEADER;FILE_NAME('#9=IFCGRID($);');ENDSEC;\nDATA;\n\
#1=IFCPROJECT('p',$,$,$,$,$,$,(#2),$);\n#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,$);\n\
#3=IFCAXIS2PLACEMENT3D(#4,$,$);\n#4=IFCCARTESIANPOINT((0.,0.,0.));\n\
#5=IfcGeometricRepresentationSubContext('Body','Model',*,*,*,*,#2,$,.MODEL_VIEW.,$);\n\
#6=IFCSITE('s',$,$,$,$,$,$,$,$,$,$,$,$,$);\n#7=IFCGRID('g',$,$,$,$,$,$,(),(),$,$);\n\
#8=IFCINDEXEDCOLOURMAP(#20,$,#21,(1));\n#9=IFCINDEXEDTRIANGLETEXTUREMAP((#22),#23,#24,$);\n\
#10=IFCWALL('w',$,$,$,$,$,$,$,$);\n#10=IFCSLAB('dup',$,$,$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n";
    assert_sparse_facts_match_serial("synthetic", bytes);
    let mut fill = bytes.to_vec();
    let at = fill.windows(6).position(|w| w == b"ENDSEC").unwrap_or(0);
    let at = fill[at + 6..].windows(6).position(|w| w == b"ENDSEC").map(|p| p + at + 6).unwrap();
    fill.splice(at..at, b"#30=IFCANNOTATIONFILLAREA(#4,$);\n".iter().copied());
    assert_sparse_facts_match_serial("synthetic with a fill area", &fill);
    let (facts, records) = column_facts(&fill);
    assert_eq!(facts.refusal(records), Some("annotation fill areas"));
}

#[test]
fn sharded_sparse_facts_match_the_serial_scan_on_the_committed_fixtures() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../processing/tests/fixtures");
    let mut seen = 0;
    for entry in std::fs::read_dir(dir).expect("processing fixtures") {
        let path = entry.unwrap().path();
        if path.extension().is_some_and(|ext| ext == "ifc") {
            assert_sparse_facts_match_serial(&path.display().to_string(), &std::fs::read(&path).unwrap());
            seen += 1;
        }
    }
    assert!(seen >= 10, "the fixture corpus is the evidence: {seen} files");
}

#[path = "../../../../processing/tests/support/mixed_unit_projects.rs"]
mod mixed;

use ifc_lite_processing::stream_meta::{resolve_stream_meta, MetaMode};
use ifc_lite_processing::MeshFrame;

/// Every `meta` the serial scan emits: whether it came mid-scan, how many jobs
/// were buffered, and its frame.
fn streamed_metas(content: &[u8]) -> Vec<(bool, usize, MeshFrame)> {
    let mut metas = Vec::new();
    super::super::prepass_scan::scan_serial(content, &Default::default(), false, |discovery, decoder, mode| {
        let meta = resolve_stream_meta(mode, content, discovery.project_id, discovery.site_position, decoder);
        let early = matches!(mode, MetaMode::StreamingPartial { .. });
        metas.push((early, discovery.buffered_jobs.len(), meta.frame));
        Ok(ifc_lite_core::UnitScales::resolve(content, discovery.project_id, decoder))
    })
    .unwrap();
    metas
}

fn native_frame(content: &[u8]) -> MeshFrame {
    let request = ifc_lite_processing::ProcessingRequest::full_pass();
    ifc_lite_processing::process(content, &request, &mut ()).frame
}

/// #14634: with projects in different units, both pre-passes and the grid use
/// the native offset. The 20 + 60 file has its second project before the 50th
/// job, so its one `meta` waits for the end of the scan.
#[test]
fn mixed_unit_projects_stream_once_in_the_native_frame_14634() {
    use mixed::{model, wall_place, Shape, FAR, ORDERS};
    for far in FAR {
        for units in ORDERS {
            for counts in [[1, 2], [20, 60]] {
                let name = format!("{far:?} {}-first {counts:?}", units[0].name);
                let source = model(&units, &counts, far, Shape::default());
                let content = source.as_bytes();
                let native = native_frame(content);
                assert!(native.needs_shift(), "{name}: premise");

                // Two grids are geometry jobs as well as the walls.
                let jobs = counts.iter().sum::<usize>() + 2;
                assert_eq!(streamed_metas(content), [(false, jobs, native)], "{name}: streaming");
                let once = crate::api::IfcAPI::new().build_prepass_once_data(content);
                assert_eq!(once.meta.frame, native, "{name}: one-shot");
                let wire = once.project_units.expect("two unit classes");
                assert_eq!(wire.job_ids.len(), counts[1] + 1, "{name}: the second project's walls and grid");

                let axes = crate::api::grid_lines::extract_grid_axes(&source, None);
                assert_eq!(axes.len(), 2, "{name}: one axis per project");
                let (x, y, z) = native.rtc_offset();
                for (project, axis) in axes.iter().enumerate() {
                    let (east, north) = wall_place(far, project, 0);
                    let want = [east - x, 0.0 - z, -(north - y)];
                    for (got, want) in axis.points[0].into_iter().zip(want) {
                        assert!((f64::from(got) - want).abs() < 1e-3, "{name}: axis {:?}, wall {want}", axis.points);
                    }
                }
            }
        }
    }
}

/// #14634: a second project that the early `meta` could not know about gets a
/// second `meta` from the complete index. No job precedes it.
#[test]
fn a_later_project_corrects_the_early_meta_14634() {
    use mixed::{model, Shape, FAR, ORDERS};
    for far in FAR {
        for units in ORDERS {
            // Its elements before the 50th job but its IFCPROJECT record last,
            // then all of it after that job.
            for (counts, late_project) in [([20, 60], true), ([60, 60], false)] {
                let name = format!("{far:?} {}-first {counts:?} late={late_project}", units[0].name);
                let source = model(&units, &counts, far, Shape { late_project, ..Shape::default() });
                let content = source.as_bytes();
                let native = native_frame(content);
                let metas = streamed_metas(content);
                assert_eq!(metas.len(), 2, "{name}: {metas:?}");
                assert_eq!((metas[0].0, metas[0].1), (true, 50), "{name}: the first is still early");
                assert_eq!((metas[1].0, metas[1].2), (false, native), "{name}: the second is right");
                assert_eq!(metas[0].2 == native, !late_project, "{name}: only the first project was judged");
            }
        }
    }
}

/// #14634: one project, in either unit, keeps its early `meta` at the 50th job.
#[test]
fn one_project_emits_its_only_meta_at_the_fiftieth_job_14634() {
    use mixed::{model, Shape, FAR, METRE, MILLI};
    for far in FAR {
        for unit in [METRE, MILLI] {
            let source = model(&[unit], &[60], far, Shape::default());
            let content = source.as_bytes();
            assert_eq!(streamed_metas(content), [(true, 50, native_frame(content))], "{} {far:?}", unit.name);
            assert!(crate::api::IfcAPI::new().build_prepass_once_data(content).project_units.is_none());
        }
    }
}

/// #14634: the site origin and rotation georeferencing reads come from the units
/// of the site's own project.
#[test]
fn a_later_projects_site_is_read_in_its_own_units_14634() {
    use mixed::{model, Shape, FAR, ORDERS};
    for far in FAR {
        for units in ORDERS {
            let name = format!("{far:?} {}-first", units[0].name);
            let source = model(&units, &[1, 2], far, Shape { site: true, ..Shape::default() });
            let once = crate::api::IfcAPI::new().build_prepass_once_data(source.as_bytes());
            let origin = once.site_origin.unwrap_or_else(|| panic!("{name}: no site origin"));
            assert!(
                (origin[0] - far.0).abs().max((origin[1] - far.1).abs()).max(origin[2].abs()) < 1e-3,
                "{name}: {origin:?}"
            );
            let turn = once.meta.building_rotation.unwrap_or_else(|| panic!("{name}: no rotation"));
            assert!((turn - std::f64::consts::FRAC_PI_2).abs() < 1e-9, "{name}: {turn}");
        }
    }
}
