// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

#[test]
fn test_void_index_basic() {
    let mut index = VoidIndex::new();

    // Add some relationships
    index.add_relationship(100, 200);
    index.add_relationship(100, 201);
    index.add_relationship(101, 202);

    // Test lookups
    assert_eq!(index.get_voids(100), &[200, 201]);
    assert_eq!(index.get_voids(101), &[202]);
    assert!(index.get_voids(999).is_empty());

    // Test reverse lookup
    assert_eq!(index.get_host(200), Some(100));
    assert_eq!(index.get_host(202), Some(101));
    assert_eq!(index.get_host(999), None);

    // Test counts
    assert_eq!(index.void_count(100), 2);
    assert_eq!(index.void_count(101), 1);
    assert_eq!(index.host_count(), 2);
    assert_eq!(index.total_relationships(), 3);
}

#[test]
fn test_void_index_has_voids() {
    let mut index = VoidIndex::new();
    index.add_relationship(100, 200);

    assert!(index.has_voids(100));
    assert!(!index.has_voids(999));
}

#[test]
fn test_void_index_is_void() {
    let mut index = VoidIndex::new();
    index.add_relationship(100, 200);

    assert!(index.is_void(200));
    assert!(!index.is_void(100));
    assert!(!index.is_void(999));
}

#[test]
fn test_void_index_hosts_with_voids() {
    let mut index = VoidIndex::new();
    index.add_relationship(100, 200);
    index.add_relationship(101, 201);
    index.add_relationship(102, 202);

    let hosts = index.hosts_with_voids();
    assert_eq!(hosts.len(), 3);
    assert!(hosts.contains(&100));
    assert!(hosts.contains(&101));
    assert!(hosts.contains(&102));
}

// ── propagate_voids_to_parts ─────────────────────────────────────────
//
// The synthetic IFC strings below are deliberately minimal — they
// only carry the entities `propagate_voids_to_parts` actually looks
// at (`IFCRELAGGREGATES`, the parent `IFCWALL`/`IFCBUILDINGELEMENTPART`
// entries, and an `IFCRELVOIDSELEMENT` for the parent). The geometry
// attributes don't matter to the index — only that the parent and
// the parts carry a non-null `Representation`.

use ifc_lite_core::EntityDecoder;

