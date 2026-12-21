// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for [`super::EntityDecoder`]. Extracted from `decoder.rs` into
//! this ratchet-exempt `*_tests.rs` sibling (child module, keeps `super::*`
//! access) so the production module stays under its module-size budget.

use super::*;
use crate::IfcType;

#[test]
fn test_decode_entity() {
    let content = r#"
#1=IFCPROJECT('2vqT3bvqj9RBFjLlXpN8n9',$,$,$,$,$,$,$,$);
#2=IFCWALL('3a4T3bvqj9RBFjLlXpN8n0',$,$,$,'Wall-001',$,#3,#4);
#3=IFCLOCALPLACEMENT($,#4);
#4=IFCAXIS2PLACEMENT3D(#5,$,$);
#5=IFCCARTESIANPOINT((0.,0.,0.));
"#;

    let mut decoder = EntityDecoder::new(content);

    // Find entity #2
    let start = content.find("#2=").unwrap();
    let end = content[start..].find(';').unwrap() + start + 1;

    let entity = decoder.decode_at(start, end).unwrap();
    assert_eq!(entity.id, 2);
    assert_eq!(entity.ifc_type, IfcType::IfcWall);
    assert_eq!(entity.attributes.len(), 8);
    assert_eq!(entity.get_string(4), Some("Wall-001"));
    assert_eq!(entity.get_ref(6), Some(3));
    assert_eq!(entity.get_ref(7), Some(4));
}

#[test]
fn test_decode_by_id() {
    let content = r#"
#1=IFCPROJECT('guid',$,$,$,$,$,$,$,$);
#5=IFCWALL('guid2',$,$,$,'Wall-001',$,$,$);
#10=IFCDOOR('guid3',$,$,$,'Door-001',$,$,$);
"#;

    let mut decoder = EntityDecoder::new(content);

    let entity = decoder.decode_by_id(5).unwrap();
    assert_eq!(entity.id, 5);
    assert_eq!(entity.ifc_type, IfcType::IfcWall);
    assert_eq!(entity.get_string(4), Some("Wall-001"));

    // Should be cached now
    assert_eq!(decoder.cache_size(), 1);
    let cached = decoder.get_cached(5).unwrap();
    assert_eq!(cached.id, 5);
}

#[test]
fn test_build_entity_index_matches_scanner_header_semantics() {
    let content = "ISO-10303-21;\nHEADER;\n\
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n\
FILE_NAME('26-IFC\\X2\\00B1\\X0\\2#.ifc','2026-04-29T18:21:27',$,$,'CATIA','CATIA',$);\n\
FILE_SCHEMA(('IFC4'));\nENDSEC;\n\
DATA;\n\
#1=IFCPROJECT('guid',$,$,$,$,$,$,$,$);\n\
#2=IFCWALL('guid2',$,$,$,'Wall; with semicolon',$,$,$);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

    let index = build_entity_index(content);

    assert_eq!(index.len(), 2);
    assert!(!index.contains_key(&26));
    let (start, end) = index.get(&2).copied().unwrap();
    assert_eq!(
        &content[start..end],
        "#2=IFCWALL('guid2',$,$,$,'Wall; with semicolon',$,$,$);"
    );
}

#[test]
fn test_decode_by_id_handles_quoted_semicolon_from_shared_index() {
    let content = "#1=IFCWALL('guid',$,$,$,'Wall; with semicolon',$,$,$);\n";
    let mut decoder = EntityDecoder::new(content);

    let wall = decoder.decode_by_id(1).unwrap();

    assert_eq!(wall.id, 1);
    assert_eq!(wall.ifc_type, IfcType::IfcWall);
    assert_eq!(wall.get_string(4), Some("Wall; with semicolon"));
}

#[test]
fn test_resolve_ref() {
    let content = r#"
#1=IFCPROJECT('guid',$,$,$,$,$,$,$,$);
#2=IFCWALL('guid2',$,$,$,$,$,#1,$);
"#;

    let mut decoder = EntityDecoder::new(content);

    let wall = decoder.decode_by_id(2).unwrap();
    let placement_attr = wall.get(6).unwrap();

    let referenced = decoder.resolve_ref(placement_attr).unwrap().unwrap();
    assert_eq!(referenced.id, 1);
    assert_eq!(referenced.ifc_type, IfcType::IfcProject);
}

#[test]
fn test_resolve_ref_list() {
    let content = r#"
#1=IFCPROJECT('guid',$,$,$,$,$,$,$,$);
#2=IFCWALL('guid1',$,$,$,$,$,$,$);
#3=IFCDOOR('guid2',$,$,$,$,$,$,$);
#4=IFCRELCONTAINEDINSPATIALSTRUCTURE('guid3',$,$,$,(#2,#3),$,#1);
"#;

    let mut decoder = EntityDecoder::new(content);

    let rel = decoder.decode_by_id(4).unwrap();
    let elements_attr = rel.get(4).unwrap();

    let elements = decoder.resolve_ref_list(elements_attr).unwrap();
    assert_eq!(elements.len(), 2);
    assert_eq!(elements[0].id, 2);
    assert_eq!(elements[0].ifc_type, IfcType::IfcWall);
    assert_eq!(elements[1].id, 3);
    assert_eq!(elements[1].ifc_type, IfcType::IfcDoor);
}

#[test]
fn test_cache() {
    let content = r#"
#1=IFCPROJECT('guid',$,$,$,$,$,$,$,$);
#2=IFCWALL('guid2',$,$,$,$,$,$,$);
"#;

    let mut decoder = EntityDecoder::new(content);

    assert_eq!(decoder.cache_size(), 0);

    decoder.decode_by_id(1).unwrap();
    assert_eq!(decoder.cache_size(), 1);

    decoder.decode_by_id(2).unwrap();
    assert_eq!(decoder.cache_size(), 2);

    // Decode same entity - should use cache
    decoder.decode_by_id(1).unwrap();
    assert_eq!(decoder.cache_size(), 2);

    decoder.clear_cache();
    assert_eq!(decoder.cache_size(), 0);
}

/// Two IfcPolyLoops that reference a SHARED set of CartesianPoints: extracting
/// the second loop must be served entirely from the point cache the first loop
/// populated, so `point_cache_stats().hits` is non-zero. This is the decoder-level
/// proof of the memoization the per-worker hoist relies on; the coordinates
/// returned are identical whether or not the cache was warm.
#[test]
fn polyloop_point_cache_memoizes_shared_points() {
    // Both #20 and #21 share the same four CartesianPoints (#10..#13).
    let content = "\
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCCARTESIANPOINT((1.,0.,0.));
#12=IFCCARTESIANPOINT((1.,1.,0.));
#13=IFCCARTESIANPOINT((0.,1.,0.));
#20=IFCPOLYLOOP((#10,#11,#12,#13));
#21=IFCPOLYLOOP((#10,#11,#12,#13));
";
    let mut decoder = EntityDecoder::new(content);

    let first = decoder.get_polyloop_coords_cached(20).expect("first loop resolves");
    let (hits_after_first, misses_after_first) = decoder.point_cache_stats();
    // First loop parses every point fresh: four misses, zero hits.
    assert_eq!(hits_after_first, 0);
    assert_eq!(misses_after_first, 4);

    let second = decoder.get_polyloop_coords_cached(21).expect("second loop resolves");
    let (hits, misses) = decoder.point_cache_stats();
    // Second loop reuses the four cached points: four more hits, no new misses.
    assert!(hits > 0, "expected point-cache hits across loops, got {hits}");
    assert_eq!(hits, 4);
    assert_eq!(misses, 4);

    // Memoization changes speed, not results: identical coordinates both times.
    assert_eq!(first, second);
    assert_eq!(
        first,
        vec![(0., 0., 0.), (1., 0., 0.), (1., 1., 0.), (0., 1., 0.)]
    );
}

/// `take_point_cache` / `set_point_cache` move the warm cache between decoders
/// (the hoist primitive): a second decoder that adopts the first's cache serves
/// the same shared loop entirely from cache hits, without re-parsing any point.
#[test]
fn point_cache_survives_take_and_set_across_decoders() {
    let content = "\
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCCARTESIANPOINT((1.,0.,0.));
#12=IFCCARTESIANPOINT((1.,1.,0.));
#20=IFCPOLYLOOP((#10,#11,#12));
#21=IFCPOLYLOOP((#10,#11,#12));
";
    let mut warm = EntityDecoder::new(content);
    let a = warm.get_polyloop_coords_cached(20).expect("warm loop resolves");
    assert_eq!(warm.point_cache_stats(), (0, 3));

    // Hand the warm cache to a FRESH decoder (its own counters start at 0).
    let mut adopter = EntityDecoder::new(content);
    adopter.set_point_cache(warm.take_point_cache());
    let b = adopter.get_polyloop_coords_cached(21).expect("adopter loop resolves");
    let (hits, misses) = adopter.point_cache_stats();
    assert_eq!(hits, 3, "adopted cache should serve every point as a hit");
    assert_eq!(misses, 0);
    assert_eq!(a, b);

    // The donor decoder gave its cache away.
    assert!(warm.take_point_cache().is_empty());
}

/// Regression guard for the hoist's decode-error path (see
/// `processor::jobs::WorkerCacheGuard`). When a worker's element hits a
/// `decode_at` failure, its decoder must NOT lose the warm cache: `take_point_cache`
/// after the failed decode still yields the accumulated entries, so the worker's
/// NEXT element adopts them and serves its shared loop from cache hits. Before the
/// RAII guard, the failing element early-returned and dropped the warm cache,
/// cold-starting the rest of the worker's sub-range and silently defeating the hoist.
#[test]
fn point_cache_survives_a_failed_decode_between_elements() {
    let content = "\
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCCARTESIANPOINT((1.,0.,0.));
#12=IFCCARTESIANPOINT((1.,1.,0.));
#20=IFCPOLYLOOP((#10,#11,#12));
#21=IFCPOLYLOOP((#10,#11,#12));
";
    // Element 1 warms the worker's cache.
    let mut warm = EntityDecoder::new(content);
    warm.get_polyloop_coords_cached(20).expect("warm loop resolves");
    assert_eq!(warm.point_cache_stats(), (0, 3));
    let carried = warm.take_point_cache();

    // Element 2's decoder adopts the warm cache, then hits a decode FAILURE
    // (out-of-range span -> Err, not a panic). This is the case the guard exists
    // for: on Drop it takes the point cache back instead of losing it.
    let mut failing = EntityDecoder::new(content);
    failing.set_point_cache(carried);
    assert!(
        failing.decode_at(10_000, 10_010).is_err(),
        "out-of-range decode should fail without clearing the cache"
    );
    let recovered = failing.take_point_cache();
    assert_eq!(
        recovered.len(),
        3,
        "a failed decode must not drop the worker's warm point cache"
    );

    // Element 3 in the same worker adopts the recovered cache: every shared point
    // is a hit, none re-parsed - proving the failure did not cold-start the chunk.
    let mut next = EntityDecoder::new(content);
    next.set_point_cache(recovered);
    next.get_polyloop_coords_cached(21).expect("next loop resolves");
    let (hits, misses) = next.point_cache_stats();
    assert!(
        hits > 0,
        "expected warm-cache hits after a failed decode, got {hits}"
    );
    assert_eq!((hits, misses), (3, 0));
}

/// The placement memo must survive a drain of the entity cache.
///
/// The two caches are worth very different amounts per byte: an entity-cache
/// entry saves one re-decode of one entity, while a memo entry can save
/// re-walking a chain thousands of elements share — a site or building
/// transform is composed once and read by every product beneath it. A caller
/// that drains on a size trigger while resolving placements (which is what makes
/// the trigger fire) would otherwise trade the expensive cache away to bound the
/// cheap one, and do it invisibly: output stays correct and the run gets slower
/// the larger the file.
#[test]
fn clearing_the_entity_cache_keeps_the_placement_memo() {
    let mut decoder = EntityDecoder::new("ISO-10303-21;\nDATA;\nENDSEC;\n");
    let m = [1.0f64; 16];
    decoder.cache_placement_transform(42, m);

    decoder.clear_entity_cache();
    assert_eq!(
        decoder.get_placement_transform_cached(42),
        Some(m),
        "the memo is the cache with cross-element value; draining the entity \
         cache must not take it"
    );

    // And the blunt one still means what it says.
    decoder.clear_cache();
    assert_eq!(
        decoder.get_placement_transform_cached(42),
        None,
        "clear_cache is documented as clearing all caches and must keep doing so"
    );
}

/// `length_unit_scale` must resolve an IMPERIAL length unit rather than
/// silently reporting metres.
///
/// The accessor used to call `units::try_extract_length_unit_scale`, which
/// returns `None` BY DESIGN for an `IFCCONVERSIONBASEDUNIT` length unit: it
/// defers the deeper name + `IFCMEASUREWITHUNIT` walk to the full-index path,
/// and its own doc tells the caller to retry "against a complete index before
/// trusting a metres default". It exists for the streaming pre-pass and its
/// PARTIAL index.
///
/// `length_unit_scale` is not that caller -- it scans the whole content with
/// `EntityScanner`, and its callers hold a complete index. So `.unwrap_or(1.0)`
/// collapsed that deliberate deferral into "metres" and read a foot-authored
/// model as a metre one, putting every absolute tolerance derived from it out
/// by 3.28x. It now calls the full `units::extract_length_unit_scale`, matching
/// `plane_angle_to_radians` directly above it.
#[test]
fn length_unit_scale_resolves_an_imperial_conversion_based_unit() {
    let content = r#"ISO-10303-21;
DATA;
#1=IFCPROJECT('guid',$,'Test',$,$,$,$,(#2),#3);
#3=IFCUNITASSIGNMENT((#10));
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#9=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#5);
#10=IFCCONVERSIONBASEDUNIT(#11,.LENGTHUNIT.,'FOOT',#9);
#11=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
ENDSEC;
END-ISO-10303-21;
"#;
    let mut decoder = EntityDecoder::new(content);
    let scale = decoder.length_unit_scale();
    assert!(
        (scale - 0.3048).abs() < 1e-9,
        "foot-authored file must report the foot scale 0.3048, got {scale}"
    );
}

/// Bounding control for the test above: an SI metre file must STILL report
/// 1.0. Without this, "always return 0.3048" would satisfy the imperial test.
#[test]
fn length_unit_scale_still_reports_metres_for_an_si_metre_file() {
    let content = r#"ISO-10303-21;
DATA;
#1=IFCPROJECT('guid',$,'Test',$,$,$,$,(#2),#3);
#3=IFCUNITASSIGNMENT((#5));
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
ENDSEC;
END-ISO-10303-21;
"#;
    let mut decoder = EntityDecoder::new(content);
    let scale = decoder.length_unit_scale();
    assert!(
        (scale - 1.0).abs() < 1e-12,
        "metre-authored file must still report 1.0, got {scale}"
    );
}

// --- Issue #3421: the raw-byte REFERENCE readers, not just the definition
// scanner, must refuse a `#<digits>` above `u32::MAX` rather than wrapping it
// onto a real low-numbered entity. #3395 fixed only the definition side
// (`EntityScanner`, see `parser::scanner_tests`); these pin the six decoder
// sites and the fast_parse pair have their own tests in `fast_parse_tests.rs`.
//
// `4294967297` is the defect value: `% 2^32 == 1`, so an unfixed reader binds
// it to a real `#1` rather than merely erroring. `4294967295` is `u32::MAX`
// exactly and must still resolve — the bound is inclusive.

/// One fixture exercised through BOTH the definition scanner and a reference
/// reader: `#4294967295` is a real, independently defined entity, distinct
/// from `#1`. If the reference readers ever grew a second, disagreeing copy
/// of the bound, this would show up as `#1`'s coordinates being served twice
/// (aliasing) or the boundary id's own coordinates going missing — not as a
/// bare "does it error" check.
#[test]
fn definition_and_reference_readers_agree_at_the_express_id_boundary() {
    let content = "\
#1=IFCCARTESIANPOINT((1.,1.,1.));
#4294967295=IFCCARTESIANPOINT((9.,9.,9.));
#2=IFCPOLYLOOP((#1,#4294967295));
#3=IFCPOLYLOOP((#1,#4294967297));
";

    // Definition side: the scanner must see #1 and #4294967295 as distinct
    // entities, and #4294967297 is never a definition here at all.
    let mut scanner = EntityScanner::new(content);
    let mut defined_ids = Vec::new();
    while let Some((id, _type_name, _start, _end)) = scanner.next_entity() {
        defined_ids.push(id);
    }
    assert_eq!(defined_ids, vec![1, u32::MAX, 2, 3]);

    // Reference side: get_polyloop_point_ids_fast reads the SAME
    // `#4294967295` and `#4294967297` bytes out of the loops' attribute lists.
    // The two halves of the boundary are read from SEPARATE loops, because a
    // loop carrying the oversized ref is now refused whole (a shortened
    // polygon is a different face) and so cannot also show what resolves.
    let mut decoder = EntityDecoder::new(content);
    assert_eq!(
        decoder.get_polyloop_point_ids_fast(2),
        Some(vec![1, u32::MAX]),
        "u32::MAX is inside the bound and must resolve as its own entity, \
         matching the definition side"
    );
    assert_eq!(
        decoder.get_polyloop_point_ids_fast(3),
        None,
        "#4294967297 must refuse the loop, not alias onto #1 (which would give \
         Some(vec![1, 1]))"
    );
}

/// Same boundary, through the cached point-lookup path
/// (`get_polyloop_coords_cached`): the oversized ref must fail the whole
/// polygon's `coords.len() == expected_count` check (missing point, same as
/// any other unresolvable reference) rather than resolve via a wrapped alias.
#[test]
fn get_polyloop_coords_cached_rejects_oversized_ref() {
    let content = "\
#1=IFCCARTESIANPOINT((1.,0.,0.));
#2=IFCCARTESIANPOINT((0.,1.,0.));
#3=IFCPOLYLOOP((#1,#2,#4294967297));
";
    let mut decoder = EntityDecoder::new(content);
    assert_eq!(
        decoder.get_polyloop_coords_cached(3),
        None,
        "an oversized ref must leave the polygon short of expected_count, not resolve via alias"
    );
}

/// `get_polyloop_point_ids_fast` (issue #3421): pins refuse-not-alias and
/// refuse-not-SHORTEN directly, independent of the combined test above.
///
/// This used to assert `Some(vec![2, u32::MAX])` — it blessed the drop. A
/// dropped vertex is not a smaller error than an aliased one: the caller
/// (`extract_loop_points_by_id` in `ifc-lite-geometry`, and the two
/// `IfcPolyline` reads in `processors/surface.rs`) meshes whatever it is
/// handed, so a three-corner face read out of a four-corner loop is rendered
/// as if the file had said so. The guarded sibling
/// `get_polyloop_coords_cached_into` has always refused this, and the two
/// accessors read the SAME bytes.
#[test]
fn get_polyloop_point_ids_fast_refuses_a_loop_with_an_oversized_ref() {
    let mut decoder =
        EntityDecoder::new("#1=IFCPOLYLOOP((#2,#4294967297,#4294967295));\n");
    assert_eq!(
        decoder.get_polyloop_point_ids_fast(1),
        None,
        "one unresolvable ref of three refuses the whole loop, rather than \
         handing back a 2-corner face"
    );

    // Two-way control: with every ref resolvable the loop still comes back,
    // and `u32::MAX` is inside the bound rather than at its wrong side.
    let mut decoder = EntityDecoder::new("#1=IFCPOLYLOOP((#2,#3,#4294967295));\n");
    assert_eq!(
        decoder.get_polyloop_point_ids_fast(1),
        Some(vec![2, 3, u32::MAX])
    );
}

/// `get_entity_ref_list_fast` (issue #3421, F4-3): same contract as
/// `get_polyloop_point_ids_fast`. An oversized id refuses the WHOLE list. It
/// used to be dropped, which returned an open shell with a face missing as if
/// it were the file's shell (D3).
#[test]
fn get_entity_ref_list_fast_refuses_a_list_holding_an_oversized_ref() {
    let content = "#1=IFCCLOSEDSHELL((#2,#4294967297,#4294967295));\n";
    let mut decoder = EntityDecoder::new(content);
    assert_eq!(decoder.get_entity_ref_list_fast(1), None);
    // The inclusive boundary still resolves, and the list is authored order.
    let content = "#1=IFCCLOSEDSHELL((#2,#4294967295));\n";
    let mut decoder = EntityDecoder::new(content);
    assert_eq!(decoder.get_entity_ref_list_fast(1), Some(vec![2, u32::MAX]));
}

/// `get_face_bound_fast` (issue #3421): an oversized loop reference must
/// refuse the whole face bound (`None`), not resolve to a real, wrong loop.
#[test]
fn get_face_bound_fast_refuses_oversized_loop_ref() {
    let content = "#1=IFCFACEBOUND(#4294967297,.T.);\n";
    let mut decoder = EntityDecoder::new(content);
    assert_eq!(decoder.get_face_bound_fast(1), None);

    // Control: the inclusive boundary still resolves, with the right id.
    let content = "#1=IFCFACEBOUND(#4294967295,.T.);\n";
    let mut decoder = EntityDecoder::new(content);
    assert_eq!(decoder.get_face_bound_fast(1), Some((u32::MAX, true, false)));
}