/// Three-layer wall with one window opening and a parent representation.
/// All three parts and the parent each carry a `#51` representation ref so
/// every emitted child appears in the returned part→parent map.
fn three_layer_wall_with_voids_ifc() -> String {
    r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('test.ifc','2024-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));
#50=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#40));
#40=IFCEXTRUDEDAREASOLID($,$,$,3.0);
#100=IFCWALL('0001wall',$,'Parent',$,$,$,#51,$,$);
#101=IFCBUILDINGELEMENTPART('0001p01',$,'L0',$,$,$,#51,$,$);
#102=IFCBUILDINGELEMENTPART('0001p02',$,'L1',$,$,$,#51,$,$);
#103=IFCBUILDINGELEMENTPART('0001p03',$,'L2',$,$,$,#51,$,$);
#200=IFCOPENINGELEMENT('0001op',$,'Opening',$,$,$,#51,$,$);
#210=IFCRELVOIDSELEMENT('0001rv',$,$,$,#100,#200);
#300=IFCRELAGGREGATES('0001ra',$,$,$,#100,(#101,#102,#103));
ENDSEC;
END-ISO-10303-21;
"#
    .to_string()
}

/// Aggregate where the parent wall has NO representation (null `#51`).
/// The parts ARE the only geometry — the map must NOT contain them.
fn parts_only_aggregate_ifc() -> String {
    r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('test.ifc','2024-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));
#50=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#40));
#40=IFCEXTRUDEDAREASOLID($,$,$,3.0);
#100=IFCWALL('0001wall',$,'Parent',$,$,$,$,$,$);
#101=IFCBUILDINGELEMENTPART('0001p01',$,'L0',$,$,$,#51,$,$);
#102=IFCBUILDINGELEMENTPART('0001p02',$,'L1',$,$,$,#51,$,$);
#103=IFCBUILDINGELEMENTPART('0001p03',$,'L2',$,$,$,#51,$,$);
#300=IFCRELAGGREGATES('0001ra',$,$,$,#100,(#101,#102,#103));
ENDSEC;
END-ISO-10303-21;
"#
    .to_string()
}

#[test]
fn propagate_voids_returns_part_to_parent_map() {
    let content = three_layer_wall_with_voids_ifc();
    let mut decoder = EntityDecoder::new(&content);

    // Seed the index with the parent's voids (caller normally does this
    // from the IFCRELVOIDSELEMENT pre-scan).
    let mut void_index: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    void_index.insert(100, vec![200]);

    let part_to_parent = propagate_voids_to_parts(&mut void_index, &content, &mut decoder);

    // Three parts, all mapped to the same parent.
    assert_eq!(part_to_parent.len(), 3);
    assert_eq!(part_to_parent.get(&101).copied(), Some(100));
    assert_eq!(part_to_parent.get(&102).copied(), Some(100));
    assert_eq!(part_to_parent.get(&103).copied(), Some(100));

    // Voids were propagated to every child.
    assert_eq!(void_index.get(&101).map(Vec::as_slice), Some(&[200u32][..]));
    assert_eq!(void_index.get(&102).map(Vec::as_slice), Some(&[200u32][..]));
    assert_eq!(void_index.get(&103).map(Vec::as_slice), Some(&[200u32][..]));
}

#[test]
fn propagate_voids_skips_parents_without_representation() {
    let content = parts_only_aggregate_ifc();
    let mut decoder = EntityDecoder::new(&content);

    // No voids on the parent for this case — we only care about the map.
    let mut void_index: FxHashMap<u32, Vec<u32>> = FxHashMap::default();

    let part_to_parent = propagate_voids_to_parts(&mut void_index, &content, &mut decoder);

    // Parent #100 has null Representation, so the parts are the only
    // geometry — none of them should appear in the skip-eligible map.
    assert!(
        part_to_parent.is_empty(),
        "expected empty map when parent has no representation, got {:?}",
        part_to_parent
    );
}

#[test]
fn propagate_voids_returns_empty_map_when_no_aggregates() {
    let empty = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('t.ifc','2024-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0001w',$,'L',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
"#
    .to_string();
    let mut decoder = EntityDecoder::new(&empty);
    let mut void_index: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    let part_to_parent = propagate_voids_to_parts(&mut void_index, &empty, &mut decoder);
    assert!(part_to_parent.is_empty());
    assert!(void_index.is_empty());
}

// ── propagate_voids_via_aggregates (shared BFS kernel) ───────────────

fn agg_map(pairs: &[(u32, &[u32])]) -> FxHashMap<u32, Vec<u32>> {
    pairs.iter().map(|(k, v)| (*k, v.to_vec())).collect()
}

#[test]
fn propagate_voids_walks_full_aggregate_tree() {
    // Host #100 voided by openings #200 and #201. The host aggregates
    // parts #110 and #111; #110 further aggregates #120 (a grand-part).
    // Every leaf in the aggregate sub-tree must inherit both openings.
    let mut void_index = agg_map(&[(100, &[200, 201])]);
    let aggregate_children = agg_map(&[(100, &[110, 111]), (110, &[120])]);

    propagate_voids_via_aggregates(&mut void_index, &aggregate_children);

    let expected = [200, 201];
    for part in &[110, 111, 120] {
        let got = void_index.get(part).expect("part should have voids");
        assert_eq!(
            got.iter().copied().collect::<std::collections::HashSet<_>>(),
            expected.iter().copied().collect::<std::collections::HashSet<_>>(),
            "part #{part} should receive both openings",
        );
    }
    // Host entry is preserved untouched.
    assert_eq!(void_index.get(&100), Some(&vec![200, 201]));
}

#[test]
fn propagate_voids_deduplicates_existing_part_voids() {
    // Authored: part #110 already voided by opening #999 directly.
    // After propagation it must have #200 and #999, not #200 twice.
    let mut void_index = agg_map(&[(100, &[200]), (110, &[999])]);
    let aggregate_children = agg_map(&[(100, &[110])]);

    propagate_voids_via_aggregates(&mut void_index, &aggregate_children);

    let mut part_voids = void_index.get(&110).unwrap().clone();
    part_voids.sort();
    assert_eq!(part_voids, vec![200, 999]);
}

#[test]
fn propagate_voids_handles_aggregate_cycles() {
    // Cyclic IfcRelAggregates: #110 -> #120 -> #110. Without the visited
    // guard this loops forever. With it the walk terminates and both
    // parts get the openings exactly once.
    let mut void_index = agg_map(&[(100, &[200])]);
    let aggregate_children = agg_map(&[(100, &[110]), (110, &[120]), (120, &[110])]);

    propagate_voids_via_aggregates(&mut void_index, &aggregate_children);

    assert_eq!(void_index.get(&110), Some(&vec![200]));
    assert_eq!(void_index.get(&120), Some(&vec![200]));
}

#[test]
fn propagate_voids_no_op_when_host_has_no_parts() {
    let mut void_index = agg_map(&[(100, &[200])]);
    let aggregate_children = agg_map(&[(101, &[110])]); // different host
    let before = void_index.clone();

    propagate_voids_via_aggregates(&mut void_index, &aggregate_children);

    assert_eq!(void_index, before);
}

#[test]
fn propagate_voids_to_parts_covers_non_bep_descendants() {
    // Parity with the server pipeline: an IfcRoof aggregating an IfcSlab
    // (skylight pattern) must propagate the roof's opening to the slab
    // even though the child is not an IfcBuildingElementPart.
    let content = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2024-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));
#50=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#40));
#40=IFCEXTRUDEDAREASOLID($,$,$,3.0);
#100=IFCROOF('0001roof',$,'Roof',$,$,$,$,$,$);
#101=IFCSLAB('0001slab',$,'Pitch',$,$,$,#51,$,$);
#200=IFCOPENINGELEMENT('0001op',$,'Skylight',$,$,$,#51,$,$);
#210=IFCRELVOIDSELEMENT('0001rv',$,$,$,#100,#200);
#300=IFCRELAGGREGATES('0001ra',$,$,$,#100,(#101));
ENDSEC;
END-ISO-10303-21;
"#;
    let mut decoder = EntityDecoder::new(content);
    let mut void_index: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    void_index.insert(100, vec![200]);

    let part_to_parent = propagate_voids_to_parts(&mut void_index, content, &mut decoder);

    // The slab inherits the skylight opening …
    assert_eq!(void_index.get(&101), Some(&vec![200]));
    // … but is NOT in the merge-layers map (not an IfcBuildingElementPart).
    assert!(part_to_parent.is_empty());
}