/// Issue #4497: `EntityScanner::next_entity` returns the STEP keyword as a
/// raw, unnormalised slice, and `length_unit_scale`/`plane_angle_to_radians`
/// compared it case-sensitively against `"IFCPROJECT"`. A file whose
/// keywords are lowercase (a legal STEP file — case is not significant)
/// silently defaulted to scale `1.0` instead of the declared `0.001`, a
/// 1000x error feeding curve tessellation, appearance mapping and unit
/// conversion.
#[test]
fn length_unit_scale_lowercase_keywords_repro() {
    let content = r#"
ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=ifcproject('0001projectaaaaaaaaaaa',$,'P',$,$,$,$,$,#2);
#2=ifcunitassignment((#3));
#3=ifcsiunit(*,.LENGTHUNIT.,.MILLI.,.METRE.);
ENDSEC;
END-ISO-10303-21;
"#;
    let mut decoder = EntityDecoder::new(content);
    assert_eq!(decoder.length_unit_scale(), 0.001);
}

/// Control: uppercase keywords (the pre-existing, always-worked case) must
/// keep resolving exactly as before the #4497 fix.
#[test]
fn length_unit_scale_uppercase_keywords_unchanged() {
    let content = r#"
ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0001projectaaaaaaaaaaa',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
ENDSEC;
END-ISO-10303-21;
"#;
    let mut decoder = EntityDecoder::new(content);
    assert_eq!(decoder.length_unit_scale(), 0.001);
}

/// The realistic case per #4497: some exporters emit CamelCase keywords
/// (`IfcProject`, not all-lower or all-upper).
#[test]
fn length_unit_scale_mixed_case_keywords() {
    let content = r#"
ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IfcProject('0001projectaaaaaaaaaaa',$,'P',$,$,$,$,$,#2);
#2=IfcUnitAssignment((#3));
#3=IfcSiUnit(*,.LENGTHUNIT.,.MILLI.,.METRE.);
ENDSEC;
END-ISO-10303-21;
"#;
    let mut decoder = EntityDecoder::new(content);
    assert_eq!(decoder.length_unit_scale(), 0.001);
}

/// `plane_angle_to_radians` has the same scanner-comparison bug — cover it
/// separately rather than assuming the `length_unit_scale` fix carries over.
/// DEGREE fixture per `units_tests::test_extract_plane_angle_degree`, with
/// all keywords lowercased.
#[test]
fn plane_angle_to_radians_lowercase_keywords() {
    let content = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Test'),'2;1');
FILE_NAME('test.ifc','2024-01-01',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=ifcproject('guid',$,'Test',$,$,$,$,(#2),#3);
#2=ifcgeometricrepresentationcontext($,'Model',3,1.E-5,#4,$);
#3=ifcunitassignment((#5,#10));
#4=ifcaxis2placement3d(#7,$,$);
#5=ifcsiunit(*,.LENGTHUNIT.,$,.METRE.);
#7=ifccartesianpoint((0.,0.,0.));
#8=ifcsiunit(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#9=ifcmeasurewithunit(ifcratiomeasure(0.0174532925199433),#8);
#10=ifcconversionbasedunit(#11,.PLANEANGLEUNIT.,'DEGREE',#9);
#11=ifcdimensionalexponents(0,0,0,0,0,0,0);
ENDSEC;
END-ISO-10303-21;
"#;
    let mut decoder = EntityDecoder::new(content);
    let scale = decoder.plane_angle_to_radians();
    assert!(
        (scale - 0.0174532925199433).abs() < 1e-9,
        "expected 0.01745… for DEGREE, got {scale}"
    );
}

/// Every hand-rolled whitespace skip in the raw-byte readers took only
/// `' ' | '\n' | '\r'`, leaving out TAB, vertical tab and form feed, all three
/// legal ISO 10303-21 separators and all three in `is_step_space`, the one
/// predicate the scanner uses (its doc comment cites #3733: a form feed
/// silently dropping an entity). The nom decoder read the same bytes fine.
///
/// Four of the eight sites had nothing past the skip that tolerated a stray
/// byte, and the callers hide the refusal: `processors/helpers.rs` uses `?`,
/// `brep/faceted.rs` uses `None => continue`, so the face is dropped with
/// nothing said. Each is asserted on its own line so a single site reverting
/// names itself:
///   * `get_face_bound_fast`, before the loop ref: `(\t#4` refused the bound.
///   * `get_face_bound_fast`, before the orientation: `,\t.F.)` fell through
///     to the default and read as `true`, an inverted face.
///   * `parse_next_float` (under `get_cartesian_point_fast`) and
///     `parse_float_inline` (under `get_polyloop_coords_cached`):
///     `fast_float2` does not skip leading whitespace, so `\t1.` refused the
///     point.
///
/// The other sites (the two list readers, `get_polyloop_coords_cached_into`'s
/// own loop) are `StepRecord` readers since F4-3, which skip trivia with the
/// same predicate; their lines here are the control, not a regression.
#[test]
fn fast_readers_accept_every_step_whitespace_byte_3733() {
    for ws in ["\t", "\x0b", "\x0c", " "] {
        let content = format!(
            "#1=IFCCARTESIANPOINT(({ws}1.,{ws}2.,{ws}3.));\n\
             #2=IFCCARTESIANPOINT(({ws}4.,{ws}5.,{ws}6.));\n\
             #3=IFCCARTESIANPOINT(({ws}7.,{ws}8.,{ws}9.));\n\
             #4=IFCPOLYLOOP(({ws}#1,{ws}#2,{ws}#3));\n\
             #5=IFCFACEOUTERBOUND({ws}#4,{ws}.F.);\n"
        );
        let mut decoder = EntityDecoder::new(&content);
        assert_eq!(decoder.get_face_bound_fast(5), Some((4, false, true)), "ws {ws:?}");
        assert_eq!(decoder.get_cartesian_point_fast(1), Some((1., 2., 3.)), "ws {ws:?}");
        assert_eq!(
            decoder.get_polyloop_coords_cached(4),
            Some(vec![(1., 2., 3.), (4., 5., 6.), (7., 8., 9.)]),
            "ws {ws:?}"
        );
        // Control: never refused, now on the shared predicate.
        assert_eq!(decoder.get_polyloop_point_ids_fast(4), Some(vec![1, 2, 3]), "ws {ws:?}");
        assert_eq!(decoder.get_entity_ref_list_fast(4), Some(vec![1, 2, 3]), "ws {ws:?}");
    }
}

/// #4697: an installed index span past the content is refused, not a panic.
#[test]
fn issue_4697_an_index_span_past_the_content_is_refused_not_a_panic() {
    let content = "\
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCCARTESIANPOINT((1.,0.,0.));
#3=IFCCARTESIANPOINT((1.,1.,0.));
#4=IFCPOLYLOOP((#1,#2,#3));
";
    let spans = crate::build_entity_index(content);
    let ids = [1u32, 2, 3, 4];
    let starts: Vec<u32> = ids.iter().map(|id| spans[id].0 as u32).collect();
    let mut lengths: Vec<u32> = ids.iter().map(|id| (spans[id].1 - spans[id].0) as u32).collect();
    lengths[2] = 1000; // #3 runs past the end of the content
    let index = crate::ColumnarEntityIndex::from_columns(&ids, &starts, &lengths).unwrap();
    let mut decoder = EntityDecoder::with_arc_columnar_index(content, Arc::new(index));

    let (s1, e1) = spans[&1];
    assert_eq!(decoder.get_raw_bytes(1), Some(&content.as_bytes()[s1..e1]), "sanity: in-range span");
    assert_eq!(decoder.get_raw_bytes(3), None);
    assert_eq!(decoder.get_polyloop_coords_cached(3), None, "the loop's own span");
    assert_eq!(decoder.get_polyloop_coords_cached(4), None, "a point's span");
    let named = decoder.decode_by_id(3).unwrap_err().to_string();
    assert!(named.contains("invalid byte span"), "{named}");
}

/// #5266: a dropped comma corrupts one STEP numeric literal into two, e.g.
/// `1.52.3` for what was meant to be `1.52,3`. `fast_float2::parse_partial`
/// happily parses the `1.52` prefix and reports it consumed, leaving `.3` to
/// be read as the START of the next coordinate -- so every later component
/// shifts by one position instead of the record being refused. The nom
/// tokenizer's `float` combinator requires the whole token to match the STEP
/// grammar, so `decode_by_id` already refuses the same input; this test pins
/// that the raw-byte fast readers (`parse_next_float` under
/// `get_cartesian_point_fast`, and its `fast_parse.rs` counterparts) must
/// refuse it too instead of fabricating a shifted point.
#[test]
fn issue_5266_corrupted_literal_is_refused_not_split_into_two_coordinates() {
    let content = "#1=IFCCARTESIANPOINT((1.52.3,4.0,5.0));\n";
    let mut decoder = EntityDecoder::new(content);

    // The full tokenizer already refuses a malformed record.
    assert!(decoder.decode_by_id(1).is_err(), "the nom tokenizer should refuse the corrupted literal");

    // The fast path must now agree, not fabricate `(1.52, 0.3, 4.0)`.
    assert_eq!(
        decoder.get_cartesian_point_fast(1),
        None,
        "the fast reader must refuse a corrupted literal instead of splitting it into two coordinates"
    );
}

/// #5266, pinning the other raw-byte float reader independently:
/// `get_polyloop_coords_cached` (`decoder/fast_buffers.rs`) reads each point
/// through `parse_cartesian_point_inline`, which calls `parse_float_inline`
/// -- a separate function from `parse_next_float` above, sharing the same
/// missing-delimiter-check shape. A corrupted literal on the middle point of
/// a loop must refuse that point instead of fabricating a shifted one.
#[test]
fn issue_5266_polyloop_cached_reader_also_refuses_a_corrupted_literal() {
    let content = "\
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCCARTESIANPOINT((1.52.3,4.0,5.0));
#3=IFCCARTESIANPOINT((1.,1.,0.));
#4=IFCPOLYLOOP((#1,#2,#3));
";
    let mut decoder = EntityDecoder::new(content);
    assert_eq!(
        decoder.get_polyloop_coords_cached(4),
        None,
        "a corrupted literal on one loop point must refuse the whole loop, not fabricate a shifted point"
    );
}

/// #5266 follow-up: the fast point reader agrees with the full tokenizer on
/// every edge the first fix left open. `nan`/`inf` are not STEP literals, a
/// corrupt LAST value must refuse the point rather than default z to 0, a
/// legal comment after z must keep z, and only a genuine 2D point (list
/// closes after y) defaults z.
#[test]
fn issue_5266_fast_point_reader_matches_the_tokenizer_on_every_edge() {
    type Point = Option<(f64, f64, f64)>;
    let cases: &[(&str, Point)] = &[
        ("(NaN,1.,2.)", None),
        ("(inf,1.,2.)", None),
        ("(1.,2.,infinity)", None),
        ("(1.,2.,3.x)", None),
        ("(1.,2.,1.52.3)", None),
        ("(1.,2.,)", None),
        ("(1.,2.,3.,4.)", None),
        ("(1.52 .3,4.,5.)", None),
        ("(1.52/* c */.3,4.,5.)", None),
        ("(1.,2.,3./* c */)", Some((1.0, 2.0, 3.0))),
        ("( 1. /* a */ , 2. ,3. )", Some((1.0, 2.0, 3.0))),
        ("(1.,2.)", Some((1.0, 2.0, 0.0))),
        ("(+1.5,.5,-1.E2)", Some((1.5, 0.5, -100.0))),
    ];
    for &(coords, expected) in cases {
        let content = format!("#1=IFCCARTESIANPOINT({coords});\n");
        let mut decoder = EntityDecoder::new(&content);
        assert_eq!(decoder.get_cartesian_point_fast(1), expected, "{coords}");
    }
}

/// #7689 (CORE-11): keyword case is not significant (#4497), but the face
/// bound reader looked for the bytes `OUTER` in the raw type name, so a
/// CamelCase `IfcFaceOuterBound` read as an inner bound and the faceted brep
/// took the first bound listed as the outer one.
#[test]
fn get_face_bound_fast_reads_the_outer_bound_keyword_in_any_case_7689() {
    for keyword in ["IFCFACEOUTERBOUND", "IfcFaceOuterBound", "ifcfaceouterbound", " IfcFaceOuterBound ", "IfcFaceOuterBound\t"] {
        let content = format!("#5={keyword}(#4,.T.);\n");
        let mut decoder = EntityDecoder::new(&content);
        assert_eq!(decoder.get_face_bound_fast(5), Some((4, true, true)), "{keyword:?}");
    }
    for keyword in ["IFCFACEBOUND", "IfcFaceBound"] {
        let content = format!("#5={keyword}(#4,.F.);\n");
        let mut decoder = EntityDecoder::new(&content);
        assert_eq!(decoder.get_face_bound_fast(5), Some((4, false, false)), "{keyword:?}");
    }
    // Trivia around the keyword is legal (#3789) and must not hide it: a
    // comment-blind slice between `=` and `(` read these as inner bounds.
    for record in [
        "#5=IFCFACEOUTERBOUND/* c */(#4,.T.);",
        "#5=IFCFACEOUTERBOUND /* c */ (#4,.T.);",
        "#5=/* c */IFCFACEOUTERBOUND(#4,.T.);",
        "#5= /* ( */ IfcFaceOuterBound /* ) */ (#4,.T.);",
    ] {
        let mut decoder = EntityDecoder::new(record);
        assert_eq!(decoder.get_face_bound_fast(5), Some((4, true, true)), "{record}");
    }
    // The uppercase prefix fast path still requires the whole keyword.
    for record in ["#5=IFCFACEOUTERBOUNDX(#4,.T.);", "#5=IFCFACEBOUNDOUTER(#4,.T.);"] {
        let mut decoder = EntityDecoder::new(record);
        assert_eq!(decoder.get_face_bound_fast(5), Some((4, true, false)), "{record}");
    }
    let mut decoder = EntityDecoder::new("#5=IFCFACEBOUND/* OUTER */(#4,.T.);");
    assert_eq!(decoder.get_face_bound_fast(5), Some((4, true, false)), "a comment never names the type");
}

/// #7678 (S6a): a STRICT (geometry) decoder refuses an overflowing literal in
/// the full decode, and the fast cartesian-point and coordinate-list paths
/// refuse it in every mode, so no geometry reader is handed an infinity. The
/// default decoder is LOSSLESS, as before #7678, so a data reader that is not
/// opted in still reads the record. `-0.` keeps its sign bit throughout.
#[test]
fn every_float_reader_refuses_an_overflowing_literal_and_keeps_negative_zero() {
    let content = "\
#1=IFCCARTESIANPOINT((1.E400,0.,0.));
#2=IFCCARTESIANPOINT((-0.,0.,0.));
#3=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.E39,0.,0.)));
#4=IFCCARTESIANPOINTLIST3D(((-0.,0.,0.),(1.E38,0.,0.)));
#5=IFCDOOR('g',$,'D',$,$,$,$,$,1.E400,0.9,$,$,$);
#6=IFCPOLYLOOP((#2,#1,#2));
";
    // Default: lossless, nothing refused or counted.
    let mut lossless = EntityDecoder::new(content);
    assert!(!lossless.strict_reals());
    let kept = lossless.decode_by_id(1).expect("lossless by default");
    assert_eq!(kept.get_list(0).and_then(|l| l[0].as_float()), Some(f64::INFINITY));
    assert_eq!(lossless.refused_records(), 0);

    let mut decoder = EntityDecoder::new(content).with_strict_reals();
    assert!(
        matches!(decoder.decode_by_id(1), Err(Error::UnrepresentableReal(1))),
        "strict full decode admitted 1.E400"
    );
    assert_eq!(decoder.refused_records(), 1, "the refusal is counted");
    assert_eq!(decoder.get_cartesian_point_fast(1), None, "fast point admitted 1.E400");

    // The D14 seam reads the same record losslessly ...
    let kept = decoder.decode_by_id_lossless(1).expect("lossless read");
    assert_eq!(kept.get_list(0).and_then(|l| l[0].as_float()), Some(f64::INFINITY));
    // ... without caching it, so geometry still sees it refused, and the
    // re-read counts the record once, not twice.
    assert!(matches!(decoder.decode_by_id(1), Err(Error::UnrepresentableReal(1))));
    assert_eq!(decoder.refused_records(), 1);

    // A product record is admitted even when strict: its overflowing
    // OverallHeight is descriptive, not geometry, and refusing it would lose
    // the door's finite mesh.
    let door = decoder.decode_by_id(5).expect("a product is admitted");
    assert_eq!(door.get_float(8), Some(f64::INFINITY));
    assert_eq!(decoder.refused_records(), 1, "an admitted product is not counted");

    // A polyloop whose fast read failed reports the counted admission
    // refusal, in either mode, so a reader can fail the item.
    assert_eq!(decoder.get_polyloop_coords_cached(6), None);
    assert!(matches!(decoder.polyloop_refusal(6), Some(Error::UnrepresentableReal(1))));
    assert_eq!(decoder.refused_records(), 1, "the same record, counted once");
    assert!(matches!(lossless.polyloop_refusal(6), Some(Error::UnrepresentableReal(1))));
    assert!(matches!(decoder.refuse_record(3), Error::UnrepresentableReal(3)));
    assert_eq!(decoder.refused_record_ids().len(), 2);
    assert_eq!(decoder.refused_records(), 2);

    let neg = decoder.decode_by_id(2).expect("-0. decodes");
    let x = neg.get_list(0).and_then(|l| l[0].as_float()).expect("x");
    assert!(x == 0.0 && x.is_sign_negative(), "{x:?}");
    let (fx, _, _) = decoder.get_cartesian_point_fast(2).expect("fast -0.");
    assert!(fx == 0.0 && fx.is_sign_negative(), "{fx:?}");

    // 1.E39 is finite in f64 but infinite in f32: the f32 list refuses it.
    let raw3 = decoder.get_raw_bytes(3).expect("raw #3").to_vec();
    assert_eq!(crate::extract_coordinate_list_from_entity(&raw3), None);
    assert_eq!(
        crate::extract_coordinate_list_from_entity_f64(&raw3).map(|v| v[3]),
        Some(1.0e39)
    );
    let raw4 = decoder.get_raw_bytes(4).expect("raw #4").to_vec();
    let list = crate::extract_coordinate_list_from_entity(&raw4).expect("finite f32 list");
    assert!(list[0] == 0.0 && list[0].is_sign_negative(), "{list:?}");
    assert_eq!(list[3], 1.0e38);
}

/// Regression tests for #13690: a malformed STEP file authoring one express id
/// twice must honor the caller's span on `decode_at` / `decode_at_with_id` /
/// `decode_and_cache` and follow the index's last-occurrence-wins rule on
/// `decode_by_id` regardless of cache warm order.
#[test]
fn duplicate_express_id_honors_caller_span_and_last_wins_13690() {
    const CONTENT: &str = concat!(
        "#1=IFCPRESENTATIONSTYLEASSIGNMENT((#2));\n",
        "#1=IFCSTYLEDITEM($,(#2),$);\n",
    );
    let mut scanner = EntityScanner::new(CONTENT.as_bytes());
    let (id1, _, s1, e1) = scanner.next_entity().expect("first #1");
    let (id2, _, s2, e2) = scanner.next_entity().expect("second #1");
    assert_eq!((id1, id2), (1, 1));

    // Order 1: fresh unindexed decoder -> decode_by_id(1) keeps the last record.
    let mut fresh = EntityDecoder::new(CONTENT);
    assert_eq!(fresh.decode_by_id(1).unwrap().ifc_type, IfcType::IfcStyledItem);
    assert_eq!(
        fresh.decode_at_with_id(1, s1, e1).unwrap().ifc_type,
        IfcType::IfcPresentationStyleAssignment
    );
    assert_eq!(
        fresh.decode_at(s1, e1).unwrap().ifc_type,
        IfcType::IfcPresentationStyleAssignment
    );
    assert_eq!(
        fresh.decode_and_cache(1, s1, e1).unwrap().ifc_type,
        IfcType::IfcPresentationStyleAssignment
    );
    assert_eq!(
        fresh.decode_by_id(1).unwrap().ifc_type,
        IfcType::IfcStyledItem,
        "earlier duplicate reads must never overwrite the canonical cache entry"
    );

    // Order 2: unindexed decoder warms span 1 first, then queries span 2 and decode_by_id.
    let mut first_then_second = EntityDecoder::new(CONTENT);
    assert_eq!(
        first_then_second.decode_at_with_id(1, s1, e1).unwrap().ifc_type,
        IfcType::IfcPresentationStyleAssignment
    );
    assert_eq!(
        first_then_second.decode_at_with_id(1, s2, e2).unwrap().ifc_type,
        IfcType::IfcStyledItem
    );
    assert_eq!(
        first_then_second.decode_at_with_id(1, s1, e1).unwrap().ifc_type,
        IfcType::IfcPresentationStyleAssignment
    );
    assert_eq!(
        first_then_second.decode_by_id(1).unwrap().ifc_type,
        IfcType::IfcStyledItem
    );

    // Order 3: unindexed decoder warms span 1 ONLY, then calls decode_by_id(1) directly.
    let mut first_then_by_id = EntityDecoder::new(CONTENT);
    assert_eq!(
        first_then_by_id.decode_at_with_id(1, s1, e1).unwrap().ifc_type,
        IfcType::IfcPresentationStyleAssignment
    );
    assert_eq!(
        first_then_by_id.decode_by_id(1).unwrap().ifc_type,
        IfcType::IfcStyledItem,
        "decode_by_id must match the index's last-occurrence-wins rule even after warming span 1"
    );
    assert_eq!(
        first_then_by_id.decode_at_with_id(1, s1, e1).unwrap().ifc_type,
        IfcType::IfcPresentationStyleAssignment
    );

    // Order 4: pre-indexed decoder (hash + columnar) in both span orders and decode_and_cache.
    let hash_index = Arc::new(build_entity_index(CONTENT));
    let columnar_index = Arc::new(crate::ColumnarEntityIndex::from_scan(CONTENT.as_bytes()).unwrap());
    for mut decoder in [
        EntityDecoder::with_arc_index(CONTENT, Arc::clone(&hash_index)),
        EntityDecoder::with_arc_columnar_index(CONTENT, Arc::clone(&columnar_index)),
    ] {
        // Earlier span first: must return span 1 and NOT seed the canonical cache.
        assert_eq!(
            decoder.decode_and_cache(1, s1, e1).unwrap().ifc_type,
            IfcType::IfcPresentationStyleAssignment
        );
        assert_eq!(decoder.cache_size(), 0);
        // Canonical span second: returns span 2 and caches it.
        assert_eq!(
            decoder.decode_and_cache(1, s2, e2).unwrap().ifc_type,
            IfcType::IfcStyledItem
        );
        assert_eq!(decoder.cache_size(), 1);
        // Re-reading span 1 via decode_and_cache / decode_at_with_id / decode_at still returns span 1.
        assert_eq!(
            decoder.decode_and_cache(1, s1, e1).unwrap().ifc_type,
            IfcType::IfcPresentationStyleAssignment
        );
        assert_eq!(
            decoder.decode_at_with_id(1, s1, e1).unwrap().ifc_type,
            IfcType::IfcPresentationStyleAssignment
        );
        assert_eq!(
            decoder.decode_at(s1, e1).unwrap().ifc_type,
            IfcType::IfcPresentationStyleAssignment
        );
        assert_eq!(decoder.decode_by_id(1).unwrap().ifc_type, IfcType::IfcStyledItem);
    }
}

/// Regression for #13690 review finding 3: an explicit canonical `decode_at`
/// on an indexed decoder must not overwrite an override installed via
/// `inject_shared_cache`.
#[test]
fn indexed_decode_at_does_not_overwrite_injected_override_13690() {
    let source = b"DATA;#1=IFCWALL();";
    let (_, _, start, end) = EntityScanner::new(source).next_entity().unwrap();
    let mut foreign = EntityDecoder::new(b"DATA;#1=IFCBEAM();");
    let beam = foreign.decode_by_id(1).unwrap();
    let mut overrides = FxHashMap::default();
    overrides.insert(1, Arc::new(beam));

    let mut decoder = EntityDecoder::with_index(source, build_entity_index(source));
    decoder.inject_shared_cache(&overrides);
    assert_eq!(decoder.decode_by_id(1).unwrap().ifc_type, IfcType::IfcBeam);
    assert_eq!(decoder.decode_at(start, end).unwrap().ifc_type, IfcType::IfcWall);
    assert_eq!(
        decoder.decode_by_id(1).unwrap().ifc_type,
        IfcType::IfcBeam,
        "explicit canonical decode_at must preserve the injected override"
    );
}

/// Additional #13690 edge cases: index replacement after canonical caching,
/// dense and sparse index variants, and strict refusal on duplicate IDs.
#[test]
fn duplicate_express_id_index_replacement_dense_sparse_and_strict_refusal_13690() {
    const CONTENT: &str = concat!(
        "#1=IFCPRESENTATIONSTYLEASSIGNMENT((#2));\n",
        "#1=IFCSTYLEDITEM($,(#2),$);\n",
    );
    let mut scanner = EntityScanner::new(CONTENT.as_bytes());
    let (_, _, s1, e1) = scanner.next_entity().unwrap();
    let (_, _, s2, e2) = scanner.next_entity().unwrap();

    // 1. Canonical entry followed by set_entity_index replacing #1's span.
    let mut idx_first = EntityIndex::default();
    idx_first.insert(1, (s1, e1));
    let mut idx_second = EntityIndex::default();
    idx_second.insert(1, (s2, e2));

    let mut decoder = EntityDecoder::with_index(CONTENT, idx_first);
    assert_eq!(
        decoder.decode_by_id(1).unwrap().ifc_type,
        IfcType::IfcPresentationStyleAssignment
    );
    decoder.set_entity_index(Arc::new(idx_second));
    assert_eq!(
        decoder.decode_by_id(1).unwrap().ifc_type,
        IfcType::IfcStyledItem,
        "index replacement must revalidate previously canonical entries"
    );

    // 2. DenseEntityIndex variant (needs >= 4 dense ids to satisfy the dense-array budget).
    let dense_content = concat!(
        "#0=IFCCARTESIANPOINT((0.,0.,0.));\n",
        "#1=IFCPRESENTATIONSTYLEASSIGNMENT((#2));\n",
        "#1=IFCSTYLEDITEM($,(#2),$);\n",
        "#2=IFCWALL();\n",
        "#3=IFCBEAM();\n",
    );
    let mut ds = EntityScanner::new(dense_content.as_bytes());
    let _ = ds.next_entity().unwrap(); // #0
    let (_, _, ds1, de1) = ds.next_entity().unwrap(); // first #1
    let col = crate::ColumnarEntityIndex::from_scan(dense_content.as_bytes()).unwrap();
    let dense = Arc::new(
        crate::DenseEntityIndex::try_from_columns(col.ids(), col.starts(), col.lengths()).unwrap(),
    );
    let mut dense_dec = EntityDecoder::new(dense_content);
    dense_dec.set_dense_index(dense);
    assert_eq!(
        dense_dec.decode_at_with_id(1, ds1, de1).unwrap().ifc_type,
        IfcType::IfcPresentationStyleAssignment
    );
    assert_eq!(dense_dec.cache_size(), 0);
    assert_eq!(dense_dec.decode_by_id(1).unwrap().ifc_type, IfcType::IfcStyledItem);
    assert_eq!(
        dense_dec.decode_at_with_id(1, ds1, de1).unwrap().ifc_type,
        IfcType::IfcPresentationStyleAssignment
    );

    // 3. SparseSource variant: preamble holds both #1 records; SparseIndex keeps last-wins (s2..e2).
    let sparse = crate::SparseSource::new(CONTENT.as_bytes().to_vec());
    let (sp1_s, sp1_e) = (s1, e1);
    let arena = sparse.bytes();
    let sparse_idx = sparse.index();
    let (sp2_s, sp2_e) = sparse_idx.peek(1).unwrap();
    let mut sparse_dec = EntityDecoder::with_sparse_index(arena.as_slice(), sparse_idx);
    assert_eq!(
        sparse_dec.decode_at_with_id(1, sp1_s, sp1_e).unwrap().ifc_type,
        IfcType::IfcPresentationStyleAssignment
    );
    assert_eq!(sparse_dec.cache_size(), 0);
    assert_eq!(sparse_dec.decode_by_id(1).unwrap().ifc_type, IfcType::IfcStyledItem);
    assert_eq!(
        sparse_dec.decode_at_with_id(1, sp2_s, sp2_e).unwrap().ifc_type,
        IfcType::IfcStyledItem
    );
    assert_eq!(
        sparse_dec.decode_at_with_id(1, sp1_s, sp1_e).unwrap().ifc_type,
        IfcType::IfcPresentationStyleAssignment
    );

    // 4. Unindexed strict decoder: warming earlier valid #1 cannot bypass
    // strict refusal of a canonical overflowing #1, and evicts the earlier #1.
    const OVERFLOW: &str = concat!(
        "#1=IFCWALL();\n",
        "#1=IFCCARTESIANPOINT((1.E400,0.,0.));\n",
    );
    let (_, _, os1, oe1) = EntityScanner::new(OVERFLOW.as_bytes()).next_entity().unwrap();
    let mut strict = EntityDecoder::new(OVERFLOW).with_strict_reals();
    assert_eq!(strict.decode_at_with_id(1, os1, oe1).unwrap().ifc_type, IfcType::IfcWall);
    assert_eq!(strict.cache_size(), 1);
    assert!(matches!(
        strict.decode_by_id(1),
        Err(Error::UnrepresentableReal(1))
    ));
    assert_eq!(
        strict.cache_size(),
        0,
        "stale earlier duplicate must be evicted once canonical span is known"
    );
    assert!(matches!(
        strict.decode_by_id(1),
        Err(Error::UnrepresentableReal(1))
    ));
}

/// Regression for #13980 review (`partial-state-clear`): replacing the active
/// entity index via `set_entity_index`, `set_columnar_index`, or
/// `set_dense_index` must clear id-keyed point, placement, and linear-basis
/// memos so they never disagree with `decode_by_id` on duplicate express IDs.
#[test]
fn index_replacement_invalidates_point_placement_and_linear_caches_13690() {
    const CONTENT: &str = concat!(
        "#0=IFCCARTESIANPOINT((0.,0.,0.));\n",
        "#1=IFCCARTESIANPOINT((1.,2.,3.));\n",
        "#1=IFCCARTESIANPOINT((9.,8.,7.));\n",
        "#2=IFCPOLYLOOP((#1,#1,#1));\n",
        "#3=IFCWALL();\n",
    );
    let mut scanner = EntityScanner::new(CONTENT.as_bytes());
    let (_, _, s0, e0) = scanner.next_entity().unwrap();
    let (_, _, p1_s, p1_e) = scanner.next_entity().unwrap();
    let (_, _, p2_s, p2_e) = scanner.next_entity().unwrap();
    let (_, _, s2, e2) = scanner.next_entity().unwrap();
    let (_, _, s3, e3) = scanner.next_entity().unwrap();

    let mut first_hash = EntityIndex::default();
    first_hash.insert(0, (s0, e0));
    first_hash.insert(1, (p1_s, p1_e));
    first_hash.insert(2, (s2, e2));
    first_hash.insert(3, (s3, e3));

    let mut second_hash = first_hash.clone();
    second_hash.insert(1, (p2_s, p2_e));

    let ids = vec![0u32, 1, 2, 3];
    let second_starts = vec![s0 as u32, p2_s as u32, s2 as u32, s3 as u32];
    let second_lens = vec![
        (e0 - s0) as u32,
        (p2_e - p2_s) as u32,
        (e2 - s2) as u32,
        (e3 - s3) as u32,
    ];
    let second_col = Arc::new(
        crate::ColumnarEntityIndex::from_columns(&ids, &second_starts, &second_lens).unwrap(),
    );
    let second_dense = Arc::new(
        crate::DenseEntityIndex::try_from_columns(&ids, &second_starts, &second_lens).unwrap(),
    );

    for kind in ["hash", "columnar", "dense"] {
        let mut decoder = EntityDecoder::with_index(CONTENT, first_hash.clone());
        assert_eq!(
            decoder.get_polyloop_coords_cached(2).unwrap(),
            vec![(1., 2., 3.); 3],
            "{kind}: initial polyloop read uses first #1"
        );
        decoder.cache_placement_transform(1, [1.; 16]);
        decoder.cache_linear_basis(1, Arc::new(42u32));

        match kind {
            "hash" => decoder.set_entity_index(Arc::new(second_hash.clone())),
            "columnar" => decoder.set_columnar_index(Arc::clone(&second_col)),
            "dense" => decoder.set_dense_index(Arc::clone(&second_dense)),
            _ => unreachable!(),
        }

        let decoded = decoder.decode_by_id(1).unwrap();
        let coords = decoded.get_list(0).unwrap();
        assert_eq!(coords[0].as_float(), Some(9.), "{kind}: decode_by_id uses second #1");
        assert_eq!(
            decoder.get_polyloop_coords_cached(2).unwrap(),
            vec![(9., 8., 7.); 3],
            "{kind}: point_cache must not serve stale first #1 after index replacement"
        );
        assert_eq!(
            decoder.get_placement_transform_cached(1),
            None,
            "{kind}: placement_transform_cache must clear on index replacement"
        );
        assert!(
            decoder.get_linear_basis_cached(1).is_none(),
            "{kind}: linear_basis_cache must clear on index replacement"
        );
    }
}

/// Regression for #13980 review: replacing the active entity index must also
/// invalidate cached unit scales, local styled-item inverse lookups, and
/// site-placement memos (detached `grid_axis_index`).
#[test]
fn index_replacement_invalidates_unit_scales_styled_items_and_site_placements_13690() {
    // 1. Unit scales (length + plane angle) across hash, columnar, and dense setters.
    const UNITS_CONTENT: &str = concat!(
        "#0=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n",
        "#1=IFCPROJECT('g',$,'P',$,$,$,$,$,#4);\n",
        "#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n",
        "#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n",
        "#3=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n",
        "#3=IFCCONVERSIONBASEDUNIT(#0,.PLANEANGLEUNIT.,'DEGREE',#5);\n",
        "#4=IFCUNITASSIGNMENT((#2,#3));\n",
        "#5=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.017453292519943295),#6);\n",
        "#6=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n",
    );
    let mut s = EntityScanner::new(UNITS_CONTENT.as_bytes());
    let (_, _, s0, e0) = s.next_entity().unwrap();
    let (_, _, s1, e1) = s.next_entity().unwrap();
    let (_, _, u2a_s, u2a_e) = s.next_entity().unwrap();
    let (_, _, u2b_s, u2b_e) = s.next_entity().unwrap();
    let (_, _, u3a_s, u3a_e) = s.next_entity().unwrap();
    let (_, _, u3b_s, u3b_e) = s.next_entity().unwrap();
    let (_, _, s4, e4) = s.next_entity().unwrap();
    let (_, _, s5, e5) = s.next_entity().unwrap();
    let (_, _, s6, e6) = s.next_entity().unwrap();

    let mut first_units = EntityIndex::default();
    for (id, span) in [
        (0, (s0, e0)),
        (1, (s1, e1)),
        (2, (u2a_s, u2a_e)),
        (3, (u3a_s, u3a_e)),
        (4, (s4, e4)),
        (5, (s5, e5)),
        (6, (s6, e6)),
    ] {
        first_units.insert(id, span);
    }
    let mut second_units = first_units.clone();
    second_units.insert(2, (u2b_s, u2b_e));
    second_units.insert(3, (u3b_s, u3b_e));

    let u_ids = vec![0u32, 1, 2, 3, 4, 5, 6];
    let u_starts: Vec<u32> = u_ids.iter().map(|id| second_units[id].0 as u32).collect();
    let u_lens: Vec<u32> = u_ids
        .iter()
        .map(|id| (second_units[id].1 - second_units[id].0) as u32)
        .collect();
    let second_col =
        Arc::new(crate::ColumnarEntityIndex::from_columns(&u_ids, &u_starts, &u_lens).unwrap());
    let second_dense =
        Arc::new(crate::DenseEntityIndex::try_from_columns(&u_ids, &u_starts, &u_lens).unwrap());

    for kind in ["hash", "columnar", "dense"] {
        let mut decoder = EntityDecoder::with_index(UNITS_CONTENT, first_units.clone());
        assert!((decoder.length_unit_scale() - 1.0).abs() < 1e-12, "{kind}: initial metre");
        assert!((decoder.plane_angle_to_radians() - 1.0).abs() < 1e-12, "{kind}: initial radian");
        match kind {
            "hash" => decoder.set_entity_index(Arc::new(second_units.clone())),
            "columnar" => decoder.set_columnar_index(Arc::clone(&second_col)),
            "dense" => decoder.set_dense_index(Arc::clone(&second_dense)),
            _ => unreachable!(),
        }
        assert!(
            (decoder.length_unit_scale() - 0.001).abs() < 1e-12,
            "{kind}: length_unit_scale must re-resolve to millimetres after index replacement"
        );
        assert!(
            (decoder.plane_angle_to_radians() - std::f64::consts::PI / 180.0).abs() < 1e-12,
            "{kind}: plane_angle_to_radians must re-resolve to degrees after index replacement"
        );
    }

    // 2. Local styled_item_index OnceLock across hash and dense replacements.
    const STYLED_CONTENT: &str = concat!(
        "#0=IFCCARTESIANPOINT((0.,0.,0.));\n",
        "#1=IFCSTYLEDITEM(#2,(#3),$);\n",
        "#1=IFCCOLOURRGB($,0.2,0.4,0.6);\n",
        "#2=IFCWALL();\n",
        "#3=IFCSURFACESTYLE('s',.BOTH.,());\n",
    );
    let mut ss = EntityScanner::new(STYLED_CONTENT.as_bytes());
    let (_, _, st0_s, st0_e) = ss.next_entity().unwrap();
    let (_, _, st1a_s, st1a_e) = ss.next_entity().unwrap();
    let (_, _, st1b_s, st1b_e) = ss.next_entity().unwrap();
    let (_, _, st2_s, st2_e) = ss.next_entity().unwrap();
    let (_, _, st3_s, st3_e) = ss.next_entity().unwrap();

    let mut styled_first = EntityIndex::default();
    for (id, span) in [
        (0, (st0_s, st0_e)),
        (1, (st1a_s, st1a_e)),
        (2, (st2_s, st2_e)),
        (3, (st3_s, st3_e)),
    ] {
        styled_first.insert(id, span);
    }
    let mut styled_second = styled_first.clone();
    styled_second.insert(1, (st1b_s, st1b_e));
    let st_ids = vec![0u32, 1, 2, 3];
    let st_starts: Vec<u32> = st_ids.iter().map(|id| styled_second[id].0 as u32).collect();
    let st_lens: Vec<u32> = st_ids
        .iter()
        .map(|id| (styled_second[id].1 - styled_second[id].0) as u32)
        .collect();
    let styled_second_dense = Arc::new(
        crate::DenseEntityIndex::try_from_columns(&st_ids, &st_starts, &st_lens).unwrap(),
    );

    for kind in ["hash", "dense"] {
        let mut decoder = EntityDecoder::with_index(STYLED_CONTENT, styled_first.clone());
        assert_eq!(decoder.styled_item_ids(2).unwrap(), &[1], "{kind}: initial styled item");
        match kind {
            "hash" => decoder.set_entity_index(Arc::new(styled_second.clone())),
            "dense" => decoder.set_dense_index(Arc::clone(&styled_second_dense)),
            _ => unreachable!(),
        }
        assert!(
            decoder
                .styled_item_ids(2)
                .unwrap_err()
                .to_string()
                .contains("overwritten entity id"),
            "{kind}: local styled_item_index must reset on index replacement"
        );
    }

    // 3. Site placements (grid_axis_index) across hash index replacement.
    const SITE_CONTENT: &str = concat!(
        "#1=IFCSITE('a',$,'SiteA',$,$,#2,$,$,.ELEMENT.,$,$,$,$,$);\n",
        "#1=IFCSITE('b',$,'SiteB',$,$,#3,$,$,.ELEMENT.,$,$,$,$,$);\n",
        "#2=IFCLOCALPLACEMENT($,$);\n",
        "#3=IFCLOCALPLACEMENT($,$);\n",
    );
    let mut site_s = EntityScanner::new(SITE_CONTENT.as_bytes());
    let (_, _, sa_s, sa_e) = site_s.next_entity().unwrap();
    let (_, _, sb_s, sb_e) = site_s.next_entity().unwrap();
    let (_, _, p2_s, p2_e) = site_s.next_entity().unwrap();
    let (_, _, p3_s, p3_e) = site_s.next_entity().unwrap();

    let mut site_first = EntityIndex::default();
    site_first.insert(1, (sa_s, sa_e));
    site_first.insert(2, (p2_s, p2_e));
    site_first.insert(3, (p3_s, p3_e));
    let mut site_second = site_first.clone();
    site_second.insert(1, (sb_s, sb_e));

    let mut site_dec = EntityDecoder::with_index(SITE_CONTENT, site_first.clone());
    assert!(site_dec.is_site_placement(2));
    assert!(!site_dec.is_site_placement(3));
    site_dec.set_entity_index(Arc::new(site_second.clone()));
    assert!(
        !site_dec.is_site_placement(2),
        "old site placement must not persist after hash index replacement"
    );
    assert!(
        site_dec.is_site_placement(3),
        "new site placement must resolve after hash index replacement"
    );

    // 4. Weak reference to an empty grid_axis_index must still detach on hash replacement.
    let shared_grid = Arc::new(crate::GridAxisIndex::default());
    let weak_grid = Arc::downgrade(&shared_grid);
    let mut weak_dec = EntityDecoder::with_index(SITE_CONTENT, site_first.clone());
    weak_dec.set_grid_axis_index(shared_grid);
    // Only `weak_dec` holds a strong ref now, plus `weak_grid` holds a Weak ref.
    weak_dec.set_entity_index(Arc::new(site_second.clone()));
    assert!(
        weak_grid.upgrade().is_none(),
        "set_entity_index must detach grid_axis_index when Weak references exist"
    );
    assert!(weak_dec.is_site_placement(3));
    assert!(!weak_dec.is_site_placement(2));

    // 5. Injected IfcSite overrides must never contaminate shared Columnar/Dense
    // GridAxisIndex site_placements caches (in either override-first or clean-first order).
    let mut override_donor = EntityDecoder::new(SITE_CONTENT);
    let site_a = override_donor.decode_at(sa_s, sa_e).unwrap();
    let mut site_override = FxHashMap::default();
    site_override.insert(1, Arc::new(site_a));

    let s_ids = vec![0u32, 1, 2, 3];
    let s_starts = vec![p2_s as u32, sb_s as u32, p2_s as u32, p3_s as u32];
    let s_lens = vec![
        (p2_e - p2_s) as u32,
        (sb_e - sb_s) as u32,
        (p2_e - p2_s) as u32,
        (p3_e - p3_s) as u32,
    ];
    for kind in ["columnar", "dense"] {
        let col = Arc::new(crate::ColumnarEntityIndex::from_columns(&s_ids, &s_starts, &s_lens).unwrap());
        let dense = Arc::new(crate::DenseEntityIndex::try_from_columns(&s_ids, &s_starts, &s_lens).unwrap());

        // Override-first: overridden decoder must not publish #2 into shared index.
        let mut dec_override = EntityDecoder::new(SITE_CONTENT);
        dec_override.inject_shared_cache(&site_override);
        let mut dec_clean = EntityDecoder::new(SITE_CONTENT);
        match kind {
            "columnar" => {
                dec_override.set_columnar_index(Arc::clone(&col));
                dec_clean.set_columnar_index(Arc::clone(&col));
            }
            "dense" => {
                dec_override.set_dense_index(Arc::clone(&dense));
                dec_clean.set_dense_index(Arc::clone(&dense));
            }
            _ => unreachable!(),
        }
        assert!(dec_override.is_site_placement(2), "{kind}: override sees #2");
        assert!(!dec_override.is_site_placement(3), "{kind}: override does not see #3");
        assert!(!dec_clean.is_site_placement(2), "{kind}: clean sibling must not inherit overridden #2");
        assert!(dec_clean.is_site_placement(3), "{kind}: clean sibling must see canonical #3");

        // Clean-first: clean decoder populates shared cache, override still sees #2.
        let mut dec_override2 = EntityDecoder::new(SITE_CONTENT);
        dec_override2.inject_shared_cache(&site_override);
        match kind {
            "columnar" => dec_override2.set_columnar_index(Arc::clone(&col)),
            "dense" => dec_override2.set_dense_index(Arc::clone(&dense)),
            _ => unreachable!(),
        }
        assert!(dec_override2.is_site_placement(2), "{kind}: override after clean warm must still see #2");
        assert!(!dec_override2.is_site_placement(3), "{kind}: override after clean warm must not see #3");
    }

    // 6. Sharing one Arc<GridAxisIndex> across two clean decoders with distinct
    // hash indexes must not cross-contaminate site placements in either order.
    for first_warms_first in [true, false] {
        let shared = Arc::new(crate::GridAxisIndex::default());
        let mut d1 = EntityDecoder::with_index(SITE_CONTENT, site_first.clone());
        let mut d2 = EntityDecoder::with_index(SITE_CONTENT, site_second.clone());
        d1.set_grid_axis_index(Arc::clone(&shared));
        d2.set_grid_axis_index(Arc::clone(&shared));

        if first_warms_first {
            assert!(d1.is_site_placement(2), "d1 sees #2");
            assert!(!d1.is_site_placement(3), "d1 does not see #3");
            assert!(!d2.is_site_placement(2), "d2 must not inherit d1's #2 across distinct hash index");
            assert!(d2.is_site_placement(3), "d2 must resolve its own #3");
        } else {
            assert!(d2.is_site_placement(3), "d2 sees #3");
            assert!(!d2.is_site_placement(2), "d2 does not see #2");
            assert!(!d1.is_site_placement(3), "d1 must not inherit d2's #3 across distinct hash index");
            assert!(d1.is_site_placement(2), "d1 must resolve its own #2");
        }
    }
}

#[test]
fn injected_override_does_not_bypass_invalid_or_duplicate_spans_13690() {
    const CONTENT: &str = concat!(
        "#1=IFCWALL('w',$,'Wall',$,$,$,$,$,$);\n",
        "#1=IFCBEAM('b',$,'Beam',$,$,$,$,$,$);\n",
    );
    let mut scanner = EntityScanner::new(CONTENT.as_bytes());
    let (_, _, wall_s, wall_e) = scanner.next_entity().unwrap();
    let (_, _, beam_s, beam_e) = scanner.next_entity().unwrap();

    // Synthesize an override (IfcSlab) installed for indexed id #1 and for
    // cache-only authored id #104 (absent from the index).
    const OVERRIDE_SRC: &str = "#1=IFCSLAB('s',$,'Override',$,$,$,$,$,$);#104=IFCCOLUMN('c',$,'Authored',$,$,$,$,$,$);";
    let mut donor = EntityDecoder::new(OVERRIDE_SRC);
    let slab_override = donor.decode_by_id(1).unwrap();
    let authored_override = donor.decode_by_id(104).unwrap();
    let mut injected = FxHashMap::default();
    injected.insert(1, Arc::new(slab_override));
    injected.insert(104, Arc::new(authored_override));

    // Indexed decoder: invalid spans reject, earlier duplicate reads its own
    // record without overwriting the override, and cache-only (0, 0) resolves.
    let mut indexed = EntityDecoder::with_index(CONTENT, build_entity_index(CONTENT));
    indexed.inject_shared_cache(&injected);

    assert!(
        indexed.decode_at_with_id(1, usize::MAX, usize::MAX).is_err(),
        "decode_at_with_id must reject invalid spans even when an override is installed"
    );
    assert!(
        indexed.decode_and_cache(1, usize::MAX, usize::MAX).is_err(),
        "decode_and_cache must reject invalid spans even when an override is installed"
    );
    assert!(
        indexed.decode_at_with_id(1, 0, 0).is_err(),
        "indexed id with override must not treat synthetic (0, 0) as a hit"
    );
    assert_eq!(
        indexed.decode_at_with_id(1, wall_s, wall_e).unwrap().ifc_type,
        IfcType::IfcWall,
        "decode_at_with_id on earlier duplicate span must read its own record"
    );
    assert_eq!(
        indexed.decode_and_cache(1, wall_s, wall_e).unwrap().ifc_type,
        IfcType::IfcWall,
        "decode_and_cache on earlier duplicate span must read its own record"
    );
    assert_eq!(
        indexed.decode_by_id(1).unwrap().ifc_type,
        IfcType::IfcSlab,
        "explicit duplicate reads must preserve the injected override for decode_by_id"
    );
    assert_eq!(
        indexed.decode_at_with_id(1, beam_s, beam_e).unwrap().ifc_type,
        IfcType::IfcBeam,
        "decode_at_with_id on canonical span must parse explicit bytes rather than returning a spanless override"
    );
    assert_eq!(
        indexed.decode_and_cache(1, beam_s, beam_e).unwrap().ifc_type,
        IfcType::IfcBeam,
        "decode_and_cache on canonical span must parse explicit bytes rather than returning a spanless override"
    );
    assert_eq!(
        indexed.decode_by_id(1).unwrap().ifc_type,
        IfcType::IfcSlab,
        "canonical span reads must still preserve the injected override for decode_by_id"
    );
    assert_eq!(
        indexed.decode_at_with_id(104, 0, 0).unwrap().ifc_type,
        IfcType::IfcColumn,
        "cache-only authored id resolves through synthetic (0, 0) span"
    );
    assert_eq!(
        indexed.decode_and_cache(104, 0, 0).unwrap().ifc_type,
        IfcType::IfcColumn,
        "decode_and_cache resolves cache-only authored id through synthetic (0, 0) span"
    );

    // Unindexed decoder: same invalid-span refusal, source-backed `(0, 0)`
    // refusal (both before and after lazy index construction), explicit-span
    // reading, and cache-only `#104` synthetic `(0, 0)` support.
    let mut unindexed = EntityDecoder::new(CONTENT);
    unindexed.inject_shared_cache(&injected);
    assert!(unindexed.decode_at_with_id(1, usize::MAX, usize::MAX).is_err());
    assert!(unindexed.decode_and_cache(1, usize::MAX, usize::MAX).is_err());
    assert_eq!(
        unindexed.decode_at_with_id(1, wall_s, wall_e).unwrap().ifc_type,
        IfcType::IfcWall
    );
    assert_eq!(
        unindexed.decode_and_cache(1, wall_s, wall_e).unwrap().ifc_type,
        IfcType::IfcWall
    );
    assert_eq!(unindexed.decode_by_id(1).unwrap().ifc_type, IfcType::IfcSlab);

    // Fresh unindexed decoder per API so neither call relies on the other
    // having built the index first.
    let mut unindexed_with_id = EntityDecoder::new(CONTENT);
    unindexed_with_id.inject_shared_cache(&injected);
    assert!(
        unindexed_with_id.decode_at_with_id(1, 0, 0).is_err(),
        "unindexed decode_at_with_id must reject synthetic (0, 0) for source-backed id #1 before index build"
    );
    assert!(unindexed_with_id.decode_by_id(999).is_err());
    assert!(
        unindexed_with_id.decode_at_with_id(1, 0, 0).is_err(),
        "decode_at_with_id must still reject synthetic (0, 0) for source-backed id #1 after index build"
    );
    assert_eq!(unindexed_with_id.decode_at_with_id(104, 0, 0).unwrap().ifc_type, IfcType::IfcColumn);

    let mut unindexed_and_cache = EntityDecoder::new(CONTENT);
    unindexed_and_cache.inject_shared_cache(&injected);
    assert!(
        unindexed_and_cache.decode_and_cache(1, 0, 0).is_err(),
        "unindexed decode_and_cache must reject synthetic (0, 0) for source-backed id #1 before index build"
    );
    assert!(unindexed_and_cache.decode_by_id(999).is_err());
    assert!(
        unindexed_and_cache.decode_and_cache(1, 0, 0).is_err(),
        "decode_and_cache must still reject synthetic (0, 0) for source-backed id #1 after index build"
    );
    assert_eq!(unindexed_and_cache.decode_and_cache(104, 0, 0).unwrap().ifc_type, IfcType::IfcColumn);

    let mut unindexed_authored = EntityDecoder::new(CONTENT);
    unindexed_authored.inject_shared_cache(&injected);
    assert_eq!(
        unindexed_authored.decode_at_with_id(104, 0, 0).unwrap().ifc_type,
        IfcType::IfcColumn,
        "unindexed decode_at_with_id resolves cache-only authored #104 before index build"
    );
    let mut unindexed_authored_cache = EntityDecoder::new(CONTENT);
    unindexed_authored_cache.inject_shared_cache(&injected);
    assert_eq!(
        unindexed_authored_cache.decode_and_cache(104, 0, 0).unwrap().ifc_type,
        IfcType::IfcColumn,
        "unindexed decode_and_cache resolves cache-only authored #104 before index build"
    );

    // Malformed index entry matching the requested span must still be refused
    // even when an injected override is installed for that id (#4697).
    let mut bad_index = EntityIndex::default();
    bad_index.insert(1, (0, CONTENT.len() + 1));
    let mut bad_indexed = EntityDecoder::with_index(CONTENT, bad_index);
    bad_indexed.inject_shared_cache(&injected);
    assert!(
        bad_indexed.decode_at_with_id(1, 0, CONTENT.len() + 1).is_err(),
        "decode_at_with_id must refuse an out-of-bounds span even if it matches the index"
    );
    assert!(
        bad_indexed.decode_and_cache(1, 0, CONTENT.len() + 1).is_err(),
        "decode_and_cache must refuse an out-of-bounds span even if it matches the index"
    );
}

/// Regression for #13690 (`PRRT_kwDOQ3UF-87Fkmj8`): lazy `build_index()` must
/// invalidate placement and linear-basis memos populated from earlier duplicate
/// spans before the first ID lookup builds the canonical index.
#[test]
fn lazy_build_index_invalidates_derived_memos_13690() {
    const CONTENT: &str = concat!(
        "#1=IFCCARTESIANPOINT((1.,0.,0.));\n",
        "#1=IFCCARTESIANPOINT((9.,0.,0.));\n",
        "#2=IFCLOCALPLACEMENT($,#3);\n",
        "#2=IFCLOCALPLACEMENT($,#4);\n",
        "#3=IFCAXIS2PLACEMENT3D(#1,$,$);\n",
        "#4=IFCAXIS2PLACEMENT3D(#1,$,$);\n",
    );
    let mut scanner = EntityScanner::new(CONTENT.as_bytes());
    let (_, _, p1_s, p1_e) = scanner.next_entity().unwrap();
    let _ = scanner.next_entity().unwrap();
    let (_, _, plc1_s, plc1_e) = scanner.next_entity().unwrap();

    let mut decoder = EntityDecoder::new(CONTENT);
    // Warm earlier duplicate #1 and #2 via explicit spans before lazy index build.
    assert_eq!(decoder.decode_at(p1_s, p1_e).unwrap().id, 1);
    assert_eq!(decoder.decode_at(plc1_s, plc1_e).unwrap().id, 2);
    decoder.cache_placement_transform(2, [1.0; 16]);
    decoder.cache_linear_basis(2, Arc::new(42u32));
    assert_eq!(decoder.get_placement_transform_cached(2), Some([1.0; 16]));
    assert!(decoder.get_linear_basis_cached(2).is_some());

    // First ID lookup triggers lazy `build_index()`, switching #2 to its last
    // occurrence and clearing derived placement/linear-basis memos.
    let canonical_plc = decoder.decode_by_id(2).unwrap();
    assert_eq!(canonical_plc.get_ref(1), Some(4));
    assert_eq!(
        decoder.get_placement_transform_cached(2),
        None,
        "lazy build_index must invalidate pre-index placement transform memo"
    );
    assert!(
        decoder.get_linear_basis_cached(2).is_none(),
        "lazy build_index must invalidate pre-index linear basis memo"
    );
}

/// Regression for #13690 (`PRRT_kwDOQ3UF-87Fm60U`): `grid_of_axis` must follow
/// the decoder's active index (and injected overrides), detach on hash index
/// replacement, and isolate shared `GridAxisIndex` memos across distinct hash
/// indexes.
#[test]
fn grid_of_axis_follows_active_index_replacement_and_overrides_13690() {
    const DUP_GRID: &str = concat!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n",
        "#1=IFCGRIDAXIS('A',$,.T.);\n",
        "#2=IFCGRIDAXIS('B',$,.T.);\n",
        "#3=IFCGRIDAXIS('C',$,.T.);\n",
        "#9=IFCGRID('g1',$,$,$,$,$,$,(#1),(),$);\n",
        "#9=IFCGRID('g2',$,$,$,$,$,$,(),(#2),$);\n",
        "ENDSEC;\nEND-ISO-10303-21;\n",
    );
    let mut scanner = EntityScanner::new(DUP_GRID.as_bytes());
    let mut first_spans = EntityIndex::default();
    let mut last_spans = EntityIndex::default();
    while let Some((id, _, start, end)) = scanner.next_entity() {
        first_spans.entry(id).or_insert((start, end));
        last_spans.insert(id, (start, end));
    }
    let idx_first = Arc::new(first_spans);
    let idx_last = Arc::new(last_spans);

    // 1. Unindexed decoder follows last-occurrence-wins (matching decode_by_id).
    let mut unindexed = EntityDecoder::new(DUP_GRID);
    assert_eq!(unindexed.grid_of_axis(1), None);
    assert_eq!(unindexed.grid_of_axis(2), Some(9));

    // 2. Indexed decoder + `set_entity_index` replacement switches axis owners cleanly.
    let mut dec = EntityDecoder::new(DUP_GRID);
    dec.set_entity_index(Arc::clone(&idx_first));
    assert_eq!(dec.grid_of_axis(1), Some(9));
    assert_eq!(dec.grid_of_axis(2), None);
    dec.set_entity_index(Arc::clone(&idx_last));
    assert_eq!(dec.grid_of_axis(1), None);
    assert_eq!(dec.grid_of_axis(2), Some(9));

    // 3. Shared `GridAxisIndex` across two decoders with distinct hash indexes
    // must not cross-contaminate in either warming order.
    for warm_first in [true, false] {
        let shared = Arc::new(crate::GridAxisIndex::default());
        let mut d1 = EntityDecoder::new(DUP_GRID);
        d1.set_entity_index(Arc::clone(&idx_first));
        d1.set_grid_axis_index(Arc::clone(&shared));
        let mut d2 = EntityDecoder::new(DUP_GRID);
        d2.set_entity_index(Arc::clone(&idx_last));
        d2.set_grid_axis_index(Arc::clone(&shared));
        if warm_first {
            assert_eq!(d1.grid_of_axis(1), Some(9));
            assert_eq!(d1.grid_of_axis(2), None);
            assert_eq!(d2.grid_of_axis(1), None);
            assert_eq!(d2.grid_of_axis(2), Some(9));
        } else {
            assert_eq!(d2.grid_of_axis(2), Some(9));
            assert_eq!(d2.grid_of_axis(1), None);
            assert_eq!(d1.grid_of_axis(1), Some(9));
            assert_eq!(d1.grid_of_axis(2), None);
        }
    }

    // 3b. Empty shared `GridAxisIndex` attached to both an unindexed decoder
    // and a first-occurrence indexed decoder must isolate both warming orders.
    for warm_unindexed_first in [true, false] {
        let shared = Arc::new(crate::GridAxisIndex::default());
        let mut unidx = EntityDecoder::new(DUP_GRID);
        unidx.set_grid_axis_index(Arc::clone(&shared));
        let mut first = EntityDecoder::new(DUP_GRID);
        first.set_entity_index(Arc::clone(&idx_first));
        first.set_grid_axis_index(Arc::clone(&shared));
        if warm_unindexed_first {
            assert_eq!(unidx.grid_of_axis(2), Some(9));
            assert_eq!(unidx.grid_of_axis(1), None);
            assert_eq!(first.grid_of_axis(1), Some(9));
            assert_eq!(first.grid_of_axis(2), None);
        } else {
            assert_eq!(first.grid_of_axis(1), Some(9));
            assert_eq!(first.grid_of_axis(2), None);
            assert_eq!(unidx.grid_of_axis(2), Some(9));
            assert_eq!(unidx.grid_of_axis(1), None);
        }
    }

    // 3c. Late attachment of a shared `GridAxisIndex` warmed by a known indexed
    // decoder must NOT bypass owner verification on a differently indexed decoder.
    let late_shared = Arc::new(crate::GridAxisIndex::default());
    let mut late_first = EntityDecoder::new(DUP_GRID);
    late_first.set_entity_index(Arc::clone(&idx_first));
    late_first.set_grid_axis_index(Arc::clone(&late_shared));
    assert_eq!(late_first.grid_of_axis(1), Some(9));
    assert_eq!(late_first.grid_of_axis(2), None);
    let mut late_last = EntityDecoder::new(DUP_GRID);
    late_last.set_entity_index(Arc::clone(&idx_last));
    late_last.set_grid_axis_index(Arc::clone(&late_shared));
    assert_eq!(late_last.grid_of_axis(1), None);
    assert_eq!(late_last.grid_of_axis(2), Some(9));

    // 3d. Late attachment of a shared `GridAxisIndex` warmed by an unindexed
    // decoder must NOT override a custom hash index selecting an earlier #9.
    let late_unidx_shared = Arc::new(crate::GridAxisIndex::default());
    let mut late_unidx = EntityDecoder::new(DUP_GRID);
    late_unidx.set_grid_axis_index(Arc::clone(&late_unidx_shared));
    assert_eq!(late_unidx.grid_of_axis(2), Some(9));
    assert_eq!(late_unidx.grid_of_axis(1), None);
    let mut late_first_from_unidx = EntityDecoder::new(DUP_GRID);
    late_first_from_unidx.set_entity_index(Arc::clone(&idx_first));
    late_first_from_unidx.set_grid_axis_index(Arc::clone(&late_unidx_shared));
    assert_eq!(late_first_from_unidx.grid_of_axis(1), Some(9));
    assert_eq!(late_first_from_unidx.grid_of_axis(2), None);

    // 4. Overwritten `IfcGrid` replaced by a non-grid entity is excluded.
    const OVERWRITTEN_GRID: &str = concat!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n",
        "#1=IFCGRIDAXIS('A',$,.T.);\n",
        "#9=IFCGRID('g1',$,$,$,$,$,$,(#1),(),$);\n",
        "#9=IFCWALL();\n",
        "ENDSEC;\nEND-ISO-10303-21;\n",
    );
    let mut ov_unindexed = EntityDecoder::new(OVERWRITTEN_GRID);
    assert_eq!(ov_unindexed.grid_of_axis(1), None);
    let mut ov_indexed = EntityDecoder::with_index(
        OVERWRITTEN_GRID,
        crate::build_entity_index(OVERWRITTEN_GRID),
    );
    assert_eq!(ov_indexed.grid_of_axis(1), None);

    // 5. Injected override for #9 governs `grid_of_axis` without polluting shared index.
    let mut donor = EntityDecoder::new("#9=IFCGRID('g3',$,$,$,$,$,$,(#3),(),$);");
    let override_grid = Arc::new(donor.decode_by_id(9).unwrap());
    let mut overrides = FxHashMap::default();
    overrides.insert(9, override_grid);

    let shared = Arc::new(crate::GridAxisIndex::default());
    let mut clean = EntityDecoder::new(DUP_GRID);
    clean.set_entity_index(Arc::clone(&idx_last));
    clean.set_grid_axis_index(Arc::clone(&shared));
    let mut with_override = EntityDecoder::new(DUP_GRID);
    with_override.set_entity_index(Arc::clone(&idx_last));
    with_override.set_grid_axis_index(Arc::clone(&shared));
    with_override.inject_shared_cache(&overrides);

    assert_eq!(with_override.grid_of_axis(3), Some(9));
    assert_eq!(with_override.grid_of_axis(2), None);
    assert_eq!(clean.grid_of_axis(2), Some(9));
    assert_eq!(clean.grid_of_axis(3), None);

    // 6. Padded sparse spans (all six canonical STEP whitespace bytes including
    // vertical tab 0x0B and form feed 0x0C, plus `/* ... */` comments as stored
    // by `SparseSource::install`) still match their indexed `IfcGrid`.
    for ws in [b' ', b'\t', b'\n', b'\r', 0x0b, 0x0c] {
        let mut sparse = crate::SparseSource::new(
            b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n".to_vec(),
        );
        let mut chunk = Vec::new();
        chunk.push(ws);
        chunk.extend_from_slice(b"/* lead */");
        chunk.push(ws);
        chunk.extend_from_slice(b"#9=IFCGRID('sparse',$,$,$,$,$,$,(#1),(),$);");
        chunk.push(ws);
        chunk.extend_from_slice(b"/* trail */");
        chunk.push(ws);
        sparse.install(&[(9, 0, chunk.len())], &chunk);
        let sparse_bytes = sparse.bytes();
        let mut sparse_dec =
            EntityDecoder::with_sparse_index(sparse_bytes.as_slice(), sparse.index());
        assert_eq!(
            sparse_dec.grid_of_axis(1),
            Some(9),
            "padded sparse span with whitespace byte 0x{ws:02x} must match its indexed IfcGrid"
        );
    }

    // 7. Unindexed scan compaction (>64 superseded occurrences) preserves
    // pre-compaction live survivors, last-occurrence-wins, and exact file-order
    // tie-breaking across grids (both on duplicate insertions and removals).
    let mut many = String::from("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n");
    many.push_str("#8=IFCGRID('survivor',$,$,$,$,$,$,(#4),(#5),$);\n");
    for _ in 0..70 {
        many.push_str("#9=IFCGRID('dup',$,$,$,$,$,$,(#1),(),$);\n");
    }
    many.push_str("#10=IFCGRID('winner',$,$,$,$,$,$,(#2),(#5),$);\n");
    many.push_str("#9=IFCGRID('final',$,$,$,$,$,$,(#2),(#3),$);\n");
    many.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    let mut compact_dec = EntityDecoder::new(&many);
    assert_eq!(compact_dec.grid_of_axis(1), None, "superseded #9 axis must be dropped");
    assert_eq!(compact_dec.grid_of_axis(4), Some(8), "pre-compaction live grid #8 must survive");
    assert_eq!(
        compact_dec.grid_of_axis(5),
        Some(8),
        "pre-compaction #8 precedes #10 and must win shared axis #5"
    );
    assert_eq!(
        compact_dec.grid_of_axis(2),
        Some(10),
        "#10 precedes final #9 in file order and must win shared axis #2"
    );
    assert_eq!(compact_dec.grid_of_axis(3), Some(9), "final #9 owns axis #3");

    // 65 distinct grids followed by 65 non-grid removals triggers post-removal
    // compaction and leaves only a subsequent live grid.
    let mut removed = String::from("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n");
    for gid in 100..165u32 {
        removed.push_str(&format!("#{gid}=IFCGRID('g',$,$,$,$,$,$,(#1),(),$);\n"));
    }
    for gid in 100..165u32 {
        removed.push_str(&format!("#{gid}=IFCWALL();\n"));
    }
    removed.push_str("#200=IFCGRID('after',$,$,$,$,$,$,(#6),(),$);\n");
    removed.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    let mut removed_dec = EntityDecoder::new(&removed);
    assert_eq!(removed_dec.grid_of_axis(1), None, "all removed grids must stay absent");
    assert_eq!(removed_dec.grid_of_axis(6), Some(200), "post-compaction grid #200 must resolve");
}

/// Regression for #13690 (`PRRT_kwDOQ3UF-87Fox5f`): explicitly seeded unit
/// scales are caller inputs, not index-derived memos, and must survive hash,
/// columnar, dense, and lazy index installation as well as override imports.
#[test]
fn seeded_unit_scales_survive_index_installation_and_overrides_13690() {
    const NO_PROJECT: &str = concat!(
        "DATA;\n",
        "#1=IFCWALL();\n#2=IFCWALL();\n#3=IFCWALL();\n#4=IFCWALL();\n#5=IFCWALL();\n",
    );
    let angle = std::f64::consts::PI / 180.0;

    // Hash index installation.
    let mut d_hash = EntityDecoder::new(NO_PROJECT);
    d_hash.seed_unit_scales(0.001, angle);
    d_hash.set_entity_index(Arc::new(crate::build_entity_index(NO_PROJECT)));
    assert_eq!(d_hash.length_unit_scale(), 0.001);
    assert_eq!(d_hash.plane_angle_to_radians(), angle);

    // Columnar index installation.
    let mut d_col = EntityDecoder::new(NO_PROJECT);
    d_col.seed_unit_scales(0.001, angle);
    let col = Arc::new(crate::ColumnarEntityIndex::from_scan(NO_PROJECT.as_bytes()).unwrap());
    d_col.set_columnar_index(Arc::clone(&col));
    assert_eq!(d_col.length_unit_scale(), 0.001);
    assert_eq!(d_col.plane_angle_to_radians(), angle);

    // Dense index installation.
    let mut d_dense = EntityDecoder::new(NO_PROJECT);
    d_dense.seed_unit_scales(0.001, angle);
    let dense =
        Arc::new(crate::DenseEntityIndex::try_from_columns(col.ids(), col.starts(), col.lengths()).unwrap());
    d_dense.set_dense_index(dense);
    assert_eq!(d_dense.length_unit_scale(), 0.001);
    assert_eq!(d_dense.plane_angle_to_radians(), angle);

    // Lazy `build_index()` + override import/eviction.
    let mut d_lazy = EntityDecoder::new(NO_PROJECT);
    d_lazy.seed_unit_scales(0.001, angle);
    assert_eq!(d_lazy.decode_by_id(1).unwrap().ifc_type, IfcType::IfcWall);
    assert_eq!(d_lazy.length_unit_scale(), 0.001);
    assert_eq!(d_lazy.plane_angle_to_radians(), angle);

    let mut donor = EntityDecoder::new("#1=IFCBEAM();");
    let mut overrides = FxHashMap::default();
    overrides.insert(1, Arc::new(donor.decode_by_id(1).unwrap()));
    d_lazy.inject_shared_cache(&overrides);
    assert_eq!(d_lazy.length_unit_scale(), 0.001);
    assert_eq!(d_lazy.plane_angle_to_radians(), angle);
    d_lazy.clear_entity_cache();
    assert_eq!(d_lazy.length_unit_scale(), 0.001);
    assert_eq!(d_lazy.plane_angle_to_radians(), angle);
}

/// Regression for #13690 (`PRRT_kwDOQ3UF-87FomdO`): `is_site_placement` must
/// discover injected `IfcSite` overrides (even when the source id was a
/// non-site or absent) and ignore source `IfcSite` records overridden by a
/// non-site.
#[test]
fn is_site_placement_honors_injected_site_and_non_site_overrides_13690() {
    // Source #1 is an IfcWall; injected #1 is an IfcSite with placement #2.
    const WALL_SRC: &str = "DATA;\n#1=IFCWALL();\n#2=IFCLOCALPLACEMENT($,$);\n";
    let mut site_donor =
        EntityDecoder::new("#1=IFCSITE('s',$,$,$,$,#2,$,$,$,$,$,$,$,$);");
    let site_override = Arc::new(site_donor.decode_by_id(1).unwrap());
    let mut site_map = FxHashMap::default();
    site_map.insert(1, site_override);

    let mut dec = EntityDecoder::with_index(WALL_SRC, crate::build_entity_index(WALL_SRC));
    assert!(!dec.is_site_placement(2));
    dec.inject_shared_cache(&site_map);
    assert_eq!(dec.decode_by_id(1).unwrap().ifc_type, IfcType::IfcSite);
    assert!(
        dec.is_site_placement(2),
        "injected IfcSite replacing a source IfcWall must register placement #2"
    );

    // Reverse: source #1 is an IfcSite with placement #2; injected #1 is an IfcWall with placement #2.
    const SITE_SRC: &str =
        "DATA;\n#1=IFCSITE('s',$,$,$,$,#2,$,$,$,$,$,$,$,$);\n#2=IFCLOCALPLACEMENT($,$);\n";
    let mut wall_donor = EntityDecoder::new("#1=IFCWALL('w',$,$,$,$,#2,$,$);");
    let wall_override = Arc::new(wall_donor.decode_by_id(1).unwrap());
    let mut wall_map = FxHashMap::default();
    wall_map.insert(1, wall_override);

    let mut rev = EntityDecoder::with_index(SITE_SRC, crate::build_entity_index(SITE_SRC));
    assert!(rev.is_site_placement(2));
    rev.inject_shared_cache(&wall_map);
    assert_eq!(rev.decode_by_id(1).unwrap().ifc_type, IfcType::IfcWall);
    assert!(
        !rev.is_site_placement(2),
        "injected IfcWall replacing a source IfcSite must not report #2 as a site placement"
    );
}
